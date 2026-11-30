import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { redactText } from '../shared/redact';
import { applyTestFiles, inBaseCheckout, isTestFile, resolveBase, workingChanges, type BaseCommit, type WorkingChanges } from './base-tree';
import { COVERAGE_METRICS } from './checks';
import { parseCoverageReport, type CoverageReport } from './coverage';
import type { EvidenceSink, GateEvidenceItem, GateOutcome } from './engine';
import type { runCommand } from './execute';
import type { GateDefinition } from './gates';
import { matchFiles, prepareReportDir } from './report-files';
import { coverageArtifact, gateEntry, type GateConfig, type ResolvedCommand } from './resolve';
import { compareTestRuns, idMatcher, mergeTestResults, parseTestResults, provingTests, TEST_REPORT_FORMATS, type TestResults } from './test-results';

/** Stores what the base commit measured, so repeated gate runs do not rerun the base. */
export interface BaselineCache {
  read(key: string): string | null;
  write(key: string, content: string): void;
}

export interface BaseGateContext {
  root: string;
  config: GateConfig;
  evidence: EvidenceSink;
  exec: typeof runCommand;
  signal?: AbortSignal;
  cache?: BaselineCache;
}

/** One command run in a checkout and the report it wrote. */
interface Measured<T> {
  exitCode: number | null;
  value: T | null;
  reason: string | null;
  /** The stored log of this run; null when it came from the cache. */
  log: GateEvidenceItem | null;
}

type Reader<T> = (texts: string[], checkout: string) => T | null;

const LISTED = 10;
const KEPT_IN_EVIDENCE = 50;

const short = (sha: string) => sha.slice(0, 12);
const list = (ids: string[]) => `${ids.slice(0, LISTED).join('; ')}${ids.length > LISTED ? `; … ${ids.length - LISTED} more` : ''}`;

function readTests(texts: string[], checkout: string): TestResults | null {
  const checkouts = [checkout, realpathSync(checkout)];
  const parts = texts.map((text) => parseTestResults(text, checkouts));
  return parts.every((part): part is TestResults => part !== null) ? mergeTestResults(parts) : null;
}

const readCoverage: Reader<CoverageReport> = (texts) => parseCoverageReport(texts[0]!);

const outcome = (status: GateOutcome['status'], reason: string, command: string | null, evidence: GateEvidenceItem[], checksum: string | null = null): GateOutcome => ({
  status,
  reason,
  command,
  exitCode: null,
  evidence,
  checksum,
});

/**
 * Gates that compare the working tree with the base commit it starts from (V2.3): no test that
 * passed there may stop passing, a fix must come with a test that fails without it, and coverage
 * must not drop. The base runs in a temporary checkout outside the project.
 */
export class BaseGates {
  private readonly current = new Map<string, Promise<Measured<TestResults>>>();

  constructor(private readonly ctx: BaseGateContext) {}

  async run(definition: GateDefinition, resolved: ResolvedCommand): Promise<GateOutcome> {
    const command = resolved.command!;
    const evidence: GateEvidenceItem[] = [];
    const entry = gateEntry(definition, this.ctx.config);
    const artifact = definition.check === 'coverage-drop' ? (entry?.artifact ?? coverageArtifact(resolved)) : resolved.artifact;
    if (!artifact) return outcome('NOT_VERIFIED', `set gates["${definition.id}"].artifact: the per-test report the command writes (${TEST_REPORT_FORMATS})`, command, evidence);
    const base = await resolveBase(this.ctx.exec, this.ctx.root, entry?.base);
    if ('error' in base) return outcome('NOT_VERIFIED', base.error, command, evidence);
    const changes = await workingChanges(this.ctx.exec, this.ctx.root, base.sha);
    if (!changes) return outcome('NOT_VERIFIED', `could not list the changes since ${base.ref} with git`, command, evidence);
    evidence.push({ type: 'command', command: `git diff --name-status ${short(base.sha)}`, exitCode: 0, summary: { base: base.sha, ref: base.ref, changed: changes.changed.length, deleted: changes.deleted.length } });
    const since = `no changes since ${base.ref} (${short(base.sha)})`;
    if (changes.changed.length + changes.deleted.length === 0) {
      if (definition.check === 'regression-proof') return outcome('FAIL', `${since}: there is no fix to prove`, command, evidence);
      return outcome('PASS', `${since}: nothing can regress`, command, evidence);
    }
    const spec = { definition, command, artifact, timeoutMs: resolved.timeoutMs, evidence };
    if (definition.check === 'no-regression') return this.noRegression(spec, base);
    if (definition.check === 'regression-proof') return this.regressionProof(spec, base, changes);
    return this.coverageDrop(spec, base);
  }

