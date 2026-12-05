import { indexText, searchIndexes, type TextIndex } from '../context-intel';
import { licenseDecision } from './license';
import type { FoundationDiagnostic, FoundationEntry, FoundationKind, LoadedFoundation, StandardEntry } from './model';

/** Relations stored once by authors and derived in both directions here (Backstage keeps relation pairs the same way). */
export interface Relations {
  dependsOn: string[];
  usedBy: string[];
  extends: string[];
  extendedBy: string[];
  replacedBy: string | null;
  replaces: string[];
}

export interface SearchResult {
  id: string;
  kind: FoundationKind;
  score: number;
  line: number;
}

const error = (item: LoadedFoundation, code: string, message: string): FoundationDiagnostic => ({ severity: 'error', code, file: item.file, id: item.entry.id, message });
const warning = (item: LoadedFoundation, code: string, message: string): FoundationDiagnostic => ({ severity: 'warning', code, file: item.file, id: item.entry.id, message });

function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

/** Standard checks: unique ids, layers that exist, patterns that compile. */
function checkProblems(item: LoadedFoundation & { entry: StandardEntry }): FoundationDiagnostic[] {
  const problems: FoundationDiagnostic[] = [];
  const seen = new Set<string>();
  for (const check of item.entry.checks) {
    if (seen.has(check.id)) problems.push(error(item, 'E_CHECK_ID', `check "${check.id}" is declared twice`));
    seen.add(check.id);
    if (check.type === 'boundary') {
      for (const [layer, allowed] of Object.entries(check.allow)) {
        for (const name of [layer, ...allowed]) if (!(name in check.layers)) problems.push(error(item, 'E_CHECK_LAYER', `check "${check.id}" names layer "${name}", which is not declared`));
      }
    }
    if (check.type === 'forbidden-pattern' && !compiles(check.pattern)) problems.push(error(item, 'E_CHECK_PATTERN', `check "${check.id}" has a pattern that does not compile`));
  }
  return problems;
}

