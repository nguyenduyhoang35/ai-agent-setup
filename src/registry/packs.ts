import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, rmSync, writeFileSync, type Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { compareCodeUnits } from '../shared/compare';
import { loadCatalogFiles } from './loader';
import { KIND_DIRECTORIES, type EntityKind } from './types';

/**
 * Packs (P4): extra catalog entries from outside the toolkit. A pack is a directory with `pack.yaml` and
 * the usual kind directories. It may add instructions only: agents, skills, rules, workflows,
 * capabilities and domains, as text. It may not add tools, profiles, policies, schemas, hooks or any
 * file that runs, and its entries may not ask for more than the permission ceiling unless a person
 * grants the extra permission when installing it.
 */
export const PACK_MANIFEST = 'pack.yaml';
export const PACK_KINDS: readonly EntityKind[] = ['Domain', 'Capability', 'Agent', 'Skill', 'Rule', 'Workflow'];
/**
 * What a pack's entries may ask for without a grant: reading and editing files. Hosts do not enforce
 * a permission's scope (`fs.write:/etc` becomes plain Edit/Write), so a scoped permission counts as the
 * whole permission, and a grant names the permission without its scope.
 */
export const PERMISSION_CEILING: readonly string[] = ['fs.read', 'fs.write'];
/** Permission intents the hosts map to tools; an agent may only list these. */
const KNOWN_INTENTS = new Set(['fs.read', 'fs.write', 'cmd', 'cmd.pattern', 'net.fetch']);

const TEXT_EXTENSIONS = new Set(['.yaml', '.yml', '.md', '.txt', '.json']);
const TOP_FILES = new Set([PACK_MANIFEST, 'README.md', 'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'NOTICE', 'NOTICE.md', 'CHANGELOG.md']);
const KIND_DIRS = new Set(PACK_KINDS.map((kind) => KIND_DIRECTORIES[kind]));
/** Names of files and directories: plain characters only, so no name can carry a separator, NUL or escape. */
const SAFE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
/**
 * Claude Code runs shell commands in commands and skills before the model reads them: !`command`
 * (inline, may span lines) and a fenced block opened with ```!. Any `!` before a backtick, and any
 * fence whose info string starts with `!`, is refused.
 */
const SHELL_PREPROCESSING = /!`|(?:`{3,}|~{3,})[ \t]*!/;
/** Control characters; a carriage return only as part of CRLF in a raw file. */
// eslint-disable-next-line no-control-regex -- finding control characters is the point
const CONTROL_IN_FILE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]|\r(?!\n)/;
// eslint-disable-next-line no-control-regex -- finding control characters is the point
const CONTROL_IN_VALUE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
/**
 * Characters a reader does not see: format characters (bidi controls, zero-width, tags U+E0000–E007F)
 * and the supplementary variation selectors. A byte order mark is accepted at the start of a file only.
 */
const HIDDEN = /[\p{Cf}\u{E0100}-\u{E01EF}]/u;
/** The toolkit's managed-section markers; pack text may not forge them. */
const SECTION_MARKER = /ai-agent-setup:/i;
export const PACK_LIMITS = { files: 2000, fileBytes: 1024 * 1024, totalBytes: 20 * 1024 * 1024 };

export interface PackDependency {
  id: string;
  version: string;
}

/** Contract `urn:ai-agent-setup:contracts:v1:pack` (catalog/schemas/pack.schema.json). */
export interface PackManifest {
  apiVersion: 'pack.ai-agent-setup/v1';
  id: string;
  name: string;
  version: string;
  description: string;
  /** SPDX licence expression. */
  license: string;
  /** What the author says about where the pack comes from; the recorded source is authoritative. */
  provenance?: { repository?: string; authors?: string[] };
  compatibility: { toolkit: string; adapters?: string[] };
  dependencies?: PackDependency[];
}

export interface PackInspection {
  /** Files of the pack, relative to its root with `/`, sorted. */
  files: string[];
  bytes: number;
  /** Reasons the pack cannot be installed. */
  problems: string[];
  /** Permissions its entries ask for beyond the ceiling, with the entries asking. */
  permissions: Array<{ permission: string; entries: string[] }>;
  /** Entry ids by kind, with what a host loads of each in every session once setup installs it. */
  entries: Array<{ id: string; kind: string; status: string; session: SessionLoad }>;
}

/**
 * What a host puts before the model in every session for an installed entry, on the host that loads
 * most: the whole text of a rule with scope always; the name and description of skills, workflows and
 * agents, and of other rules (Codex delivers them as skills); nothing for capabilities and domains.
 */
