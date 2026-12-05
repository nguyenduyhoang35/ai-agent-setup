import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { builtinGraph, writeSymbolIndex } from '../../../src/app/context/graph';
import { GRAPHIFY_GRAPH, readGraphify } from '../../../src/app/context/graphify';
import { buildContextPack, contextImpact } from '../../../src/app/context/intel';
import { readJournal } from '../../../src/app/context/journal';
import { runAndStore, searchOutputs } from '../../../src/app/context/outputs';
import { buildHandoff, renderHandoff, writeHandoff } from '../../../src/app/handoff';
import { decideMemory, memoryForFiles, proposeMemory } from '../../../src/app/memory';
import { refreshRepoIndex, writeRepoIndex } from '../../../src/app/repo-index';
import { main, type CliIO } from '../../../src/cli/main';
import { AREA_RULES } from '../../../src/core/project-intelligence';
import type { MemoryContent } from '../../../src/core/memory';
import { symbolLanguage } from '../../../src/core/context-intel';
import { matchesAnyGlob } from '../../../src/shared/glob';
import { git } from './fixtures';
import { exportedFunctions, ORACLE_EXTENSIONS, oracleDependents, oracleGraph, referenceFinder, type OracleGraph } from './oracle';

/** Estimated tokens: bytes / 4. An estimate for comparison only, not a tokenizer count. */
export const tokens = (bytes: number) => Math.round(bytes / 4);
const isTest = (path: string) => matchesAnyGlob(path, AREA_RULES.find((rule) => rule.id === 'tests')!.patterns);
// Ground truth for "a test to run": what vitest and jest collect by default, not the toolkit's area rule.
const isRunnableTest = (path: string) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) || /(^|\/)__tests__\//.test(path);
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)]! : 0;
};
const round = (value: number, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits;

export interface Score {
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
}

export function score(found: Iterable<string>, truth: Iterable<string>, total: Score = { tp: 0, fp: 0, fn: 0, precision: null, recall: null }): Score {
  const want = new Set(truth);
  const got = new Set(found);
  const tp = [...got].filter((item) => want.has(item)).length;
  const next = { tp: total.tp + tp, fp: total.fp + got.size - tp, fn: total.fn + want.size - tp };
  return { ...next, precision: next.tp + next.fp ? round(next.tp / (next.tp + next.fp)) : null, recall: next.tp + next.fn ? round(next.tp / (next.tp + next.fn)) : null };
}

async function cliBytes(cwd: string, argv: string[]): Promise<{ bytes: number; out: string; code: number }> {
  let out = '';
  const io: CliIO = { cwd, write: (text) => void (out += text), error: (text) => void (out += text), ask: null };
  const code = await main(argv, io);
  return { bytes: Buffer.byteLength(out), out, code };
}

/** Source files the oracle judges: committed TypeScript/JavaScript files, outside node_modules and declaration files. */
export function judgedFiles(root: string): string[] {
  return git(root, 'ls-files')
    .stdout.split('\n')
    .filter((path) => ORACLE_EXTENSIONS.test(path) && !path.endsWith('.d.ts') && !path.includes('node_modules/') && !path.startsWith('templates/') && !path.startsWith('catalog/'))
    .sort();
}

/** Every `step`-th item, so samples are spread over the project and the same on each run. */
const spread = <T>(items: readonly T[], count: number) => (items.length <= count ? [...items] : Array.from({ length: count }, (_, index) => items[Math.floor((index * items.length) / count)]!));

const stemOf = (path: string) => path.split('/').pop()!.replace(/\.(test|spec)?\.?[^.]*$/, '').replace(/\.[^.]+$/, '');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What an agent without the engine does: a recursive grep. Returns the matching files and the grep -rn output size. */
function grep(root: string, files: readonly string[], pattern: RegExp, exclude: string): { files: Set<string>; bytes: number } {
  const found = new Set<string>();
  let bytes = 0;
  for (const file of files) {
    if (file === exclude) continue;
    const lines = readFileSync(join(root, file), 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (!pattern.test(line)) return;
      found.add(file);
      bytes += Buffer.byteLength(`${file}:${index + 1}:${line}\n`);
    });
  }
  return { files: found, bytes };
}

