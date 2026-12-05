import {
  assembleContext,
  contradictions,
  terms,
  usesOf,
  type AssembleOptions,
  type ContextCandidate,
  type ContextPack,
  type GraphCoverage,
  type GraphSnapshot,
  type GraphSymbol,
} from '../../core/context-intel';
import { decisionStates, type MemoryAdvice } from '../../core/memory';
import { detectProject } from '../../core/project-detection';
import { analyzeImpact, AREA_RULES, buildProjectModel, moduleOf, type RepoGraph } from '../../core/project-intelligence';
import type { ImpactReport } from '../../core/contracts';
import { matchesAnyGlob } from '../../shared/glob';
import { readProjectFile } from '../../shared/project-fs';
import { readFoundationsLock } from '../foundation';
import { readLatestHandoff } from '../handoff';
import { loadMemory, memoryForFiles, type Trust } from '../memory';
import { git } from '../run-files';
import { buildTaskContext } from '../spec-intel';
import { teamRole } from '../../core/team';
import { roleFoundation } from '../team';
import { builtinGraph, type BuiltinGraph } from './graph';
import { externalUsers, graphifyProvider } from './graphify';
import { appendJournal, fieldText, readJournal } from './journal';
import { searchOutputs } from './outputs';

const TEST_PATTERNS = AREA_RULES.find((rule) => rule.id === 'tests')!.patterns;
const MAX_SYMBOLS = 50;
const MAX_USERS_READ = 200;

const JS_FILE = /\.[cm]?[jt]sx?$/;
// JS/TS: only what vitest and jest collect by default; a helper in a test folder is not a test to run.
const RUNNER_TEST = /(\.(test|spec)\.[cm]?[jt]sx?$)|((^|\/)__tests__\/)/;

const isTest = (path: string) => (JS_FILE.test(path) ? RUNNER_TEST.test(path) : matchesAnyGlob(path, TEST_PATTERNS));

/** Files that reach the seeds through imports, with the number of steps; all of them unless `depth` is given. */
export function dependentsOf(graph: RepoGraph, seeds: readonly string[], depth = Infinity): Map<string, number> {
  const distance = new Map<string, number>();
  const seedSet = new Set(seeds);
  let frontier = [...seeds];
  for (let step = 1; step <= depth && frontier.length; step += 1) {
    const next: string[] = [];
    for (const path of frontier) {
      for (const importer of graph.importedBy.get(path) ?? []) {
        if (seedSet.has(importer) || distance.has(importer)) continue;
        distance.set(importer, step);
        next.push(importer);
      }
    }
    frontier = next;
  }
  return distance;
}

export interface SymbolImpact {
  id: string;
  name: string;
  kind: GraphSymbol['kind'];
  line: number;
  /** Files that import the symbol's file and use its name (inferred), with the lines. */
  users: Array<{ path: string; lines: number[] }>;
}

export interface ContextImpact {
  schemaVersion: 'context-impact/v1';
  files: string[];
  provider: { id: string; version: string; coverage: GraphCoverage };
  /** Files given that the graph does not hold (not a source file of a parsed language, or new). */
  notCovered: string[];
  dependencies: Array<{ path: string; provenance: 'extracted' }>;
  dependents: Array<{ path: string; distance: number; provenance: 'extracted' }>;
  /** Tests to run: those that reach a changed file through imports, then those named after it. */
  tests: Array<{ path: string; via: 'imports' | 'name' | 'changed'; distance: number | null; provenance: 'extracted' | 'heuristic' }>;
  symbols: SymbolImpact[];
  /** Modules of the dependents, for a reviewer to look at. */
  modules: string[];
  areas: ImpactReport['areas'];
  risk: ImpactReport['risk'];
  riskReasons: string[];
  owners: ImpactReport['owners'];
  /** Approved project memory whose scope matches a changed file. */
  decisions: MemoryAdvice[];
  conventions: MemoryAdvice[];
  memoryExcluded: Array<{ id: string; trust: Trust; detail: string }>;
  /** What an external graph adds (calls, inheritance), kept apart from the built-in facts. */
  external: ExternalImpact | null;
  warnings: string[];
}