function cycleThrough(start: string, edges: Map<string, string[]>): string[] | null {
  const path: string[] = [];
  const visit = (id: string): string[] | null => {
    if (path.includes(id)) return [...path.slice(path.indexOf(id)), id];
    path.push(id);
    for (const next of edges.get(id) ?? []) {
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    path.pop();
    return null;
  };
  return visit(start);
}

/**
 * The foundation registry: entries by id, derived relations, semantic validation and search. It holds
 * metadata and text; reading files, running tests and writing projects happen in the app layer.
 */
export class FoundationRegistry {
  private readonly byId = new Map<string, LoadedFoundation>();
  private readonly texts: Array<{ doc: string; index: TextIndex }> = [];

  constructor(
    readonly items: readonly LoadedFoundation[],
    /** Searchable text of each entry: metadata plus its body or docs. */
    textOf: (item: LoadedFoundation) => string = (item) => item.entry.description,
  ) {
    for (const item of items) if (!this.byId.has(item.entry.id)) this.byId.set(item.entry.id, item);
    for (const item of this.byId.values()) {
      const { entry } = item;
      const header = [entry.id, entry.name, entry.description, entry.category, entry.tags.join(' '), entry.appliesTo.languages.join(' '), entry.appliesTo.frameworks.map((framework) => framework.name).join(' '), entry.appliesTo.architectures.join(' ')].join('\n');
      this.texts.push({ doc: entry.id, index: indexText(`${header}\n${textOf(item)}`) });
    }
  }

  get(id: string): FoundationEntry | undefined {
    return this.byId.get(id)?.entry;
  }

  loaded(id: string): LoadedFoundation | undefined {
    return this.byId.get(id);
  }

  list(kind?: FoundationKind): FoundationEntry[] {
    return [...this.byId.values()].map((item) => item.entry).filter((entry) => !kind || entry.kind === kind).sort((a, b) => a.id.localeCompare(b.id));
  }

  relations(id: string): Relations {
    const entry = this.get(id);
    const all = this.list();
    return {
      dependsOn: entry?.dependencies.foundations ?? [],
      usedBy: all.filter((other) => other.dependencies.foundations.includes(id)).map((other) => other.id),
      extends: entry?.kind === 'Standard' ? entry.extends : [],
      extendedBy: all.filter((other) => other.kind === 'Standard' && other.extends.includes(id)).map((other) => other.id),
      replacedBy: entry?.deprecation?.replacedBy ?? null,
      replaces: all.filter((other) => other.deprecation?.replacedBy === id).map((other) => other.id),
    };
  }

  /** Standards in `extends` order: each standard after the ones it extends, without repeats. */
  standardChain(id: string): StandardEntry[] {
    const out: StandardEntry[] = [];
    const visit = (current: string, trail: string[]) => {
      const entry = this.get(current);
      if (entry?.kind !== 'Standard' || trail.includes(current)) return;
      for (const parent of entry.extends) visit(parent, [...trail, current]);
      if (!out.includes(entry)) out.push(entry);
    };
    visit(id, []);
    return out;
  }

  /** Foundations an entry needs, transitively, dependencies first. Missing ids are reported, not skipped. */
  resolveDependencies(id: string): { order: string[]; missing: string[] } {
    const order: string[] = [];
    const missing: string[] = [];
    const visit = (current: string, trail: string[]) => {
      if (trail.includes(current) || order.includes(current)) return;
      const entry = this.get(current);
      if (!entry) {
        if (!missing.includes(current)) missing.push(current);
        return;
      }
      for (const dependency of entry.dependencies.foundations) visit(dependency, [...trail, current]);
      order.push(current);
    };
    visit(id, []);
    return { order, missing };
  }

  search(query: string, options: { kind?: FoundationKind; limit?: number } = {}): SearchResult[] {
    const best = new Map<string, SearchResult>();
    for (const hit of searchIndexes(this.texts, query, 200)) {
      const entry = this.get(hit.doc);
      if (!entry || (options.kind && entry.kind !== options.kind)) continue;
      const current = best.get(hit.doc);
      if (!current || hit.score > current.score) best.set(hit.doc, { id: hit.doc, kind: entry.kind, score: hit.score, line: hit.line });
    }
    return [...best.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, options.limit ?? 10);
  }

  /** Semantic checks the schema cannot express. `catalogRules` are the rule ids of the bundled catalog. */
  validate(catalogRules: ReadonlySet<string>): FoundationDiagnostic[] {
    const diagnostics: FoundationDiagnostic[] = [];
    const counted = new Map<string, number>();
    for (const item of this.items) counted.set(item.entry.id, (counted.get(item.entry.id) ?? 0) + 1);
    for (const item of this.items) {
      const { entry } = item;
      if ((counted.get(entry.id) ?? 0) > 1) diagnostics.push(error(item, 'E_DUPLICATE_ID', `id ${entry.id} is used by more than one entry`));
      for (const dependency of entry.dependencies.foundations) if (!this.byId.has(dependency)) diagnostics.push(error(item, 'E_REF', `depends on ${dependency}, which is not in the registry`));
      if (entry.deprecation?.replacedBy && !this.byId.has(entry.deprecation.replacedBy)) diagnostics.push(error(item, 'E_REF', `replacedBy ${entry.deprecation.replacedBy} is not in the registry`));
      if ((entry.lifecycle === 'deprecated') !== (entry.deprecation !== null)) diagnostics.push(error(item, 'E_DEPRECATION', 'lifecycle "deprecated" and a deprecation record go together'));
      const own = licenseDecision(entry.license);
      if (own.decision !== 'allow') diagnostics.push(error(item, 'E_LICENSE', `the entry's own license: ${own.reason}`));
      for (const dependency of [...entry.dependencies.runtime, ...entry.dependencies.dev]) {
        const decision = licenseDecision(dependency.license);
        if (decision.decision === 'deny') diagnostics.push(error(item, 'E_DEPENDENCY_LICENSE', `${dependency.name}: ${decision.reason}`));
        else if (decision.decision === 'review') diagnostics.push(warning(item, 'W_DEPENDENCY_LICENSE', `${dependency.name}: ${decision.reason}`));
      }
      if (entry.provenance.origin !== 'first-party' && entry.provenance.confidence >= 1) diagnostics.push(warning(item, 'W_PROVENANCE', 'content not written here should not claim confidence 1'));
      if (entry.kind === 'Standard') {
        for (const rule of entry.rules) if (!catalogRules.has(rule)) diagnostics.push(error(item, 'E_REF', `rule ${rule} is not in the catalog`));
        for (const parent of entry.extends) if (this.get(parent)?.kind !== 'Standard') diagnostics.push(error(item, 'E_REF', `extends ${parent}, which is not a standard in the registry`));
        const cycle = cycleThrough(entry.id, new Map(this.list('Standard').map((standard) => [standard.id, (standard as StandardEntry).extends])));
        if (cycle) diagnostics.push(error(item, 'E_CYCLE', `extends forms a cycle: ${cycle.join(' → ')}`));
        diagnostics.push(...checkProblems(item as LoadedFoundation & { entry: StandardEntry }));
      }
    }
    return diagnostics.sort((a, b) => a.file.localeCompare(b.file) || a.code.localeCompare(b.code) || a.message.localeCompare(b.message));
  }
}