const importGrep = (stem: string) => new RegExp(`(from\\s+|import\\s*\\(\\s*|require\\s*\\(\\s*)['"][^'"]*\\b${escape(stem)}(\\.[jt]sx?)?['"]`);

export interface ProjectContext {
  name: string;
  root: string;
  files: string[];
  oracle: OracleGraph;
  oracleMs: number;
}

export function prepare(name: string, root: string): ProjectContext {
  const started = performance.now();
  const files = judgedFiles(root);
  const oracle = oracleGraph(root, files);
  return { name, root, files, oracle, oracleMs: Math.round(performance.now() - started) };
}

// S1: dependencies of a module.
export function dependencies(project: ProjectContext, samples = 40) {
  const { graph } = builtinGraph(project.root);
  const targets = spread(project.files.filter((file) => (project.oracle.imports.get(file)?.size ?? 0) > 0), samples);
  let graphScore = score([], []);
  let baseScore = score([], []);
  let graphBytes = 0;
  let baseBytes = 0;
  for (const file of targets) {
    const truth = project.oracle.imports.get(file)!;
    const found = graph.files.get(file)?.imports ?? [];
    graphScore = score(found, truth, graphScore);
    graphBytes += Buffer.byteLength(found.join('\n'));
    // Baseline: read the file and follow its relative import specifiers by hand.
    const text = readFileSync(join(project.root, file), 'utf8');
    baseBytes += Buffer.byteLength(text);
    const relativeSpecs = [...text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)].map((match) => match[1]!);
    const dir = file.split('/').slice(0, -1).join('/');
    const resolved = relativeSpecs.flatMap((spec) => {
      const base = join(dir, spec).replace(/\\/g, '/').replace(/\.(js|mjs|cjs)$/, '');
      return [`${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}/index.ts`, `${base}`].filter((candidate) => project.files.includes(candidate)).slice(0, 1);
    });
    baseScore = score(resolved, truth, baseScore);
  }
  return { targets: targets.length, baseline: { ...baseScore, bytes: baseBytes, tokens: tokens(baseBytes) }, graph: { ...graphScore, bytes: graphBytes, tokens: tokens(graphBytes) } };
}

// S2: callers of an exported function (API callers).
export function callers(project: ProjectContext, samples = 30) {
  const functions = spread(
    project.files.filter((file) => !isTest(file)).flatMap((file) => exportedFunctions(project.root, file)),
    samples,
  );
  const references = referenceFinder(project.root, project.files, project.oracle.options);
  let graphScore = score([], []);
  let baseScore = score([], []);
  let graphBytes = 0;
  let baseBytes = 0;
  const latency: number[] = [];
  for (const fn of functions) {
    const truth = references(fn);
    const started = performance.now();
    const impact = contextImpact(project.root, [fn.file]);
    latency.push(performance.now() - started);
    const users = impact.symbols.find((symbol) => symbol.name === fn.name)?.users ?? [];
    graphScore = score(users.map((user) => user.path), truth, graphScore);
    graphBytes += Buffer.byteLength(users.map((user) => `${user.path}:${user.lines.join(',')}`).join('\n'));
    const base = grep(project.root, project.files, new RegExp(`\\b${escape(fn.name)}\\b`), fn.file);
    baseScore = score(base.files, truth, baseScore);
    baseBytes += base.bytes;
  }
  return { functions: functions.length, baseline: { ...baseScore, bytes: baseBytes, tokens: tokens(baseBytes) }, graph: { ...graphScore, bytes: graphBytes, tokens: tokens(graphBytes), medianMs: Math.round(median(latency)) } };
}

