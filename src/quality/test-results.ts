/**
 * Per-test outcomes read from a test runner's report, so two runs can be compared test by test
 * (regression gates). The format is recognised from the content. A test id is stable across
 * checkouts: absolute paths of the checkout are removed from it.
 */
export type TestOutcome = 'pass' | 'fail' | 'skip';
export type OutcomeCounts = Record<TestOutcome, number>;

export interface TestResults {
  format: string;
  /** Test id → how many times it passed, failed or was skipped (a name can repeat). */
  tests: Record<string, OutcomeCounts>;
}

export const TEST_REPORT_FORMATS = 'JUnit XML, TRX, Jest/Vitest JSON, RSpec JSON, go test -json, cargo test output, Dart/Flutter JSON';

type Collector = (id: string, outcome: TestOutcome) => void;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decode = (value: string): string =>
  value.replace(/&(?:(amp|lt|gt|quot|apos)|#(\d+)|#x([0-9a-f]+));/gi, (match, name: string | undefined, dec: string | undefined, hex: string | undefined) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    return ENTITIES[name!.toLowerCase()] ?? match;
  });

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return match ? decode(match[1] ?? match[2] ?? '') : null;
}

/** Element bodies and attribute lists may contain `>` inside quoted values. */
const ATTRIBUTES = `((?:[^>"']|"[^"]*"|'[^']*')*?)`;

function junit(text: string, add: Collector): string | null {
  if (!/<testsuites?\b|<testcase\b/.test(text)) return null;
  for (const match of text.matchAll(new RegExp(`<testcase\\b${ATTRIBUTES}(?:\\/>|>([\\s\\S]*?)<\\/testcase>)`, 'g'))) {
    const name = attribute(match[1]!, 'name');
    if (name === null) continue;
    const suite = attribute(match[1]!, 'classname');
    const body = match[2] ?? '';
    add(suite ? `${suite}::${name}` : name, /<(failure|error)\b/.test(body) ? 'fail' : /<skipped\b/.test(body) ? 'skip' : 'pass');
  }
  return 'JUnit XML';
}

const TRX_FAILED = new Set(['Failed', 'Error', 'Timeout', 'Aborted']);

function trx(text: string, add: Collector): string | null {
  if (!/<TestRun\b/.test(text)) return null;
  for (const match of text.matchAll(new RegExp(`<UnitTestResult\\b${ATTRIBUTES}\\/?>`, 'g'))) {
    const name = attribute(match[1]!, 'testName');
    const outcome = attribute(match[1]!, 'outcome') ?? '';
    if (name !== null) add(name, outcome === 'Passed' ? 'pass' : TRX_FAILED.has(outcome) ? 'fail' : 'skip');
  }
  return 'TRX';
}

const JEST_STATUS: Record<string, TestOutcome> = { passed: 'pass', failed: 'fail', pending: 'skip', skipped: 'skip', todo: 'skip', disabled: 'skip' };

interface JestReport {
  testResults?: Array<{ name?: string; assertionResults?: Array<{ fullName?: string; title?: string; status?: string }> }>;
}

interface RspecReport {
  examples?: Array<{ file_path?: string; full_description?: string; status?: string }>;
}

function json(text: string, add: Collector): string | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const jest = value as JestReport;
  if (Array.isArray(jest.testResults)) {
    for (const file of jest.testResults) {
      for (const test of file.assertionResults ?? []) {
        const outcome = JEST_STATUS[test.status ?? ''];
        if (outcome) add(`${file.name ?? ''}::${test.fullName ?? test.title ?? ''}`, outcome);
      }
    }
    return 'Jest/Vitest JSON';
  }
  const rspec = value as RspecReport;
  if (Array.isArray(rspec.examples)) {
    for (const example of rspec.examples) {
      const outcome = example.status === 'passed' ? 'pass' : example.status === 'failed' ? 'fail' : 'skip';
      add(`${example.file_path ?? ''}::${example.full_description ?? ''}`, outcome);
    }
    return 'RSpec JSON';
  }
  return null;
}

