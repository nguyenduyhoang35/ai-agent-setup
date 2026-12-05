import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { posix } from 'node:path';
import type { CodeGraphProvider, EdgeKind, GraphEdge, GraphSnapshot, GraphSymbol, ProviderStatus, SymbolKind } from '../../core/context-intel';
import { oneLine } from '../../shared/printable';
import { readProjectFile } from '../../shared/project-fs';
import { safeProjectPath } from '../../shared/project-path';

/**
 * Read-only adapter for a graph another tool wrote: `graphify-out/graph.json` (networkx node-link
 * JSON, `graph.schema_version` 1). The toolkit never runs, installs, imports or bundles that tool;
 * it reads the file the user generated, treats it as untrusted and keeps each edge's own confidence.
 */
export const GRAPHIFY_PROVIDER = 'graphify';
export const GRAPHIFY_GRAPH = 'graphify-out/graph.json';
/** Larger files are refused before they are parsed. */
export const MAX_GRAPHIFY_BYTES = 128 * 1024 * 1024;
const SCHEMA_VERSION = 1;
const MAX_LABEL = 200;
/** The tool's documented defaults when an edge carries no score. */
const DEFAULT_SCORE: Record<string, number> = { EXTRACTED: 1, INFERRED: 0.55, AMBIGUOUS: 0.2 };

const RELATIONS: Record<string, EdgeKind> = {
  imports: 'imports',
  imports_from: 'imports',
  re_exports: 'imports',
  includes: 'imports',
  calls: 'calls',
  indirect_call: 'calls',
  instantiates: 'calls',
  dispatches_to: 'calls',
  inherits: 'inherits',
  extends: 'inherits',
  implements: 'inherits',
  mixes_in: 'inherits',
  contains: 'contains',
  method: 'contains',
  defines: 'contains',
};

interface RawNode {
  id?: unknown;
  label?: unknown;
  source_file?: unknown;
  source_location?: unknown;
  _origin?: unknown;
  external?: unknown;
}

interface RawEdge {
  source?: unknown;
  target?: unknown;
  _src?: unknown;
  _tgt?: unknown;
  relation?: unknown;
  confidence?: unknown;
  confidence_score?: unknown;
  _origin?: unknown;
}

export interface GraphifyRead {
  snapshot: GraphSnapshot;
  /** Items left out, by reason, so a reader knows what the snapshot does not hold. */
  skipped: { semantic: number; external: number; outsideProject: number; malformed: number; otherRelation: number };
  schemaVersion: number | null;
  builtAtCommit: string | null;
}

export interface GraphifyOptions {
  /** Project-relative path of the graph file. */
  path?: string;
  /** Also take model-generated (`_origin: semantic`) items; off by default. */
  semantic?: boolean;
}

const text = (value: unknown, limit = MAX_LABEL): string => (typeof value === 'string' ? oneLine(value).slice(0, limit) : '');

