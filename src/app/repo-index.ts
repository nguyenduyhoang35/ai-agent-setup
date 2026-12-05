import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import {
  architectureMap,
  buildRepoGraph,
  extractImports,
  listFiles,
  ProjectFiles,
  relatedFiles,
  resolveImports,
  sourceLanguage,
  type ArchitectureMap,
  type ImportSpecifier,
  type RelatedFile,
  type RepoGraph,
  type ResolveConfig,
  type SourceLanguage,
} from '../core/project-intelligence';
import { STATE_DIR } from '../installer';
import { readProjectFile, writeProjectFile } from '../shared/project-fs';
import { ensureIgnoredDir } from './run-files';

/**
 * Repository index (P1 repo intelligence): the imports of every source file, kept with the size, time
 * and digest of the content they were read from, so a later run reads again only the files that
 * changed. It is a cache in an ignored directory: a missing, unreadable or older index is rebuilt, and
 * only `repo index` writes it. The graph built from it says what the code imports as written.
 */
export const REPO_INDEX_DIR = `${STATE_DIR}/index`;
export const REPO_INDEX = `${REPO_INDEX_DIR}/repo-index.json`;
/** Raised when extraction or resolution changes, so an index from an older toolkit is read again. */
const PARSER_VERSION = 1;
const MAX_SOURCE_BYTES = 1024 * 1024;
const CONFIG_FILES = ['tsconfig.json', 'jsconfig.json', 'go.mod'];
/** A file written this close to a scan may change again without its size or time changing ("racy" in git). */
const RACY_MS = 2_000;

interface IndexedFile {
  sha256: string;
  size: number;
  mtimeMs: number;
  language: SourceLanguage;
  imports: ImportSpecifier[];
  /** Set when the file was too large to read; it is in the graph without imports. */
  skipped?: 'too-large';
}

export interface RepoIndex {
  schemaVersion: 'repo-index/v1';
  parser: number;
  /** Digest of the configuration resolution reads (tsconfig/jsconfig paths, go.mod). */
  configSha256: string;
  truncated: boolean;
  /** When the scan started (ms); files changed within RACY_MS of it are always read again. */
  scannedAt: number;
  /** Every project file, for resolution (an import may name a JSON file, a Go package directory…). */
  paths: string[];
  files: Record<string, IndexedFile>;
}

export interface IndexChanges {
  sources: number;
  /** Files read and parsed in this run. */
  parsed: number;
  /** Files taken from the previous index without reading them again. */
  reused: number;
  added: string[];
  changed: string[];
  removed: string[];
  /** True when there was no usable index (missing, unreadable, or from another parser or configuration). */
  rebuilt: boolean;
  truncated: boolean;
}

const digest = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

/** JSON with comments and trailing commas (tsconfig.json), read without evaluating anything. */
function parseJsonc(text: string): unknown {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === '"') {
      let end = index + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      out += text.slice(index, end + 1);
      index = end;
    } else if (text.startsWith('//', index)) index = text.indexOf('\n', index) < 0 ? text.length : text.indexOf('\n', index) - 1;
    else if (text.startsWith('/*', index)) index = text.indexOf('*/', index) < 0 ? text.length : text.indexOf('*/', index) + 1;
    else out += char;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** What resolution needs from the project's configuration. `extends` in tsconfig is not followed. */
export function readResolveConfig(root: string): { config: ResolveConfig; sha256: string } {
  const raw = CONFIG_FILES.map((path) => [path, readProjectFile(root, path)?.toString('utf8') ?? null] as const);
  const config: ResolveConfig = { paths: [], baseUrl: null, goModule: null };
  const ts = raw.find(([path, text]) => path !== 'go.mod' && text !== null)?.[1];
  if (ts) {
    try {
      const options = (parseJsonc(ts) as { compilerOptions?: { baseUrl?: unknown; paths?: unknown } }).compilerOptions ?? {};
      if (typeof options.baseUrl === 'string') config.baseUrl = options.baseUrl.replace(/^\.\/?/, '') || '.';
      if (options.paths && typeof options.paths === 'object') {
        for (const [pattern, targets] of Object.entries(options.paths as Record<string, unknown>)) {
          if (Array.isArray(targets)) config.paths.push({ pattern, targets: targets.filter((target): target is string => typeof target === 'string') });
        }
      }
    } catch {
      // An unreadable tsconfig resolves relative imports only.
    }
  }
  const goMod = raw.find(([path]) => path === 'go.mod')?.[1];
  config.goModule = goMod ? (/^module\s+(\S+)/m.exec(goMod)?.[1] ?? null) : null;
  const sha256 = digest(`${PARSER_VERSION}\0${raw.map(([path, text]) => `${path}\0${text ?? '-'}`).join('\0')}`);
  return { config, sha256 };
}