function jsonLines(text: string): Array<Record<string, unknown>> {
  return text.split('\n').flatMap((line) => {
    if (!line.trimStart().startsWith('{')) return [];
    try {
      return [JSON.parse(line) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
}

const GO_ACTIONS: Record<string, TestOutcome> = { pass: 'pass', fail: 'fail', skip: 'skip' };

function goTestJson(events: Array<Record<string, unknown>>, add: Collector): string | null {
  if (!events.some((event) => typeof event.Action === 'string' && typeof event.Package === 'string')) return null;
  for (const event of events) {
    const outcome = GO_ACTIONS[event.Action as string];
    if (outcome && typeof event.Test === 'string') add(`${event.Package as string}::${event.Test}`, outcome);
  }
  return 'go test -json';
}

/** `dart test --reporter json` and `flutter test --machine`: testStart names a test, testDone its result. */
function dartJson(events: Array<Record<string, unknown>>, add: Collector): string | null {
  if (!events.some((event) => event.type === 'testStart' || event.type === 'start')) return null;
  const suites = new Map<unknown, string>();
  const tests = new Map<unknown, string>();
  for (const event of events) {
    if (event.type === 'suite') {
      const suite = event.suite as { id?: unknown; path?: string };
      suites.set(suite.id, suite.path ?? '');
    } else if (event.type === 'testStart') {
      const test = event.test as { id?: unknown; name?: string; suiteID?: unknown };
      tests.set(test.id, `${suites.get(test.suiteID) ?? ''}::${test.name ?? ''}`);
    } else if (event.type === 'testDone' && !event.hidden) {
      const id = tests.get(event.testID);
      if (id !== undefined) add(id, event.skipped ? 'skip' : event.result === 'success' ? 'pass' : 'fail');
    }
  }
  return 'Dart/Flutter JSON';
}

const LIBTEST_RESULT = /^test (.+?) \.\.\. (ok|FAILED|ignored)(?:,|\s|$)/;

/** `cargo test` output: each test binary starts with `Running <target>` or `Doc-tests <crate>`. */
function libtest(text: string, add: Collector): string | null {
  if (!/^test .+ \.\.\. (ok|FAILED|ignored)/m.test(text) && !/^running \d+ tests?$/m.test(text)) return null;
  let target = '';
  for (const line of text.split('\n')) {
    const running = /^\s*(?:Running(?: unittests)?|Doc-tests) (\S+)/.exec(line);
    if (running) {
      target = running[1]!;
      continue;
    }
    const result = LIBTEST_RESULT.exec(line.trimEnd());
    if (result) add(`${target}::${result[1]}`, result[2] === 'ok' ? 'pass' : result[2] === 'FAILED' ? 'fail' : 'skip');
  }
  return 'cargo test output';
}

/**
 * Reads a test report; null when the text is in none of the known formats. `checkouts` are absolute
 * paths of the checkout that ran the tests: they are removed from test ids, so ids match across checkouts.
 */
export function parseTestResults(text: string, checkouts: string[] = []): TestResults | null {
  const tests: Record<string, OutcomeCounts> = {};
  const prefixes = [...new Set(checkouts.filter(Boolean).map((path) => `${path.replace(/\\/g, '/')}/`))].sort((a, b) => b.length - a.length);
  const add: Collector = (raw, outcome) => {
    let id = raw.replace(/\\/g, '/');
    for (const prefix of prefixes) id = id.split(prefix).join('');
    const counts = (tests[id] ??= { pass: 0, fail: 0, skip: 0 });
    counts[outcome] += 1;
  };
  const trimmed = text.trimStart();
  const format = trimmed.startsWith('<') ? (trx(text, add) ?? junit(text, add)) : ((trimmed.startsWith('{') ? json(text, add) : null) ?? lineFormat(text, add));
  return format ? { format, tests } : null;
}

/** Formats written one line at a time: JSON events (Go, Dart) or plain text (cargo test). */
function lineFormat(text: string, add: Collector): string | null {
  const events = jsonLines(text);
  return goTestJson(events, add) ?? dartJson(events, add) ?? libtest(text, add);
}

/** Adds the counts of several reports (Maven and Gradle write one file per test class). */
export function mergeTestResults(parts: TestResults[]): TestResults {
  const tests: Record<string, OutcomeCounts> = {};
  for (const part of parts) {
    for (const [id, counts] of Object.entries(part.tests)) {
      const total = (tests[id] ??= { pass: 0, fail: 0, skip: 0 });
      total.pass += counts.pass;
      total.fail += counts.fail;
      total.skip += counts.skip;
    }
  }
  return { format: [...new Set(parts.map((part) => part.format))].join(', '), tests };
}

export interface RegressionDiff {
  /** Passed on the base, fail now. */
  broken: string[];
  /** Passed on the base, now only skipped. */
  skipped: string[];
  /** Passed on the base, no longer run (deleted, renamed, or fewer runs of a repeated name). */
  removed: string[];
  added: string[];
  basePassed: number;
  currentPassed: number;
}

const passes = (results: TestResults) => Object.values(results.tests).reduce((total, counts) => total + counts.pass, 0);

/** Tests that passed on the base and no longer pass, minus the ids the project allows to go. */
export function compareTestRuns(base: TestResults, current: TestResults, allowed: (id: string) => boolean = () => false): RegressionDiff {
  const diff: RegressionDiff = { broken: [], skipped: [], removed: [], added: [], basePassed: passes(base), currentPassed: passes(current) };
  for (const [id, before] of Object.entries(base.tests)) {
    const after = current.tests[id];
    if (before.pass === 0 || (after && after.pass >= before.pass) || allowed(id)) continue;
    if (after?.fail) diff.broken.push(id);
    else if (after?.skip) diff.skipped.push(id);
    else diff.removed.push(id);
  }
  diff.added = Object.keys(current.tests).filter((id) => !base.tests[id]);
  return diff;
}

/** Tests that fail on the code before the fix (with the new tests) and pass after it. */
export function provingTests(before: TestResults, after: TestResults): string[] {
  return Object.entries(after.tests)
    .filter(([id, counts]) => counts.pass > 0 && counts.fail === 0 && (before.tests[id]?.fail ?? 0) > 0)
    .map(([id]) => id);
}

/** `*` matches any run of characters; anything else must match exactly. */
export function idMatcher(patterns: string[]): (id: string) => boolean {
  const compiled = patterns.map((pattern) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`));
  return (id) => compiled.some((pattern) => pattern.test(id));
}