// S3 and S4: impact of a shared module, and the tests to run.
export async function impactAndTests(project: ProjectContext, samples = 30) {
  const shared = project.files.filter((file) => !isTest(file) && (project.oracle.importedBy.get(file)?.size ?? 0) >= 2);
  const targets = spread(shared, samples);
  const scores = { baseline: score([], []), graph: score([], []) };
  const tests = { baseline: score([], []), graphImports: score([], []), graphAll: score([], []) };
  let baseBytes = 0;
  let graphBytes = 0;
  const latency: number[] = [];
  for (const file of targets) {
    const truth = oracleDependents(project.oracle, file);
    const truthTests = [...truth].filter(isRunnableTest);
    const base = grep(project.root, project.files, importGrep(stemOf(file)), file);
    scores.baseline = score(base.files, truth, scores.baseline);
    baseBytes += base.bytes;
    tests.baseline = score(project.files.filter((path) => isRunnableTest(path) && stemOf(path) === stemOf(file)), truthTests, tests.baseline);
    const started = performance.now();
    const impact = contextImpact(project.root, [file]);
    latency.push(performance.now() - started);
    scores.graph = score(impact.dependents.map((item) => item.path), truth, scores.graph);
    tests.graphImports = score(impact.tests.filter((test) => test.via === 'imports').map((test) => test.path), truthTests, tests.graphImports);
    tests.graphAll = score(impact.tests.map((test) => test.path), truthTests, tests.graphAll);
    graphBytes += (await cliBytes(project.root, ['context', 'impact', file])).bytes;
  }
  return {
    targets: targets.length,
    impact: { baseline: { ...scores.baseline, bytes: baseBytes, tokens: tokens(baseBytes), note: 'one grep for the module name in import statements: direct importers only' }, graph: { ...scores.graph, bytes: graphBytes, tokens: tokens(graphBytes), medianMs: Math.round(median(latency)) } },
    tests: { baseline: { ...tests.baseline, note: 'test files named after the module' }, graphImports: tests.graphImports, graphAll: { ...tests.graphAll, note: 'imports plus tests named after the module' } },
  };
}

// S5: decision retrieval. Labels are written by hand: a decision is relevant when a reviewer would want it for that change.
const DECISIONS: Array<{ content: MemoryContent; key: string }> = [
  { key: 'cents', content: { kind: 'decision', title: 'Money in cents', statement: 'Amounts are integers in cents; convert at the edges', scope: ['src/money.ts', 'src/cart.ts'], evidence: [], alternatives: ['floating point', 'decimal library'], tradeoffs: ['every edge converts'] } },
  { key: 'rest', content: { kind: 'decision', title: 'API style', statement: 'HTTP handlers return plain objects; no GraphQL', scope: ['src/api/**'], evidence: [] } },
  { key: 'no-default', content: { kind: 'convention', title: 'Named exports', statement: 'No default exports', scope: ['src/**'], evidence: [] } },
  { key: 'receipt', content: { kind: 'decision', title: 'Receipt format', statement: 'A receipt shows the total formatted by money.format', scope: ['src/checkout.ts'], evidence: [] } },
  { key: 'tests', content: { kind: 'convention', title: 'Plain test scripts', statement: 'Tests throw on failure; no framework', scope: ['tests/**'], evidence: [] } },
  { key: 'lazy', content: { kind: 'decision', title: 'Lazy loading', statement: 'Load the cart lazily in background jobs', scope: ['src/lazy.ts'], evidence: [] } },
];
const RETRIEVAL_QUERIES: Array<{ task: string; files: string[]; relevant: string[] }> = [
  { task: 'round prices in toCents', files: ['src/money.ts'], relevant: ['cents', 'no-default'] },
  { task: 'add a discount to the cart total', files: ['src/cart.ts'], relevant: ['cents', 'no-default'] },
  { task: 'show the currency on the receipt', files: ['src/checkout.ts'], relevant: ['receipt', 'no-default', 'cents'] },
  { task: 'add an order cancel API handler', files: ['src/api/orders.ts'], relevant: ['rest', 'no-default'] },
  { task: 'test the cart with two items', files: ['tests/cart.test.ts'], relevant: ['tests'] },
];

export function seedDecisions(root: string): Map<string, string> {
  const ids = new Map<string, string>();
  for (const decision of DECISIONS) {
    const { id } = proposeMemory(root, decision.content);
    decideMemory(root, id, { status: 'approved', by: 'benchmark fixture' });
    ids.set(decision.key, id);
  }
  return ids;
}

