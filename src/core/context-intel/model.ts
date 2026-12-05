/**
 * Context Intelligence: the contract every context source meets, so the assembler, impact analysis
 * and the host adapters never depend on one provider. A fact always says where it came from, how it
 * was obtained and how fresh it is; nothing a provider infers is presented as read from the code.
 */

/**
 * How a fact was obtained.
 * - extracted: read from the code by a parser (an import statement as written);
 * - heuristic: read from the text by a pattern (a declaration matched by a regular expression);
 * - inferred: concluded from other facts (a name that appears in a file that imports its module);
 * - recorded: stated by a person or a run and kept with its evidence (project memory, a command output).
 */
export type Provenance = 'extracted' | 'heuristic' | 'inferred' | 'recorded';
export const PROVENANCES: readonly Provenance[] = ['extracted', 'heuristic', 'inferred', 'recorded'];

/** fresh: matches the current files; stale: built from content that changed since; unknown: cannot tell. */
export type Freshness = 'fresh' | 'stale' | 'unknown';

export type EdgeKind = 'imports' | 'calls' | 'inherits' | 'references' | 'tests' | 'contains';
export type SymbolKind = 'function' | 'class' | 'interface' | 'type' | 'enum' | 'variable' | 'method' | 'module' | 'other';

export interface GraphSymbol {
  /** `<file>#<name>`, unique within a snapshot. */
  id: string;
  name: string;
  kind: SymbolKind;
  file: string;
  line: number;
  exported: boolean;
  provenance: Provenance;
}

export interface GraphEdge {
  /** A file path or a symbol id. */
  from: string;
  to: string;
  kind: EdgeKind;
  provenance: Provenance;
  /** 0–1: how likely the edge is real, as the provider rates it; 1 for a parsed import. */
  confidence: number;
}

/** What a provider covered, so a consumer never mistakes a partial graph for a complete one. */
export interface GraphCoverage {
  /** Files the provider read. */
  files: number;
  /** Languages it parsed, and edge kinds it can produce at all. */
  languages: string[];
  edgeKinds: EdgeKind[];
  /** Files it skipped (too large, unsupported language, outside its limit). */
  skipped: number;
  truncated: boolean;
  /** Plain statements of what this provider cannot see. */
  limits: string[];
}

export interface GraphSnapshot {
  provider: { id: string; version: string };
  /** When the provider built what this snapshot was read from (ISO time). */
  builtAt: string;
  freshness: Freshness;
  /** Files whose content changed after the snapshot was built; they make it stale. */
  staleFiles: string[];
  symbols: GraphSymbol[];
  edges: GraphEdge[];
  coverage: GraphCoverage;
}

export interface ProviderStatus {
  id: string;
  kind: 'code-graph' | 'context-runtime';
  /** built-in: ships with the toolkit; external: read from another tool's output, never run by the toolkit. */
  origin: 'built-in' | 'external';
  available: boolean;
  /** Why it is not available, or what it read. */
  detail: string;
}

/**
 * A Code Graph Provider gives a snapshot of the project's structure. It must not run project code,
 * reach the network or write outside the toolkit's state directory, and must answer `status` quickly.
 */
export interface CodeGraphProvider {
  readonly id: string;
  status(root: string): ProviderStatus;
  /** null when the provider is not available; never throws for a missing or unreadable source. */
  snapshot(root: string): GraphSnapshot | null;
}

/** Categories of the context package, in the order a budget protects them. */
export type ContextCategory = 'task' | 'source' | 'graph' | 'decision' | 'foundation' | 'memory' | 'session' | 'output' | 'evidence';
export const CONTEXT_CATEGORIES: readonly ContextCategory[] = ['task', 'source', 'graph', 'decision', 'foundation', 'memory', 'session', 'output', 'evidence'];

/** Source reliability, best first. */
export type Reliability = 'verified' | 'extracted' | 'recorded' | 'heuristic' | 'inferred' | 'unverified';

export interface ContextCandidate {
  category: ContextCategory;
  id: string;
  text: string;
  /** Who produced it: a provider id, `memory`, `spec`, `journal`, `output:<id>`. */
  source: string;
  provenance: Provenance;
  reliability: Reliability;
  freshness: Freshness;
  /** 0–1: how closely it matches the task (graph distance, search score, scope match). */
  relevance: number;
  /** False when the text is a part of something larger that can be fetched (`retrieve`). */
  complete: boolean;
  /** Command that returns the whole item, for one that was cut or left out. */
  retrieve?: string;
  /** Ids of candidates this one contradicts (two active decisions with the same subject, a fact and a newer one). */
  contradicts?: string[];
  /** Kept whatever the budget (the task itself, its acceptance). */
  pinned?: boolean;
}
