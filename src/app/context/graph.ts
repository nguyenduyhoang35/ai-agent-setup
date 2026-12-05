import { extractSymbols, symbolLanguage, type CodeGraphProvider, type GraphEdge, type GraphSnapshot, type GraphSymbol, type ProviderStatus } from '../../core/context-intel';
import type { RepoGraph } from '../../core/project-intelligence';
import { readProjectFile, writeProjectFile } from '../../shared/project-fs';
import { ensureIgnoredDir } from '../run-files';
import { graphOf, readRepoIndex, refreshRepoIndex, REPO_INDEX_DIR, type RepoIndex } from '../repo-index';

/**
 * Built-in Code Graph Provider: imports from the repository index (parsed, `extracted`) and top-level
 * declarations read by pattern (`heuristic`). Symbols are cached by file digest next to the index,
 * so only files whose content changed are read again.
 */
export const SYMBOL_INDEX = `${REPO_INDEX_DIR}/symbols.json`;
const SYMBOL_VERSION = 1;
export const BUILTIN_PROVIDER = 'builtin';

interface SymbolCache {
  schemaVersion: 'symbol-index/v1';
  version: number;
  files: Record<string, { sha256: string; symbols: GraphSymbol[] }>;
}

function readSymbolCache(root: string): SymbolCache | null {
  try {
    const value = JSON.parse(readProjectFile(root, SYMBOL_INDEX)?.toString('utf8') ?? 'null') as SymbolCache | null;
    return value?.schemaVersion === 'symbol-index/v1' && value.version === SYMBOL_VERSION && typeof value.files === 'object' ? value : null;
  } catch {
    return null;
  }
}

export interface SymbolRefresh {
  symbols: GraphSymbol[];
  read: number;
  reused: number;
  /** The cache was missing, unreadable or from another version: every file was read. */
  rebuilt: boolean;
}

/** Symbols of every indexed source file, reading only files whose digest is not in the cache. */
export function refreshSymbols(root: string, index: RepoIndex, cache = readSymbolCache(root)): { cache: SymbolCache; refresh: SymbolRefresh } {
  const files: SymbolCache['files'] = {};
  let read = 0;
  let reused = 0;
  for (const [path, file] of Object.entries(index.files)) {
    if (file.skipped || !symbolLanguage(path)) continue;
    const known = cache?.files[path];
    if (known && known.sha256 === file.sha256) {
      files[path] = known;
      reused += 1;
      continue;
    }
    const content = readProjectFile(root, path);
    if (content === null) continue;
    files[path] = { sha256: file.sha256, symbols: extractSymbols(path, content.toString('utf8')) };
    read += 1;
  }
  const next: SymbolCache = { schemaVersion: 'symbol-index/v1', version: SYMBOL_VERSION, files };
  return { cache: next, refresh: { symbols: Object.values(files).flatMap((entry) => entry.symbols), read, reused, rebuilt: cache === null } };
}

export function writeSymbolIndex(root: string, index: RepoIndex): SymbolRefresh {
  const { cache, refresh } = refreshSymbols(root, index);
  ensureIgnoredDir(root, REPO_INDEX_DIR);
  writeProjectFile(root, SYMBOL_INDEX, `${JSON.stringify(cache)}\n`, 'symbol-index');
  return refresh;
}

export const BUILTIN_LIMITS = [
  'imports are read as written; dynamic imports with computed names, reflection and dependency injection are not seen',
  'symbols are top-level declarations found by pattern; nested declarations, re-exports and generated code are missed',
  'callers of a symbol are files that import its file and use its name: a call through another name, or a shadowed name, can be wrong',
  'no call graph, inheritance or runtime edges: use an external provider for those',
];

export interface BuiltinGraph {
  snapshot: GraphSnapshot;
  graph: RepoGraph;
  index: RepoIndex;
  symbolRefresh: SymbolRefresh;
}

/** The project's graph as it is now; writes nothing (the indexes are refreshed in memory). */
export function builtinGraph(root: string): BuiltinGraph {
  const { index, changes } = refreshRepoIndex(root);
  const graph = graphOf(root, index);
  const { refresh } = refreshSymbols(root, index);
  const edges: GraphEdge[] = [];
  for (const file of graph.files.values()) for (const target of file.imports) edges.push({ from: file.path, to: target, kind: 'imports', provenance: 'extracted', confidence: 1 });
  const languages = [...new Set(Object.values(index.files).map((file) => file.language))].sort();
  const snapshot: GraphSnapshot = {
    provider: { id: BUILTIN_PROVIDER, version: `parser-${index.parser}+symbols-${SYMBOL_VERSION}` },
    builtAt: new Date(index.scannedAt).toISOString(),
    freshness: 'fresh',
    staleFiles: [],
    symbols: refresh.symbols,
    edges,
    coverage: {
      files: changes.sources,
      languages,
      edgeKinds: ['imports'],
      skipped: Object.values(index.files).filter((file) => file.skipped).length,
      truncated: index.truncated,
      limits: BUILTIN_LIMITS,
    },
  };
  return { snapshot, graph, index, symbolRefresh: refresh };
}

export const builtinProvider: CodeGraphProvider = {
  id: BUILTIN_PROVIDER,
  status(root: string): ProviderStatus {
    const stored = readRepoIndex(root);
    return { id: BUILTIN_PROVIDER, kind: 'code-graph', origin: 'built-in', available: true, detail: stored ? `repository index of ${Object.keys(stored.files).length} source file(s); refreshed in memory on each use` : 'no stored index yet: each use reads every source file (repo index stores one)' };
  },
  snapshot: (root: string) => builtinGraph(root).snapshot,
};