export function decisionRetrieval(root: string, ids: Map<string, string>) {
  const keyOf = new Map([...ids].map(([key, id]) => [id, key]));
  const all = DECISIONS.map((decision) => `${ids.get(decision.key)}: ${decision.content.title}. ${decision.content.statement}`).join('\n');
  const arms = { baseline: score([], []), graph: score([], []), full: score([], []) };
  const bytes = { baseline: 0, graph: 0, full: 0 };
  for (const query of RETRIEVAL_QUERIES) {
    arms.baseline = score(DECISIONS.map((decision) => decision.key), query.relevant, arms.baseline);
    bytes.baseline += Buffer.byteLength(all);
    const scoped = memoryForFiles(root, query.files).advice;
    arms.graph = score(scoped.map((item) => keyOf.get(item.id)!), query.relevant, arms.graph);
    bytes.graph += Buffer.byteLength(scoped.map((item) => item.text).join('\n'));
    const pack = buildContextPack(root, { task: query.task, files: query.files, budgetBytes: 8192 });
    const picked = pack.items.filter((item) => item.category === 'decision' || item.category === 'memory').map((item) => keyOf.get(item.id.split('@')[0]!)!);
    arms.full = score(picked, query.relevant, arms.full);
    bytes.full += pack.items.filter((item) => item.category === 'decision' || item.category === 'memory').reduce((sum, item) => sum + item.bytes, 0);
  }
  return {
    queries: RETRIEVAL_QUERIES.length,
    baseline: { ...arms.baseline, bytes: bytes.baseline, note: 'every decision of the project' },
    graph: { ...arms.graph, bytes: bytes.graph, note: 'approved memory whose scope matches the files' },
    full: { ...arms.full, bytes: bytes.full, note: 'scope match plus task words, in a pack' },
  };
}

// S6: resume after a session.
export async function resume(root: string) {
  const facts: string[] = [];
  const failing = 'node -e "process.exit(7)"';
  await runAndStore(root, 'echo build ok', { timeoutMs: 30_000 });
  await runAndStore(root, failing, { timeoutMs: 30_000 });
  await cliBytes(root, ['context', 'note', 'tried rounding with Math.floor first: wrong for negatives']);
  await cliBytes(root, ['context', 'note', '--blocker', 'waiting for finance to confirm rounding rule']);
  writeFileSync(join(root, 'src/money.ts'), `${readFileSync(join(root, 'src/money.ts'), 'utf8')}// rounding under review\n`);
  facts.push(failing, 'exit 7', 'Math.floor', 'waiting for finance', 'src/money.ts', 'echo build ok');
  const withSession = renderHandoff(buildHandoff(root, { message: 'rounding work' }));
  const { session: _session, ...withoutJournal } = buildHandoff(root, { message: 'rounding work' });
  const handoffOnly = renderHandoff({ ...withoutJournal, next: withoutJournal.next.filter((step) => !step.startsWith('blocked:') && !step.startsWith('last failing')) });
  const gitStatus = git(root, 'status', '--short').stdout;
  const recovered = (text: string) => facts.filter((fact) => text.includes(fact)).length;
  writeHandoff(root, { message: 'rounding work' });
  return {
    facts: facts.length,
    baseline: { recovered: recovered(gitStatus), bytes: Buffer.byteLength(gitStatus), note: 'git status only' },
    graph: { recovered: recovered(handoffOnly), bytes: Buffer.byteLength(handoffOnly), note: 'handoff without the session journal (the format before this change)' },
    full: { recovered: recovered(withSession), bytes: Buffer.byteLength(withSession), note: 'handoff with the session section' },
    journalEvents: readJournal(root).events.length,
  };
}

// S7: large output.
export async function largeOutput(root: string, commands: Array<{ label: string; command: string; needle: string; intent: string }>) {
  const results = [];
  for (const item of commands) {
    if (!item.needle) throw new Error(`${item.label}: the needle is empty`);
    const { summary } = await runAndStore(root, item.command, { intent: item.intent, timeoutMs: 120_000 });
    const hits = searchOutputs(root, item.needle).hits;
    results.push({
      label: item.label,
      rawBytes: summary.bytes,
      rawTokens: tokens(summary.bytes),
      summaryBytes: Buffer.byteLength(summary.text),
      summaryTokens: tokens(Buffer.byteLength(summary.text)),
      reduction: round(1 - Buffer.byteLength(summary.text) / Math.max(1, summary.bytes)),
      needleInSummary: summary.text.includes(item.needle),
      needleFoundBySearch: hits.some((hit) => hit.doc === summary.id && hit.excerpt.includes(item.needle)),
      needleRank: hits.findIndex((hit) => hit.doc === summary.id && hit.excerpt.includes(item.needle)) + 1 || null,
    });
  }
  return results;
}