/** A repo-relative POSIX path, or null for an absolute one, one that leaves the project, or none. */
export function projectPath(value: unknown): string | null {
  const raw = text(value, 1024).replace(/\\/g, '/');
  if (!raw || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return null;
  const normal = posix.normalize(raw);
  return normal === '..' || normal.startsWith('../') || normal === '.' ? null : normal.replace(/^\.\//, '');
}

const lineOf = (value: unknown): number => {
  const match = /^L(\d+)/.exec(text(value, 32));
  return match ? Number(match[1]) : 0;
};

/** The tool's own rule for items written before `_origin` existed: a parsed item has a `L<n>` location. */
const fromParser = (item: { _origin?: unknown; source_location?: unknown }) => (item._origin === undefined ? /^L\d/.test(text(item.source_location, 32)) : item._origin === 'ast');

function kindOf(label: string): SymbolKind {
  if (/^\./.test(label) && label.endsWith('()')) return 'method';
  if (label.endsWith('()')) return 'function';
  return 'other';
}

const nameOf = (label: string) => label.replace(/^\./, '').replace(/\(\)$/, '');

const git = (root: string, args: string[]): string | null => {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return result.status === 0 ? result.stdout : null;
};

/** Source files a graph should hold: a new one it lacks means edges are missing. */
const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|java|kt|kts|rs|rb|php|cs|c|cc|cpp|h|hpp|swift|scala|lua|dart)$/;

/** Files changed since `commit` (commits since, staged, unstaged) and code files added since (committed or untracked). null when git cannot tell. */
function changedSince(root: string, commit: string): { changed: string[]; added: string[] } | null {
  if (!/^[0-9a-f]{7,64}$/i.test(commit)) return null;
  const status = git(root, ['diff', '--name-status', '--no-renames', commit, '--']);
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard']);
  if (status === null || untracked === null) return null;
  const rows = status.split('\n').filter(Boolean).map((line) => line.split('\t') as [string, string]);
  const added = [...rows.filter(([kind]) => kind === 'A').map(([, path]) => path), ...untracked.split('\n').filter(Boolean)].filter((path) => CODE_FILE.test(path));
  return { changed: rows.map(([, path]) => path), added: [...new Set(added)].sort() };
}

type Skipped = GraphifyRead['skipped'];
type Take = (item: { _origin?: unknown; source_location?: unknown }) => boolean;

/**
 * Files and symbols of the nodes kept, and the key each kept node id maps to. Node ids are the tool's
 * own and change between its versions: they are only used inside one read.
 */
function readNodes(nodes: readonly RawNode[], take: Take, skipped: Skipped): { keyOf: Map<string, string>; symbols: GraphSymbol[]; files: Set<string> } {
  const keyOf = new Map<string, string>();
  const symbols: GraphSymbol[] = [];
  const files = new Set<string>();
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || typeof node.id !== 'string') {
      skipped.malformed += 1;
      continue;
    }
    if (node.external === true || text(node.source_file) === '') {
      skipped.external += 1;
      continue;
    }
    if (!take(node)) {
      skipped.semantic += 1;
      continue;
    }
    const file = projectPath(node.source_file);
    if (!file) {
      skipped.outsideProject += 1;
      continue;
    }
    files.add(file);
    const label = text(node.label);
    const line = lineOf(node.source_location);
    if (label === posix.basename(file) && line <= 1) {
      keyOf.set(node.id, file);
      continue;
    }
    const name = nameOf(label);
    const id = `${file}#${name}@${line}`;
    keyOf.set(node.id, id);
    symbols.push({ id, name, kind: kindOf(label), file, line, exported: false, provenance: node._origin === 'semantic' ? 'inferred' : 'extracted' });
  }
  return { keyOf, symbols, files };
}

/** Edges between kept nodes, with the tool's confidence; an unknown relation is kept as `references`. */
function readEdges(rawEdges: readonly RawEdge[], keyOf: ReadonlyMap<string, string>, take: Take, skipped: Skipped): GraphEdge[] {
  const edges: GraphEdge[] = [];
  for (const edge of rawEdges) {
    if (!edge || typeof edge !== 'object') {
      skipped.malformed += 1;
      continue;
    }
    if (!take(edge)) {
      skipped.semantic += 1;
      continue;
    }
    const from = keyOf.get(text(edge._src ?? edge.source, 1024));
    const to = keyOf.get(text(edge._tgt ?? edge.target, 1024));
    if (!from || !to) {
      skipped.external += 1;
      continue;
    }
    const relation = text(edge.relation, 64);
    if (!RELATIONS[relation] && relation !== 'references' && relation !== 'uses') skipped.otherRelation += 1;
    const tier = text(edge.confidence, 16).toUpperCase();
    const score = typeof edge.confidence_score === 'number' && edge.confidence_score >= 0 && edge.confidence_score <= 1 ? edge.confidence_score : (DEFAULT_SCORE[tier] ?? 0.2);
    edges.push({ from, to, kind: RELATIONS[relation] ?? 'references', provenance: tier === 'EXTRACTED' && fromParser(edge) ? 'extracted' : 'inferred', confidence: score });
  }
  return edges;
}