  private async noRegression(spec: RunSpec, base: BaseCommit): Promise<GateOutcome> {
    const current = await this.currentTests(spec);
    const before = await this.baseline(spec, base, 'tests', readTests);
    const blocked = this.unmeasured(spec, base, current, before);
    if (blocked) return blocked;
    const allow = gateEntry(spec.definition, this.ctx.config)?.allow ?? [];
    const diff = compareTestRuns(before.value!, current.value!, idMatcher(allow));
    // Tests that did not pass on the base checkout are not compared; say so, the checkout may differ from the project.
    const unprotected = Object.entries(before.value!.tests).filter(([id, counts]) => counts.pass === 0 && counts.fail > 0 && (current.value!.tests[id]?.pass ?? 0) > 0).map(([id]) => id);
    spec.evidence.push({
      type: 'review-note',
      summary: {
        base: base.sha,
        format: current.value!.format,
        basePassed: diff.basePassed,
        currentPassed: diff.currentPassed,
        added: diff.added.length,
        broken: diff.broken.slice(0, KEPT_IN_EVIDENCE),
        skipped: diff.skipped.slice(0, KEPT_IN_EVIDENCE),
        removed: diff.removed.slice(0, KEPT_IN_EVIDENCE),
        failedOnBaseOnly: unprotected.slice(0, KEPT_IN_EVIDENCE),
        allowed: allow,
      },
    });
    const problems = [
      diff.broken.length ? `${diff.broken.length} now fail: ${list(diff.broken)}` : '',
      diff.skipped.length ? `${diff.skipped.length} now skipped: ${list(diff.skipped)}` : '',
      diff.removed.length ? `${diff.removed.length} no longer run: ${list(diff.removed)}` : '',
    ].filter(Boolean);
    if (problems.length) {
      const fix = diff.removed.length ? `; if a test was renamed or removed on purpose, list its id in gates["${spec.definition.id}"].allow` : '';
      return this.result(spec, current, 'FAIL', `tests that passed on ${base.ref} (${short(base.sha)}) no longer pass: ${problems.join('; ')}${fix}`);
    }
    const note = unprotected.length ? `; ${unprotected.length} test(s) failed on the base checkout and were not compared (if they need build output or services, include that in the command): ${list(unprotected)}` : '';
    return this.result(spec, current, 'PASS', `${diff.basePassed} passing test run(s) on ${base.ref} (${short(base.sha)}) still pass; ${diff.added.length} new test(s)${note}`);
  }