export interface ExternalImpact {
  provider: { id: string; version: string };
  freshness: GraphSnapshot['freshness'];
  staleFiles: string[];
  /** Files with an edge into a changed file, with the edge kind and the provider's own confidence. */
  users: ReturnType<typeof externalUsers>;
}

/** Symbols the changed files declare, and the importing files that use each name. */
function symbolImpact(root: string, built: BuiltinGraph, files: readonly string[]): { symbols: SymbolImpact[]; capped: boolean } {
  const declared = built.snapshot.symbols.filter((symbol) => files.includes(symbol.file) && symbol.exported);
  const symbols: SymbolImpact[] = [];
  const texts = new Map<string, string | null>();
  const textOf = (path: string) => {
    if (!texts.has(path)) texts.set(path, texts.size < MAX_USERS_READ ? (readProjectFile(root, path)?.toString('utf8') ?? null) : null);
    return texts.get(path) ?? null;
  };
  for (const symbol of declared.slice(0, MAX_SYMBOLS)) {
    const users: SymbolImpact['users'] = [];
    for (const importer of built.graph.importedBy.get(symbol.file) ?? []) {
      const text = textOf(importer);
      const lines = text ? usesOf(symbol.name, text, 10) : [];
      if (lines.length) users.push({ path: importer, lines });
    }
    symbols.push({ id: symbol.id, name: symbol.name, kind: symbol.kind, line: symbol.line, users });
  }
  return { symbols, capped: declared.length > MAX_SYMBOLS };
}