/** The graph file read into a snapshot; null when it is missing. Throws with a plain reason when it cannot be used. */
export function readGraphify(root: string, options: GraphifyOptions = {}): GraphifyRead | null {
  const path = options.path ?? GRAPHIFY_GRAPH;
  let stat: { size: number; mtime: Date };
  try {
    stat = statSync(safeProjectPath(root, path));
  } catch {
    return null;
  }
  if (stat.size > MAX_GRAPHIFY_BYTES) throw new Error(`${path} is ${stat.size} bytes, over the ${MAX_GRAPHIFY_BYTES}-byte limit: it is not read`);
  const content = readProjectFile(root, path);
  if (content === null) return null;
  let doc: { graph?: { schema_version?: unknown; graphify_version?: unknown }; nodes?: unknown; links?: unknown; edges?: unknown; built_at_commit?: unknown };
  try {
    doc = JSON.parse(content.toString('utf8')) as typeof doc;
  } catch {
    throw new Error(`${path} is not JSON`);
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.nodes)) throw new Error(`${path} has no node list: it is not a node-link graph`);
  const schemaVersion = typeof doc.graph?.schema_version === 'number' ? doc.graph.schema_version : null;
  if (schemaVersion !== null && schemaVersion > SCHEMA_VERSION) throw new Error(`${path} has schema version ${schemaVersion}; only ${SCHEMA_VERSION} is understood`);

  const skipped: Skipped = { semantic: 0, external: 0, outsideProject: 0, malformed: 0, otherRelation: 0 };
  const take: Take = (item) => options.semantic === true || fromParser(item);
  const { keyOf, symbols, files } = readNodes(doc.nodes as RawNode[], take, skipped);
  const rawEdges = Array.isArray(doc.links) ? doc.links : Array.isArray(doc.edges) ? doc.edges : [];
  const edges = readEdges(rawEdges as RawEdge[], keyOf, take, skipped);

  const builtAtCommit = typeof doc.built_at_commit === 'string' ? text(doc.built_at_commit, 64) : null;
  const changed = builtAtCommit ? changedSince(root, builtAtCommit) : null;
  const staleFiles = changed ? [...new Set([...changed.changed.filter((file) => files.has(file)), ...changed.added.filter((file) => !files.has(file))])].sort() : [];
  const limits = [
    'read from a file another tool wrote; the toolkit does not check it against the code beyond its commit and changed files',
    'calls bound by name are rated INFERRED by that tool and kept as inferred here; dynamic dispatch is not seen',
    options.semantic ? 'model-generated items are included and marked inferred' : 'model-generated items are left out',
  ];
  if (schemaVersion === null) limits.push('the file has no schema version (older writer): read best-effort');
  return {
    snapshot: {
      provider: { id: GRAPHIFY_PROVIDER, version: text(doc.graph?.graphify_version, 32) || 'unknown' },
      builtAt: stat.mtime.toISOString(),
      freshness: changed === null ? 'unknown' : staleFiles.length ? 'stale' : 'fresh',
      staleFiles,
      symbols,
      edges,
      coverage: { files: files.size, languages: [], edgeKinds: [...new Set(edges.map((edge) => edge.kind))].sort(), skipped: skipped.outsideProject + skipped.malformed, truncated: false, limits },
    },
    skipped,
    schemaVersion,
    builtAtCommit,
  };
}

export const graphifyProvider: CodeGraphProvider = {
  id: GRAPHIFY_PROVIDER,
  status(root: string): ProviderStatus {
    const base = { id: GRAPHIFY_PROVIDER, kind: 'code-graph' as const, origin: 'external' as const };
    try {
      const read = readGraphify(root);
      if (!read) return { ...base, available: false, detail: `no ${GRAPHIFY_GRAPH}: the toolkit reads it when the user generates it, and never runs that tool` };
      const { snapshot } = read;
      return { ...base, available: true, detail: `${GRAPHIFY_GRAPH}: ${snapshot.coverage.files} file(s), ${snapshot.symbols.length} symbol(s), ${snapshot.edges.length} edge(s) (${snapshot.coverage.edgeKinds.join(', ') || 'none'}); ${snapshot.freshness}${snapshot.staleFiles.length ? `, ${snapshot.staleFiles.length} file(s) changed since it was built` : ''}` };
    } catch (error) {
      return { ...base, available: false, detail: `${GRAPHIFY_GRAPH} cannot be used: ${(error as Error).message}` };
    }
  },
  snapshot(root: string): GraphSnapshot | null {
    try {
      return readGraphify(root)?.snapshot ?? null;
    } catch {
      return null;
    }
  },
};

/** Paths of files whose symbols point at a symbol or file of `targets` through an edge (calls, inherits, imports…). */
export function externalUsers(snapshot: GraphSnapshot, targets: readonly string[]): Array<{ path: string; kind: EdgeKind; provenance: GraphEdge['provenance']; confidence: number; target: string }> {
  const fileOf = (key: string) => key.split('#')[0]!;
  const wanted = new Set(targets);
  const best = new Map<string, { path: string; kind: EdgeKind; provenance: GraphEdge['provenance']; confidence: number; target: string }>();
  for (const edge of snapshot.edges) {
    if (edge.kind === 'contains') continue;
    const target = fileOf(edge.to);
    const user = fileOf(edge.from);
    if (!wanted.has(target) || wanted.has(user)) continue;
    const key = `${user}\u0000${edge.kind}`;
    const known = best.get(key);
    if (!known || edge.confidence > known.confidence) best.set(key, { path: user, kind: edge.kind, provenance: edge.provenance, confidence: edge.confidence, target: edge.to });
  }
  return [...best.values()].sort((a, b) => b.confidence - a.confidence || a.path.localeCompare(b.path));
}