  private async regressionProof(spec: RunSpec, base: BaseCommit, changes: WorkingChanges): Promise<GateOutcome> {
    const testFiles = [...changes.changed, ...changes.deleted].filter(isTestFile);
    const current = await this.currentTests(spec);
    const original = await this.baseline(spec, base, 'tests', readTests);
    const before = testFiles.length
      ? await this.inBase(base, (dir) => {
          applyTestFiles(this.ctx.root, dir, changes);
          return this.measure(spec, 'base-with-new-tests', dir, readTests);
        })
      : original;
    const blocked = this.unmeasured(spec, base, current, before, testFiles.length ? ' with the changed test files' : '') ?? this.unmeasured(spec, base, current, original);
    if (blocked) return blocked;
    // A test that already fails on the unmodified base (often a difference of the base checkout) proves nothing.
    const failsOnBase = (id: string) => (original.value!.tests[id]?.fail ?? 0) > 0;
    const candidates = provingTests(before.value!, current.value!);
    const proving = candidates.filter((id) => !failsOnBase(id));
    const ignored = candidates.filter(failsOnBase);
    const stillFailing = Object.keys(current.value!.tests).filter((id) => current.value!.tests[id]!.fail > 0 && (before.value!.tests[id]?.fail ?? 0) > 0);
    const notRunBefore = Object.keys(current.value!.tests).filter((id) => !before.value!.tests[id]);
    spec.evidence.push({ type: 'review-note', summary: { base: base.sha, testFiles: testFiles.slice(0, KEPT_IN_EVIDENCE), proving: proving.slice(0, KEPT_IN_EVIDENCE), failingOnBaseAnyway: ignored.slice(0, KEPT_IN_EVIDENCE), stillFailing: stillFailing.slice(0, KEPT_IN_EVIDENCE), notRunBefore: notRunBefore.slice(0, KEPT_IN_EVIDENCE) } });
    const ignoredNote = ignored.length ? `; ${ignored.length} test(s) that also fail on the unmodified base were not counted: ${list(ignored)}` : '';
    if (proving.length) return this.result(spec, current, 'PASS', `${proving.length} test(s) fail on ${base.ref} (${short(base.sha)}) and pass with the fix: ${list(proving)}${ignoredNote}`);
    if (notRunBefore.length && before.exitCode !== 0) {
      return this.result(spec, current, 'NOT_VERIFIED', `${notRunBefore.length} test(s) did not run on the code before the fix (exit code ${before.exitCode}), so they prove nothing yet: ${list(notRunBefore)}; write the test against code that exists before the fix`);
    }
    const failing = stillFailing.length ? `; ${stillFailing.length} test(s) fail before and after the fix: ${list(stillFailing)}` : '';
    const what = testFiles.length ? `the changed tests (${list(testFiles)}) also pass on the code before the fix, so they do not reproduce the bug` : `no test file changed since ${base.ref} and no existing test fails before the fix`;
    return this.result(spec, current, 'FAIL', `${what}${failing}${ignoredNote}; add a test that fails without the fix and passes with it`);
  }

  private async coverageDrop(spec: RunSpec, base: BaseCommit): Promise<GateOutcome> {
    const current = await this.measure(spec, 'current', this.ctx.root, readCoverage);
    if (current.exitCode !== null && current.exitCode !== 0) {
      if (current.log) spec.evidence.push(current.log);
      return this.result(spec, current, 'FAIL', `coverage command failed with exit code ${current.exitCode}`);
    }
    const before = await this.baseline(spec, base, 'coverage', readCoverage);
    const blocked = this.unmeasured(spec, base, current, before);
    if (blocked) return blocked;
    const allowed = spec.definition.threshold ?? 0;
    const compared = COVERAGE_METRICS.flatMap((metric) => {
      const was = before.value!.totals[metric];
      const now = current.value!.totals[metric];
      return was === null || now === null ? [] : [{ metric, was, now, change: Math.round((now - was) * 100) / 100 }];
    });
    spec.evidence.push({ type: 'review-note', summary: { base: base.sha, allowedDrop: allowed, metrics: compared } });
    if (!compared.length) return this.result(spec, current, 'NOT_VERIFIED', `the base and current reports share no measured metric`);
    const text = (items: typeof compared) => items.map((item) => `${item.metric} ${item.was}% → ${item.now}% (${item.change >= 0 ? '+' : ''}${item.change})`).join(', ');
    const dropped = compared.filter((item) => -item.change > allowed);
    if (dropped.length) return this.result(spec, current, 'FAIL', `coverage dropped more than ${allowed} points below ${base.ref} (${short(base.sha)}): ${text(dropped)}; add tests for the changed code`);
    return this.result(spec, current, 'PASS', `coverage against ${base.ref} (${short(base.sha)}): ${text(compared)}`);
  }

  /** NOT_VERIFIED when either side produced no readable report. */
  private unmeasured<T>(spec: RunSpec, base: BaseCommit, current: Measured<T>, before: Measured<T>, extra = ''): GateOutcome | null {
    for (const run of [current, before]) if (run.log && !spec.evidence.includes(run.log)) spec.evidence.push(run.log);
    if (!current.value) return this.result(spec, current, 'NOT_VERIFIED', `could not measure the working tree: ${current.reason}`);
    if (!before.value) return this.result(spec, current, 'NOT_VERIFIED', `could not measure ${base.ref} (${short(base.sha)})${extra}: ${before.reason}`);
    return null;
  }