export type SessionLoad = 'text' | 'description' | 'on-demand';

function sessionLoad(value: Record<string, unknown>): SessionLoad {
  if (value.kind === 'Rule') return 'always' in ((value.scope as object | undefined) ?? {}) ? 'text' : 'description';
  return value.kind === 'Skill' || value.kind === 'Workflow' || value.kind === 'Agent' ? 'description' : 'on-demand';
}

const toPosix = (path: string) => path.split(sep).join('/');
const list = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);
const UTF8 = new TextDecoder('utf-8', { fatal: true });

/** A regular file's bytes, never through a link, refused above `maxBytes`. */
export function readRegularFile(path: string, maxBytes = PACK_LIMITS.fileBytes): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('not a regular file');
    if (stat.size > maxBytes) throw new Error(`larger than ${maxBytes} bytes`);
    const content = Buffer.alloc(stat.size);
    let read = 0;
    while (read < stat.size) {
      const count = readSync(fd, content, read, stat.size - read, read);
      if (count === 0) break;
      read += count;
    }
    return content.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/** Why a pack file's content is refused: not UTF-8, control characters, or shell pre-processing. */
function textProblem(path: string, content: Buffer): string | null {
  let text: string;
  try {
    text = UTF8.decode(content);
  } catch {
    return `${path}: not UTF-8 text`;
  }
  if (CONTROL_IN_FILE.test(text)) return `${path}: control characters are not allowed`;
  return contentProblem(path, text.replace(/^\uFEFF/, ''));
}

/** Rules every piece of pack text follows, as written in the file and as parsed from YAML. */
function contentProblem(where: string, text: string): string | null {
  if (HIDDEN.test(text)) return `${where}: invisible or direction-changing characters are not allowed`;
  if (SHELL_PREPROCESSING.test(text)) return `${where}: !\`command\` and \`\`\`! blocks are not allowed (hosts run them before the model reads the file)`;
  if (SECTION_MARKER.test(text)) return `${where}: the text "ai-agent-setup:" is reserved for the toolkit's section markers`;
  return null;
}

/** The same rules on every string of a parsed entry, where YAML escapes can produce what the file does not show. */
export function packValueProblems(where: string, value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') {
    const problem = CONTROL_IN_VALUE.test(value) ? `${where}: control characters are not allowed (also written as escapes)` : contentProblem(where, value);
    if (problem && !found.includes(problem)) found.push(problem);
  } else if (Array.isArray(value)) for (const item of value) packValueProblems(where, item, found);
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) packValueProblems(where, [key, item], found);
  return found;
}

const unsafeName = (path: string) => `${JSON.stringify(path)}: names may use letters, digits, ".", "_" and "-" only`;

interface Walked {
  files: string[];
  bytes: number;
  problems: string[];
}

function walk(root: string, dir: string, out: Walked) {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const path = toPosix(relative(root, full));
    if (!SAFE_NAME.test(name)) {
      out.problems.push(unsafeName(path));
      continue;
    }
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) out.problems.push(`${path}: symbolic links are not allowed`);
    else if (stat.isDirectory()) {
      if (dir === root && !KIND_DIRS.has(name)) out.problems.push(`${path}/: a pack may only contain ${[...KIND_DIRS].join(', ')} directories`);
      else walk(root, full, out);
    } else if (!stat.isFile()) out.problems.push(`${path}: not a regular file`);
    else {
      if (dir === root && !TOP_FILES.has(name)) out.problems.push(`${path}: unexpected file at the top of the pack`);
      const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '';
      if (!TEXT_EXTENSIONS.has(extension) && !(dir === root && TOP_FILES.has(name))) out.problems.push(`${path}: only text files are allowed (${[...TEXT_EXTENSIONS].join(', ')})`);
      if (stat.mode & 0o111) out.problems.push(`${path}: executable files are not allowed`);
      if (stat.size > PACK_LIMITS.fileBytes) out.problems.push(`${path}: larger than ${PACK_LIMITS.fileBytes} bytes`);
      else {
        const problem = textProblem(path, readRegularFile(full));
        if (problem) out.problems.push(problem);
      }
      out.files.push(path);
      out.bytes += stat.size;
    }
    if (out.files.length > PACK_LIMITS.files || out.bytes > PACK_LIMITS.totalBytes) return;
  }
}

/**
 * Copies a pack source once into a new private directory, reading only regular files without
 * following links, so every later check and the install see the same bytes. A source's own `.git`
 * directory is left behind. Refuses what `inspectPack` would refuse about the files themselves.
 */