export function readRepoIndex(root: string): RepoIndex | null {
  const raw = readProjectFile(root, REPO_INDEX)?.toString('utf8');
  if (raw === undefined) return null;
  try {
    const value = JSON.parse(raw) as Partial<RepoIndex>;
    const usable = value.schemaVersion === 'repo-index/v1' && value.parser === PARSER_VERSION && typeof value.scannedAt === 'number' && Array.isArray(value.paths) && typeof value.files === 'object' && value.files !== null;
    return usable ? (value as RepoIndex) : null;
  } catch {
    return null;
  }
}

function indexFile(root: string, path: string, language: SourceLanguage, previous: IndexedFile | undefined, trustedBefore: number): { file: IndexedFile; parsed: boolean } | null {
  const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  if (previous && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs && stat.mtimeMs < trustedBefore) return { file: previous, parsed: false };
  if (stat.size > MAX_SOURCE_BYTES) return { file: { sha256: '', size: stat.size, mtimeMs: stat.mtimeMs, language, imports: [], skipped: 'too-large' }, parsed: false };
  const content = readProjectFile(root, path);
  if (content === null) return null;
  const sha256 = digest(content);
  if (previous && previous.sha256 === sha256) return { file: { ...previous, size: stat.size, mtimeMs: stat.mtimeMs }, parsed: false };
  return { file: { sha256, size: stat.size, mtimeMs: stat.mtimeMs, language, imports: extractImports(language, content.toString('utf8')) }, parsed: true };
}

/** Brings the index up to date with the project in memory; reads only files whose size or time changed. */
export function refreshRepoIndex(root: string, previousIndex = readRepoIndex(root)): { index: RepoIndex; changes: IndexChanges } {
  const scannedAt = Date.now();
  const { sha256: configSha256 } = readResolveConfig(root);
  const previous = previousIndex?.configSha256 === configSha256 ? previousIndex : null;
  const { paths, truncated } = listFiles(root);
  const files: Record<string, IndexedFile> = {};
  const changes: IndexChanges = { sources: 0, parsed: 0, reused: 0, added: [], changed: [], removed: [], rebuilt: previous === null, truncated };
  for (const path of paths) {
    const language = sourceLanguage(path);
    if (!language) continue;
    const before = previous?.files[path];
    const result = indexFile(root, path, language, before, (previous?.scannedAt ?? 0) - RACY_MS);
    if (!result) continue;
    files[path] = result.file;
    changes.sources += 1;
    if (result.parsed) changes.parsed += 1;
    else changes.reused += 1;
    if (previous && !before) changes.added.push(path);
    else if (before && before.sha256 !== result.file.sha256) changes.changed.push(path);
  }
  if (previous) changes.removed = Object.keys(previous.files).filter((path) => !(path in files));
  return { index: { schemaVersion: 'repo-index/v1', parser: PARSER_VERSION, configSha256, truncated, scannedAt, paths, files }, changes };
}

/** `repo index`: refreshes the index and stores it. */
export function writeRepoIndex(root: string): IndexChanges {
  const { index, changes } = refreshRepoIndex(root);
  ensureIgnoredDir(root, REPO_INDEX_DIR);
  writeProjectFile(root, REPO_INDEX, `${JSON.stringify(index)}\n`, 'repo-index');
  return changes;
}

/** The import graph of an index. */
export function graphOf(root: string, index: RepoIndex): RepoGraph {
  const { config } = readResolveConfig(root);
  const projectFiles = new ProjectFiles(index.paths);
  return buildRepoGraph(
    Object.entries(index.files).map(([path, file]) => {
      const resolved = resolveImports(path, file.language, file.imports, projectFiles, config);
      return { path, language: file.language, imports: resolved.files, external: resolved.external, unresolved: resolved.unresolved };
    }),
  );
}

/** The graph of the project as it is now, reading only what changed since the stored index. Writes nothing. */
export function currentGraph(root: string): { graph: RepoGraph; changes: IndexChanges } {
  const { index, changes } = refreshRepoIndex(root);
  return { graph: graphOf(root, index), changes };
}

export function projectArchitecture(root: string): ArchitectureMap & { changes: IndexChanges } {
  const { graph, changes } = currentGraph(root);
  return { ...architectureMap(graph), changes };
}

/** Files related to `files` through imports, when the project has an index; null when it has none. */
export function indexedRelatedFiles(root: string, files: readonly string[], depth = 1): RelatedFile[] | null {
  const stored = readRepoIndex(root);
  if (!stored) return null;
  return relatedFiles(graphOf(root, refreshRepoIndex(root, stored).index), files, depth);
}