// S8: stale context.
export function staleness(root: string) {
  const cases: Array<{ id: string; stale: boolean; detected: boolean }> = [];
  // Start from a clean tree: earlier scenarios edited files.
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'before staleness');
  const head = git(root, 'rev-parse', 'HEAD').stdout.trim();
  const graph = (commit: string) => {
    mkdirSync(join(root, 'graphify-out'), { recursive: true });
    writeFileSync(
      join(root, GRAPHIFY_GRAPH),
      JSON.stringify({ graph: { schema_version: 1 }, built_at_commit: commit, nodes: [{ id: 'a', label: 'cart.ts', _origin: 'ast', source_file: 'src/cart.ts', source_location: 'L1' }, { id: 'b', label: 'unrelated.ts', _origin: 'ast', source_file: 'src/unrelated.ts', source_location: 'L1' }], links: [] }),
    );
  };
  graph(head);
  cases.push({ id: 'external graph, nothing changed', stale: false, detected: readGraphify(root)!.snapshot.freshness === 'stale' });
  writeFileSync(join(root, 'src/cart.ts'), `${readFileSync(join(root, 'src/cart.ts'), 'utf8')}// changed\n`);
  cases.push({ id: 'external graph, a covered file changed', stale: true, detected: readGraphify(root)!.snapshot.freshness === 'stale' });
  writeFileSync(join(root, 'src/new-file.ts'), 'export const fresh = 1;\n');
  const read = readGraphify(root)!.snapshot;
  cases.push({ id: 'external graph, a new file the graph does not hold', stale: true, detected: read.freshness === 'stale' && read.staleFiles.includes('src/new-file.ts') });
  graph('not-a-commit');
  cases.push({ id: 'external graph, unknown commit', stale: true, detected: readGraphify(root)!.snapshot.freshness !== 'fresh' });
  writeHandoff(root, { message: 'rounding work in progress' });
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'move on');
  const pack = buildContextPack(root, { task: 'continue the rounding work', includeStale: true });
  cases.push({ id: 'handoff written before the last commit', stale: true, detected: pack.items.some((item) => item.id.startsWith('handoff:') && item.freshness === 'stale') });
  writeHandoff(root, { message: 'current' });
  const fresh = buildContextPack(root, { task: 'continue', includeStale: true });
  cases.push({ id: 'handoff written at HEAD', stale: false, detected: fresh.items.some((item) => item.id.startsWith('handoff:') && item.freshness === 'stale') });
  const { snapshot } = builtinGraph(root);
  cases.push({ id: 'built-in graph after an edit (recomputed on use)', stale: false, detected: snapshot.freshness !== 'fresh' });
  const truePositive = cases.filter((item) => item.stale && item.detected).length;
  const falsePositive = cases.filter((item) => !item.stale && item.detected).length;
  const falseNegative = cases.filter((item) => item.stale && !item.detected).length;
  return { cases, truePositive, falsePositive, falseNegative };
}

// S9: contradictions between approved decisions.
export function contradictionDetection(root: string) {
  const seed = (title: string, statement: string) => {
    const { id } = proposeMemory(root, { kind: 'decision', title, statement, scope: ['src/**'], evidence: [] });
    decideMemory(root, id, { status: 'approved', by: 'benchmark fixture' });
    return id;
  };
  const pairs = [
    { a: seed('Session store', 'Sessions live in Redis'), b: seed('Session store', 'Sessions live in the database'), contradicts: true, note: 'same subject, different statement' },
    { a: seed('Date format', 'Dates are dd/MM/yyyy in the API'), b: seed('API dates', 'The API sends ISO 8601 dates'), contradicts: true, note: 'same subject under different titles: structural detection cannot see it' },
    { a: seed('Logging', 'Use structured JSON logs'), b: seed('Error codes', 'Errors carry a stable code'), contradicts: false, note: 'unrelated' },
  ];
  const old = seed('Queue', 'Use BullMQ');
  const { id: replacement } = proposeMemory(root, { kind: 'decision', title: 'Queue', statement: 'Use RabbitMQ', scope: ['src/**'], evidence: [], supersedes: [old] });
  decideMemory(root, replacement, { status: 'approved', by: 'benchmark fixture' });
  const pack = buildContextPack(root, { task: 'sessions dates logging errors queue', files: ['src/cart.ts'], budgetBytes: 65536 });
  const flagged = (id: string) => pack.items.some((item) => item.id.startsWith(`${id}@`) && (item.contradicts?.length ?? 0) > 0);
  const results = pairs.map((pair) => ({ note: pair.note, contradicts: pair.contradicts, detected: flagged(pair.a) && flagged(pair.b) }));
  results.push({ note: 'a decision replaced by an approved one (supersedes): not a contradiction, the old one is left out', contradicts: false, detected: flagged(old) || flagged(replacement) || pack.items.some((item) => item.id.startsWith(`${old}@`)) });
  return { results, truePositive: results.filter((item) => item.contradicts && item.detected).length, falsePositive: results.filter((item) => !item.contradicts && item.detected).length, falseNegative: results.filter((item) => item.contradicts && !item.detected).length };
}