export function snapshotPack(source: string): { dir: string; problems: string[]; cleanup: () => void } {
  const work = mkdtempSync(join(tmpdir(), 'ai-agent-setup-pack-snapshot-'));
  const dir = join(work, 'pack');
  const cleanup = () => rmSync(work, { recursive: true, force: true });
  const found: Walked = { files: [], bytes: 0, problems: [] };
  try {
    mkdirSync(dir, { mode: 0o700 });
    walkCopy(source, dir, '', found);
    return { dir, problems: found.problems, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/** Same directory as when it was first seen: not replaced (for example by a link) while being copied. */
function assertSameDirectory(path: string, directory: string, seen: Stats): void {
  const now = lstatSync(directory);
  if (!now.isDirectory() || now.dev !== seen.dev || now.ino !== seen.ino) throw new Error(`${path || '.'}: the pack changed while it was being copied; try again`);
}

function walkCopy(source: string, target: string, path: string, out: Walked, seen: Stats = lstatSync(source)) {
  const directory = join(source, path);
  assertSameDirectory(path, directory, seen);
  for (const name of readdirSync(directory).sort()) {
    if (path === '' && name === '.git') continue;
    const child = path ? `${path}/${name}` : name;
    if (!SAFE_NAME.test(name)) {
      out.problems.push(unsafeName(child));
      continue;
    }
    const stat = lstatSync(join(source, child));
    if (stat.isSymbolicLink()) out.problems.push(`${child}: symbolic links are not allowed`);
    else if (stat.isDirectory()) {
      mkdirSync(join(target, child), { recursive: true, mode: 0o700 });
      walkCopy(source, target, child, out, stat);
    } else if (!stat.isFile()) out.problems.push(`${child}: not a regular file`);
    else if (stat.size > PACK_LIMITS.fileBytes) out.problems.push(`${child}: larger than ${PACK_LIMITS.fileBytes} bytes`);
    else {
      const content = readRegularFile(join(source, child));
      writeFileSync(join(target, child), content, { mode: stat.mode & 0o111 ? 0o700 : 0o600, flag: 'wx' });
      out.files.push(child);
      out.bytes += content.length;
    }
    if (out.files.length > PACK_LIMITS.files || out.bytes > PACK_LIMITS.totalBytes) {
      out.problems.push(`more than ${PACK_LIMITS.files} files or ${PACK_LIMITS.totalBytes} bytes`);
      return;
    }
  }
  // Checked again after reading: a directory swapped for a link during the copy fails the snapshot.
  assertSameDirectory(path, directory, seen);
}

const within = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** The permission a host grants for an intent: its scope is not enforced, so it is left out. */
const basePermission = (intent: string) => intent.split(':')[0]!;

/** Checks of one entry: kind, references to the pack's own files, an agent's tool list. */
function entryProblems(root: string, files: ReadonlySet<string>, value: Record<string, unknown>, where: string, directoryKind: EntityKind): string[] {
  const problems: string[] = [];
  if (!PACK_KINDS.includes(directoryKind) || value.kind !== directoryKind) problems.push(`${where}: a pack may only add ${PACK_KINDS.join(', ')} entries, each in its own directory`);
  const references = [value.body, (value.neutral as { body?: unknown } | undefined)?.body, ...list(value.resources)].filter((ref): ref is string => typeof ref === 'string');
  for (const reference of references) {
    const target = resolve(dirname(join(root, where)), reference);
    if (!within(root, target) || !files.has(toPosix(relative(root, target)))) problems.push(`${where}: ${reference} is not a file of the pack`);
  }
  if (value.kind === 'Agent') {
    const allow = list((value.tools as { allow?: unknown } | undefined)?.allow).map(String);
    // A host gives an agent without a tool list every tool it has.
    if (allow.length === 0) problems.push(`${where}: an agent must list the tools it needs (tools.allow); without a list the host gives it every tool`);
    const unknown = allow.filter((intent) => !KNOWN_INTENTS.has(basePermission(intent)));
    if (unknown.length) problems.push(`${where}: unknown permission(s) ${unknown.join(', ')}; use ${[...KNOWN_INTENTS].join(', ')}`);
    if (value.aliasOf !== null && value.aliasOf !== undefined) problems.push(`${where}: aliasOf is for the toolkit's own agents`);
  }
  return problems;
}

/** Checks a pack directory without trusting it: file names and types, layout, entry kinds, references, permissions. */
export function inspectPack(root: string, grants: readonly string[] = []): PackInspection {
  const found: Walked = { files: [], bytes: 0, problems: [] };
  walk(root, root, found);
  if (!found.files.includes(PACK_MANIFEST)) found.problems.push(`${PACK_MANIFEST} is missing`);
  if (found.files.length > PACK_LIMITS.files) found.problems.push(`more than ${PACK_LIMITS.files} files`);
  if (found.bytes > PACK_LIMITS.totalBytes) found.problems.push(`larger than ${PACK_LIMITS.totalBytes} bytes in all`);
  // Entries are read only once every file is known to be a small, regular text file.
  if (found.problems.length) return { files: found.files, bytes: found.bytes, problems: found.problems, permissions: [], entries: [] };

  const { raw, diagnostics } = loadCatalogFiles(root);
  // Parser messages quote the source; the first line is enough.
  found.problems.push(...diagnostics.map((diagnostic) => `${toPosix(relative(root, diagnostic.file ?? root))}: ${diagnostic.message.split('\n')[0]}`));
  const files = new Set(found.files);
  const asked = new Map<string, string[]>();
  const entries: PackInspection['entries'] = [];
  for (const { value, file, directoryKind } of raw) {
    const id = String(value.id);
    const where = toPosix(relative(root, file));
    found.problems.push(...packValueProblems(where, value), ...entryProblems(root, files, value, where, directoryKind));
    entries.push({ id, kind: String(value.kind), status: String(value.status), session: sessionLoad(value) });
    const tools = value.tools as { allow?: unknown } | undefined;
    const permissions = [...list(value.requiredPermissions), ...list(tools?.allow)].map((intent) => basePermission(String(intent)));
    for (const permission of new Set(permissions)) {
      if (PERMISSION_CEILING.includes(permission)) continue;
      asked.set(permission, [...(asked.get(permission) ?? []), id]);
    }
  }
  const permissions = [...asked].map(([permission, ids]) => ({ permission, entries: ids })).sort((a, b) => a.permission.localeCompare(b.permission));
  for (const { permission, entries: ids } of permissions) {
    if (!grants.includes(permission)) found.problems.push(`${ids.join(', ')} ask(s) for ${permission}, beyond what a pack may use; a person can grant it with --grant ${permission}`);
  }
  return { files: found.files, bytes: found.bytes, problems: found.problems, permissions, entries };
}

/**
 * Digest of a pack's files: sha256 over one line per file, `<path> <sha256 of its content>`, sorted.
 * Paths are plain names (no separator, space or newline can be forged), so no two file sets share a
 * digest unless sha256 collides.
 */
export function packDigest(root: string, files: readonly string[]): string {
  const hash = createHash('sha256').update('pack-digest/v2\n');
  for (const path of [...files].sort(compareCodeUnits)) {
    if (!path.split('/').every((segment) => SAFE_NAME.test(segment))) throw new Error(`Not a pack file name: ${JSON.stringify(path)}`);
    hash.update(`${path} ${createHash('sha256').update(readRegularFile(join(root, path))).digest('hex')}\n`);
  }
  return `sha256:${hash.digest('hex')}`;
}

type Version = { core: [number, number, number]; pre: string | null };

function parseVersion(text: string): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(text.trim());
  return match ? { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ?? null } : null;
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) throw new Error(`Not a version: ${left ? b : a}`);
  for (let index = 0; index < 3; index += 1) if (left.core[index] !== right.core[index]) return left.core[index]! - right.core[index]!;
  if (left.pre === right.pre) return 0;
  if (left.pre === null) return 1;
  if (right.pre === null) return -1;
  return left.pre < right.pre ? -1 : 1;
}

/**
 * Whether a version is in a range: space-separated comparators (`>=1.2.0 <2.0.0`), an exact version,
 * `^x.y.z`, `~x.y.z` or `*`. Unknown syntax throws rather than matching.
 */
export function satisfies(version: string, range: string): boolean {
  return range
    .trim()
    .split(/\s+/)
    .every((comparator) => {
      if (comparator === '*') return true;
      const match = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(comparator);
      const [, operator = '=', base = ''] = match ?? [];
      const order = compareVersions(version, base);
      const [major, minor] = parseVersion(base)!.core;
      switch (operator) {
        case '>=':
          return order >= 0;
        case '<=':
          return order <= 0;
        case '>':
          return order > 0;
        case '<':
          return order < 0;
        case '^':
          return order >= 0 && (major > 0 ? compareVersions(version, `${major + 1}.0.0-0`) < 0 : compareVersions(version, `0.${minor + 1}.0-0`) < 0);
        case '~':
          return order >= 0 && compareVersions(version, `${major}.${minor + 1}.0-0`) < 0;
        default:
          return order === 0;
      }
    });
}