  private result<T>(spec: RunSpec, current: Measured<T>, status: GateOutcome['status'], reason: string): GateOutcome {
    return { status, reason, command: spec.command, exitCode: current.exitCode, evidence: spec.evidence, checksum: spec.evidence.find((item) => item.type === 'artifact')?.checksum ?? null };
  }

  /** The working tree's test run, shared by the gates of one invocation. */
  private currentTests(spec: RunSpec): Promise<Measured<TestResults>> {
    const key = `${spec.command}\n${spec.artifact}`;
    let run = this.current.get(key);
    if (!run) {
      run = this.measure(spec, 'current', this.ctx.root, readTests);
      this.current.set(key, run);
    }
    return run;
  }

  /** The base commit's own run: read from the cache when this command already measured it. */
  private async baseline<T>(spec: RunSpec, base: BaseCommit, kind: string, read: Reader<T>): Promise<Measured<T>> {
    const key = createHash('sha256').update(`${kind}\n${base.sha}\n${spec.command}\n${spec.artifact}`).digest('hex').slice(0, 32);
    const cached = this.ctx.cache?.read(key);
    if (cached) {
      spec.evidence.push({ type: 'review-note', summary: { baseline: 'cached', base: base.sha, key } });
      return JSON.parse(cached) as Measured<T>;
    }
    const measured = await this.inBase(base, (dir) => this.measure(spec, 'base', dir, read));
    if (measured.value) this.ctx.cache?.write(key, JSON.stringify({ ...measured, log: null }));
    return measured;
  }

  private async inBase<T>(base: BaseCommit, work: (dir: string) => Promise<Measured<T>>): Promise<Measured<T>> {
    try {
      return await inBaseCheckout(this.ctx.exec, this.ctx.root, base.sha, work);
    } catch (error) {
      return { exitCode: null, value: null, reason: (error as Error).message, log: null };
    }
  }

  /** Runs the command in a checkout; only a report written during this run is read. */
  private async measure<T>(spec: RunSpec, label: string, dir: string, read: Reader<T>): Promise<Measured<T>> {
    prepareReportDir(dir);
    const started = Date.now();
    const run = await this.ctx.exec(spec.command, { cwd: dir, timeoutMs: spec.timeoutMs, ...(this.ctx.signal ? { signal: this.ctx.signal } : {}) });
    const redacted = redactText(run.output);
    const log = this.ctx.evidence.write(spec.definition.id, `${label}.log`, `$ ${redactText(spec.command).text}\n# checkout: ${label}\n# exit code: ${run.exitCode ?? 'none'}${run.interrupted ? ` (${run.interrupted})` : ''}\n${redacted.text}`);
    const item: GateEvidenceItem = { type: 'artifact', artifact: log.path, checksum: log.checksum, summary: { checkout: label, exitCode: run.exitCode, redactions: redacted.redactions } };
    const failed = (reason: string): Measured<T> => ({ exitCode: run.exitCode, value: null, reason, log: item });
    if (run.exitCode === null) return failed(run.interrupted === 'timeout' ? `timed out after ${spec.timeoutMs} ms` : (run.interrupted ?? run.error ?? 'did not finish'));
    const files = matchFiles(dir, spec.artifact).filter((file) => statSync(file).mtimeMs >= started - 2000);
    if (!files.length) return failed(`${spec.artifact} was not written by the run (exit code ${run.exitCode})`);
    const value = read(files.map((file) => readFileSync(file, 'utf8')), dir);
    if (!value) return failed(`${spec.artifact} is not a report this gate reads (${spec.definition.check === 'coverage-drop' ? 'coverage formats of gate.coverage-80' : TEST_REPORT_FORMATS})`);
    return { exitCode: run.exitCode, value, reason: null, log: item };
  }
}

interface RunSpec {
  definition: GateDefinition;
  command: string;
  artifact: string;
  timeoutMs: number;
  evidence: GateEvidenceItem[];
}