// S10: incremental indexing against a full rebuild.
export function incremental(root: string, runs = 5) {
  const full: number[] = [];
  const unchanged: number[] = [];
  const changed: number[] = [];
  let consistent = true;
  const files = judgedFiles(root).filter((file) => !isTest(file));
  const touched = spread(files, 10);
  for (let run = 0; run < runs; run += 1) {
    let started = performance.now();
    const fullIndex = refreshRepoIndex(root, null).index;
    writeSymbolIndex(root, fullIndex);
    full.push(performance.now() - started);
    writeRepoIndex(root);
    started = performance.now();
    writeSymbolIndex(root, refreshRepoIndex(root).index);
    unchanged.push(performance.now() - started);
    for (const file of touched) writeFileSync(join(root, file), `${readFileSync(join(root, file), 'utf8')}\nexport const benchTouched${run} = ${run};\n`);
    started = performance.now();
    const incrementalIndex = refreshRepoIndex(root).index;
    const incrementalSymbols = writeSymbolIndex(root, incrementalIndex);
    changed.push(performance.now() - started);
    writeRepoIndex(root);
    const rebuilt = refreshRepoIndex(root, null).index;
    const sameImports = JSON.stringify(Object.entries(rebuilt.files).map(([path, file]) => [path, file.sha256, file.imports])) === JSON.stringify(Object.entries(incrementalIndex.files).map(([path, file]) => [path, file.sha256, file.imports]));
    const rebuiltSymbols = writeSymbolIndex(root, rebuilt);
    const sameSymbols = JSON.stringify(rebuiltSymbols.symbols.map((symbol) => symbol.id).sort()) === JSON.stringify(incrementalSymbols.symbols.map((symbol) => symbol.id).sort());
    // Only touched files the index holds, in a language symbols are read for, need reading again.
    const expectedReads = touched.filter((file) => incrementalIndex.files[file] && !incrementalIndex.files[file].skipped && symbolLanguage(file)).length;
    consistent &&= sameImports && sameSymbols && incrementalSymbols.read === expectedReads;
  }
  return { runs, files: Object.keys(refreshRepoIndex(root).index.files).length, touchedPerRun: touched.length, fullMedianMs: Math.round(median(full)), unchangedMedianMs: Math.round(median(unchanged)), changedMedianMs: Math.round(median(changed)), consistent };
}

/**
 * Memory of the engine alone, in a fresh Node process running the built package (dist): resident
 * and heap size after building the graph and analysing the impact of one file.
 */
export function engineMemory(repo: string, root: string, file: string): { rssMb: number; heapMb: number; ms: number } {
  const script = `
    const started = Date.now();
    const { contextImpact } = require(${JSON.stringify(join(repo, 'dist/app/context/intel.js'))});
    contextImpact(${JSON.stringify(root)}, [${JSON.stringify(file)}]);
    const memory = process.memoryUsage();
    console.log(JSON.stringify({ rssMb: Math.round(memory.rss / 1048576), heapMb: Math.round(memory.heapUsed / 1048576), ms: Date.now() - started }));`;
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`engine memory probe failed: ${result.stderr}`);
  return JSON.parse(result.stdout) as { rssMb: number; heapMb: number; ms: number };
}