/** `context impact`: what changing `files` reaches, which tests to run, and which decisions apply. */
export function contextImpact(root: string, files: readonly string[]): ContextImpact {
  const targets = [...new Set(files.map((file) => file.replace(/^\.\//, '')))];
  const built = builtinGraph(root);
  const { graph } = built;
  const notCovered = targets.filter((file) => !graph.files.has(file));
  const covered = targets.filter((file) => graph.files.has(file));
  const reach = dependentsOf(graph, covered);
  const dependents = [...reach].map(([path, distance]) => ({ path, distance, provenance: 'extracted' as const })).sort((a, b) => a.distance - b.distance || a.path.localeCompare(b.path));
  const dependencies = [...new Set(covered.flatMap((file) => graph.files.get(file)?.imports ?? []))].filter((path) => !targets.includes(path)).sort().map((path) => ({ path, provenance: 'extracted' as const }));
  const model = buildProjectModel(root, detectProject(root));
  const report = analyzeImpact(model, targets);
  const tests: ContextImpact['tests'] = [
    ...targets.filter(isTest).map((path) => ({ path, via: 'changed' as const, distance: 0, provenance: 'extracted' as const })),
    ...dependents.filter((file) => isTest(file.path)).map((file) => ({ path: file.path, via: 'imports' as const, distance: file.distance, provenance: 'extracted' as const })),
  ];
  for (const path of report.relatedTests) if (isTest(path) && !tests.some((test) => test.path === path)) tests.push({ path, via: 'name', distance: null, provenance: 'heuristic' });
  const { symbols, capped } = symbolImpact(root, built, covered);
  const memory = memoryForFiles(root, targets);
  const warnings: string[] = [];
  if (notCovered.length) warnings.push(`${notCovered.length} file(s) are not in the graph (not a source file of ${built.snapshot.coverage.languages.join('/')}, or new): their dependents are unknown`);
  if (built.snapshot.coverage.truncated) warnings.push('the project has more files than the scan limit: the graph is partial');
  if (capped) warnings.push(`only the first ${MAX_SYMBOLS} exported symbols are traced`);
  const unresolved = [...reach.keys(), ...covered].filter((path) => (graph.files.get(path)?.unresolved.length ?? 0) > 0);
  if (unresolved.length) warnings.push(`${unresolved.length} file(s) on the path have imports that point at no project file: an edge may be missing`);
  if (covered.length && tests.filter((test) => test.via !== 'name').length === 0) warnings.push('no test reaches the changed files through imports: the change may be untested');
  const externalGraph = graphifyProvider.snapshot(root);
  const external: ExternalImpact | null = externalGraph
    ? { provider: externalGraph.provider, freshness: externalGraph.freshness, staleFiles: externalGraph.staleFiles, users: externalUsers(externalGraph, targets) }
    : null;
  if (external?.freshness === 'stale') warnings.push(`the ${external.provider.id} graph is stale: ${external.staleFiles.length} file(s) changed or added since it was built`);
  if (external?.freshness === 'unknown') warnings.push(`the ${external.provider.id} graph's age cannot be checked against git: treat its edges as possibly out of date`);
  return {
    schemaVersion: 'context-impact/v1',
    files: targets,
    provider: { ...built.snapshot.provider, coverage: built.snapshot.coverage },
    notCovered,
    dependencies,
    dependents,
    tests,
    symbols,
    modules: [...new Set(dependents.map((file) => moduleOf(file.path)))].sort(),
    areas: report.areas,
    risk: report.risk,
    riskReasons: report.riskReasons,
    owners: report.owners,
    decisions: memory.advice.filter((item) => item.kind === 'decision'),
    conventions: memory.advice.filter((item) => item.kind !== 'decision'),
    memoryExcluded: memory.excluded,
    external,
    warnings,
  };
}

export interface PackRequest {
  task: string;
  files?: string[];
  /** Extra search words; the task text is always searched. */
  query?: string;
  spec?: { id: string; task: string };
  /** Team role the package is for: narrows the foundation to what that role works from. */
  role?: string;
  budgetBytes?: number;
  includeStale?: boolean;
}

const headCommit = (root: string) => git(root, ['rev-parse', 'HEAD']);

function specCandidates(root: string, spec: NonNullable<PackRequest['spec']>): ContextCandidate[] {
  const { context, path } = buildTaskContext(root, spec.id, spec.task);
  const categoryOf = (kind: string): ContextCandidate['category'] => (['principle', 'decision', 'contract'].includes(kind) ? 'decision' : kind === 'memory' ? 'memory' : kind === 'file' ? 'source' : kind === 'related' ? 'graph' : 'task');
  return context.items.map((item) => ({
    category: categoryOf(item.kind),
    id: `spec:${spec.id}/${item.kind}/${item.id}`,
    text: item.text,
    source: `spec ${spec.id}`,
    provenance: 'recorded',
    reliability: 'recorded',
    freshness: 'fresh',
    relevance: 1,
    complete: true,
    retrieve: `cat ${path}`,
    pinned: item.kind === 'task' || item.kind === 'scenario',
  }));
}

function graphCandidates(root: string, built: BuiltinGraph, files: readonly string[], words: Set<string>): ContextCandidate[] {
  const candidates: ContextCandidate[] = [];
  const covered = files.filter((file) => built.graph.files.has(file));
  const symbolsOf = (path: string) => built.snapshot.symbols.filter((symbol) => symbol.file === path && symbol.exported).map((symbol) => symbol.name);
  for (const file of files) {
    const content = readProjectFile(root, file);
    const names = symbolsOf(file);
    candidates.push({
      category: 'source',
      id: file,
      text: content === null ? 'new file (does not exist yet)' : `${content.length} bytes, ${content.toString('utf8').split('\n').length} lines${names.length ? `; declares ${names.slice(0, 15).join(', ')}${names.length > 15 ? ', …' : ''}` : ''}`,
      source: 'project',
      provenance: 'extracted',
      reliability: 'extracted',
      freshness: 'fresh',
      relevance: 1,
      complete: false,
      retrieve: `read ${file}`,
      pinned: true,
    });
  }
  for (const [path, distance] of dependentsOf(built.graph, covered, 2)) {
    candidates.push({ category: 'graph', id: `used-by:${path}`, text: `${path} imports a task file${distance > 1 ? ` (${distance} steps)` : ''}${isTest(path) ? '; it is a test to run' : ''}`, source: built.snapshot.provider.id, provenance: 'extracted', reliability: 'extracted', freshness: 'fresh', relevance: (isTest(path) ? 0.9 : 0.8) / distance, complete: true, retrieve: `read ${path}` });
  }
  for (const target of [...new Set(covered.flatMap((file) => built.graph.files.get(file)?.imports ?? []))].filter((path) => !files.includes(path))) {
    candidates.push({ category: 'graph', id: `uses:${target}`, text: `a task file imports ${target}${symbolsOf(target).length ? ` (declares ${symbolsOf(target).slice(0, 10).join(', ')})` : ''}`, source: built.snapshot.provider.id, provenance: 'extracted', reliability: 'extracted', freshness: 'fresh', relevance: 0.7, complete: true, retrieve: `read ${target}` });
  }
  // Symbols the task names, wherever they are declared.
  for (const symbol of built.snapshot.symbols.filter((item) => words.has(item.name.toLowerCase())).slice(0, 20)) {
    candidates.push({ category: 'graph', id: `symbol:${symbol.id}`, text: `${symbol.kind} ${symbol.name} is declared at ${symbol.file}:${symbol.line}${symbol.exported ? ' (exported)' : ''}`, source: built.snapshot.provider.id, provenance: 'heuristic', reliability: 'heuristic', freshness: 'fresh', relevance: 0.75, complete: true, retrieve: `read ${symbol.file}` });
  }
  return candidates;
}

function memoryCandidates(root: string, files: readonly string[], words: Set<string>): { candidates: ContextCandidate[]; warnings: string[] } {
  const scoped = memoryForFiles(root, files);
  const scopedIds = new Set(scoped.advice.map((item) => item.id));
  const { records } = loadMemory(root);
  const states = decisionStates(records.map((loaded) => loaded.record));
  const candidates: ContextCandidate[] = [];
  const subjects: Array<{ id: string; text: string; subject: string | null }> = [];
  const add = (advice: MemoryAdvice, relevance: number, title: string) => {
    const id = `${advice.id}@v${advice.version}`;
    candidates.push({ category: advice.kind === 'decision' ? 'decision' : 'memory', id, text: advice.text, source: 'memory', provenance: 'recorded', reliability: advice.confidence === 'high' ? 'verified' : 'recorded', freshness: 'fresh', relevance, complete: true, retrieve: `memory show ${advice.id}` });
    subjects.push({ id, text: advice.text, subject: title });
  };
  for (const loaded of records) {
    const last = loaded.record.versions[loaded.record.versions.length - 1]!;
    // Same rule as memoryForFiles: only signed or committed entries reach an agent.
    if (states.get(loaded.record.id)?.state !== 'active' || (loaded.trust !== 'signed' && loaded.trust !== 'committed')) continue;
    const advice = scoped.advice.find((item) => item.id === loaded.record.id);
    if (advice) add(advice, 1, last.title);
    else if (!scopedIds.has(loaded.record.id) && terms(`${last.title} ${last.statement}`).some((word) => words.has(word))) {
      add({ id: loaded.record.id, version: last.version, kind: last.kind, confidence: last.confidence, text: `${last.title}: ${last.statement}` }, 0.5, last.title);
    }
  }
  const warnings = scoped.excluded.map((item) => `memory ${item.id} not used (${item.trust}): ${item.detail}`);
  for (const [a, b, subject] of contradictions(subjects)) {
    for (const candidate of candidates) if (candidate.id === a || candidate.id === b) candidate.contradicts = [...(candidate.contradicts ?? []), candidate.id === a ? b : a];
    warnings.push(`two approved memory entries are about "${subject}" and say different things: ${a}, ${b}`);
  }
  return { candidates, warnings };
}

function sessionCandidates(root: string): ContextCandidate[] {
  const candidates: ContextCandidate[] = [];
  let handoff = null;
  try {
    handoff = readLatestHandoff(root);
  } catch {
    // An unreadable handoff is skipped; handoff write makes a new one.
  }
  if (handoff) {
    const head = headCommit(root);
    const freshness = handoff.project.commit && head ? (handoff.project.commit === head ? 'fresh' : 'stale') : 'unknown';
    const note = freshness === 'stale' ? ` (written at ${handoff.project.commit!.slice(0, 12)}, HEAD is now ${head!.slice(0, 12)})` : '';
    if (handoff.message) candidates.push({ category: 'session', id: `handoff:${handoff.generatedAt}:message`, text: handoff.message + note, source: 'handoff', provenance: 'recorded', reliability: 'recorded', freshness, relevance: 0.9, complete: true, retrieve: 'handoff show' });
    handoff.next.slice(0, 10).forEach((step, index) => candidates.push({ category: 'session', id: `handoff:${handoff.generatedAt}:next-${index + 1}`, text: step + note, source: 'handoff', provenance: 'recorded', reliability: 'recorded', freshness, relevance: 0.85 - index * 0.02, complete: true, retrieve: 'handoff show' }));
  }
  const { events } = readJournal(root, 20);
  events
    .filter((event) => event.kind === 'command' || event.kind === 'note')
    .reverse()
    .slice(0, 10)
    .forEach((event, index) =>
      candidates.push({
        category: event.kind === 'command' ? 'evidence' : 'session',
        id: `journal:${event.at}`,
        text: event.kind === 'command' ? `${fieldText(event.command)} → exit ${fieldText(event.exitCode) || 'none'}${event.interrupted ? ` (${fieldText(event.interrupted)})` : ''}; output ${fieldText(event.output)}` : fieldText(event.text),
        source: 'journal',
        provenance: 'recorded',
        reliability: 'recorded',
        freshness: 'unknown',
        relevance: 0.7 - index * 0.03,
        complete: true,
        ...(event.output ? { retrieve: `context show ${fieldText(event.output)}` } : {}),
      }),
    );
  return candidates;
}

const MAX_TASK_STANDARDS = 5;

/** Base Code and Base Source Code for the task: adopted standards, matching standards, verified implementations. */
function foundationCandidates(root: string, task: string, role: string | undefined): { candidates: ContextCandidate[]; warnings: string[] } {
  if (role && !teamRole(role)) throw new Error(`unknown role "${role}"`);
  let found: ReturnType<typeof roleFoundation>;
  let adopted: string[];
  try {
    found = roleFoundation(root, task, role);
    adopted = readFoundationsLock(root).standards.map((item) => item.id);
  } catch (error) {
    return { candidates: [], warnings: [`foundation not read: ${(error as Error).message}`] };
  }
  const byId = new Map([...found.selection.standards, ...found.selection.recommended].map((candidate) => [candidate.id, candidate]));
  const base = { category: 'foundation' as const, source: 'foundation', freshness: 'fresh' as const, complete: false };
  const candidates: ContextCandidate[] = found.implementations.map((impl) => {
    const candidate = byId.get(impl.id)!;
    const verified = candidate.evidence === 'pass';
    const cautions = impl.cautions.length ? `; check: ${impl.cautions.join('; ')}` : '';
    return { ...base, id: `foundation:${impl.id}`, text: `Reuse ${impl.id} ${impl.version} (${candidate.name}; license ${candidate.license}; tests ${candidate.evidence}) instead of writing it again: foundation apply ${impl.id}${cautions}`, provenance: 'recorded', reliability: verified ? 'verified' : 'unverified', relevance: Math.min(1, impl.score), retrieve: `foundation show ${impl.id}` };
  });
  const taskStandards = new Set(found.standards.filter((id) => !adopted.includes(id)).slice(0, MAX_TASK_STANDARDS));
  for (const id of adopted.filter((item) => found.standards.includes(item) || !role)) {
    candidates.push({ ...base, id: `foundation:${id}`, text: `The project follows ${id}${byId.get(id) ? ` (${byId.get(id)!.name})` : ''}; foundation check ${id} runs its checks`, provenance: 'recorded', reliability: 'recorded', relevance: 0.85, retrieve: `foundation show ${id}` });
  }
  for (const id of taskStandards) {
    const candidate = byId.get(id);
    candidates.push({ ...base, id: `foundation:${id}`, text: `Standard ${id}${candidate ? ` (${candidate.name}): ${candidate.reasons[0] ?? 'matches the task'}` : ' applies to the role'}`, provenance: 'heuristic', reliability: 'heuristic', relevance: Math.min(0.8, (candidate?.score ?? 0.5) * 0.8), retrieve: `foundation show ${id}` });
  }
  return { candidates, warnings: [] };
}

function outputCandidates(root: string, query: string): { candidates: ContextCandidate[]; warnings: string[] } {
  const { hits, problems } = searchOutputs(root, query, { limit: 5, maxBytes: 3 * 1024 });
  const top = hits[0]?.score ?? 1;
  return {
    candidates: hits.map((hit) => ({ category: 'output', id: `${hit.doc}:${hit.line}`, text: `${hit.label}\n${hit.excerpt}`, source: `output:${hit.doc}`, provenance: 'recorded', reliability: 'recorded', freshness: 'unknown', relevance: Math.max(0.2, hit.score / top) * 0.8, complete: false, retrieve: `context show ${hit.doc} --lines ${hit.line}-${hit.line + hit.lines - 1}` })),
    warnings: problems,
  };
}

/** `context pack`: the context for one task, from every source, within the budget. */
export function buildContextPack(root: string, request: PackRequest): ContextPack {
  const files = [...new Set((request.files ?? []).map((file) => file.replace(/^\.\//, '')))];
  const words = new Set(terms(`${request.task} ${request.query ?? ''}`));
  const candidates: ContextCandidate[] = [{ category: 'task', id: 'task', text: request.task, source: 'request', provenance: 'recorded', reliability: 'recorded', freshness: 'fresh', relevance: 1, complete: true, pinned: true }];
  const warnings: string[] = [];
  if (request.spec) candidates.push(...specCandidates(root, request.spec));
  const built = builtinGraph(root);
  candidates.push(...graphCandidates(root, built, files, words));
  const memory = memoryCandidates(root, files, words);
  candidates.push(...memory.candidates);
  warnings.push(...memory.warnings);
  candidates.push(...sessionCandidates(root));
  const foundation = foundationCandidates(root, request.task, request.role);
  candidates.push(...foundation.candidates);
  warnings.push(...foundation.warnings);
  const outputs = outputCandidates(root, `${request.task} ${request.query ?? ''}`);
  candidates.push(...outputs.candidates);
  warnings.push(...outputs.warnings);
  if (built.snapshot.coverage.truncated) warnings.push('the project has more files than the scan limit: graph items may be missing');
  const options: AssembleOptions = { ...(request.budgetBytes ? { budgetBytes: request.budgetBytes } : {}), ...(request.includeStale ? { includeStale: true } : {}) };
  const pack = assembleContext(request.task, candidates, options);
  appendJournal(root, { kind: 'pack', task: request.task.slice(0, 200), items: pack.items.length, dropped: pack.dropped.length, bytes: pack.bytes });
  return { ...pack, warnings: [...warnings, ...pack.warnings] };
}
