import type { GateStatus } from '../contracts';
import { specDigest } from './lock';
import type { SpecLock } from './model';

/** Per-test outcome counts as read from a test runner's report (same shape as the gate engine's). */
export type TestCounts = Record<string, { pass: number; fail: number; skip: number }>;

export type GapType = 'STALE_LOCK' | 'MISSING_TEST_BINDING' | 'NO_TEST_REPORT' | 'TEST_NOT_FOUND' | 'TEST_FAILED' | 'TEST_SKIPPED' | 'GATE_FAILED' | 'GATE_NOT_VERIFIED';

export interface TraceGap {
  type: GapType;
  /** Scenario, task or spec id. */
  at: string;
  detail: string;
}

export interface ScenarioTrace {
  id: string;
  test: string | null;
  /** Test ids of the report that the binding matched. */
  matched: string[];
  status: GateStatus;
}

export interface SpecTrace {
  spec: string;
  status: GateStatus;
  stale: boolean;
  requirements: Array<{ id: string; status: GateStatus; scenarios: ScenarioTrace[] }>;
  tasks: Array<{ id: string; status: GateStatus; gates: Array<{ gate: string; status: GateStatus }> }>;
  gaps: TraceGap[];
}

/** A binding is matched as a suffix of the test id; `*` matches any run of characters. */
export function testMatcher(binding: string): (id: string) => boolean {
  const pattern = new RegExp(`${binding.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  return (id) => pattern.test(id);
}

/** FAIL wins over NOT_VERIFIED, which wins over PASS; nothing to judge is NOT_VERIFIED. */
export function combine(statuses: GateStatus[]): GateStatus {
  if (statuses.includes('FAIL')) return 'FAIL';
  if (statuses.length === 0 || statuses.includes('NOT_VERIFIED')) return 'NOT_VERIFIED';
  return 'PASS';
}

function scenarioTrace(id: string, test: string | null, tests: TestCounts | null, gaps: TraceGap[]): ScenarioTrace {
  const result = (status: GateStatus, matched: string[] = []): ScenarioTrace => ({ id, test, matched, status });
  if (!test) {
    gaps.push({ type: 'MISSING_TEST_BINDING', at: id, detail: `${id} names no test` });
    return result('NOT_VERIFIED');
  }
  if (!tests) {
    gaps.push({ type: 'NO_TEST_REPORT', at: id, detail: 'no per-test report from this run' });
    return result('NOT_VERIFIED');
  }
  const matches = testMatcher(test);
  const matched = Object.keys(tests).filter(matches).sort();
  if (matched.length === 0) {
    gaps.push({ type: 'TEST_NOT_FOUND', at: id, detail: `no test in the report matches "${test}"` });
    return result('NOT_VERIFIED');
  }
  const failed = matched.filter((name) => tests[name]!.fail > 0);
  if (failed.length) {
    gaps.push({ type: 'TEST_FAILED', at: id, detail: `failed: ${failed.join('; ')}` });
    return result('FAIL', matched);
  }
  if (matched.every((name) => tests[name]!.pass === 0)) {
    gaps.push({ type: 'TEST_SKIPPED', at: id, detail: `only skipped: ${matched.join('; ')}` });
    return result('NOT_VERIFIED', matched);
  }
  return result('PASS', matched);
}

export interface RequirementsTrace {
  spec: string;
  stale: boolean;
  requirements: SpecTrace['requirements'];
  gaps: TraceGap[];
}

/**
 * A requirement is PASS only when each of its scenarios is proved by a named test that passed in
 * this run, and the spec text is still the one that was locked. Missing evidence is NOT_VERIFIED.
 */
export function traceRequirements(lock: SpecLock, specText: string | null, tests: TestCounts | null): RequirementsTrace {
  const gaps: TraceGap[] = [];
  const stale = specText === null || specDigest(specText) !== lock.specSha256;
  if (stale) gaps.push({ type: 'STALE_LOCK', at: lock.id, detail: specText === null ? 'spec.md is missing' : 'spec.md changed after it was locked; lock it again' });
  const requirements = lock.requirements.map((requirement) => {
    const scenarios = requirement.scenarios.map((scenario) => scenarioTrace(scenario.id, scenario.test, tests, gaps));
    return { id: requirement.id, status: combine(scenarios.map((scenario) => scenario.status)), scenarios };
  });
  return { spec: lock.id, stale, requirements, gaps };
}

/** Status of the requirements part alone: a stale lock can FAIL but never PASS. */
export function requirementsStatus(part: RequirementsTrace): GateStatus {
  const status = combine(part.requirements.map((item) => item.status));
  return part.stale && status === 'PASS' ? 'NOT_VERIFIED' : status;
}

/** A task is PASS only when every gate it names passed in the gate run (not run = NOT_VERIFIED). */
export function traceTasks(lock: SpecLock, gates: Record<string, GateStatus>): { tasks: SpecTrace['tasks']; gaps: TraceGap[] } {
  const gaps: TraceGap[] = [];
  const tasks = lock.tasks.map((task) => {
    const results = task.gates.map((gate) => ({ gate, status: gates[gate] ?? ('NOT_VERIFIED') }));
    for (const item of results) {
      if (item.status === 'FAIL') gaps.push({ type: 'GATE_FAILED', at: task.id, detail: `${item.gate} failed` });
      if (item.status === 'NOT_VERIFIED') gaps.push({ type: 'GATE_NOT_VERIFIED', at: task.id, detail: `${item.gate} ${item.gate in gates ? 'not verified' : 'not run'}` });
    }
    return { id: task.id, status: combine(results.map((item) => item.status)), gates: results };
  });
  return { tasks, gaps };
}

/** Converge: requirements (tests) and tasks (gates) together; PASS only when both are PASS. */
export function mergeTrace(part: RequirementsTrace, tasks: { tasks: SpecTrace['tasks']; gaps: TraceGap[] }): SpecTrace {
  const status = combine([requirementsStatus(part), ...tasks.tasks.map((task) => task.status)]);
  return { spec: part.spec, status, stale: part.stale, requirements: part.requirements, tasks: tasks.tasks, gaps: [...part.gaps, ...tasks.gaps] };
}

export function traceSpec(lock: SpecLock, specText: string | null, tests: TestCounts | null, gates: Record<string, GateStatus>): SpecTrace {
  return mergeTrace(traceRequirements(lock, specText, tests), traceTasks(lock, gates));
}

/** Markdown of a trace: requirement → scenario → test, task → gates, then the gaps to close. */
export function renderTrace(trace: SpecTrace): string {
  const lines = [`# Spec ${trace.spec}: ${trace.status}`, '', '| Requirement | Scenario | Test | Status |', '|---|---|---|---|'];
  for (const requirement of trace.requirements) {
    for (const scenario of requirement.scenarios) lines.push(`| ${requirement.id} | ${scenario.id} | ${scenario.test ?? '(none)'} | ${scenario.status} |`);
  }
  lines.push('', '| Task | Gates | Status |', '|---|---|---|');
  for (const task of trace.tasks) lines.push(`| ${task.id} | ${task.gates.map((gate) => `${gate.gate} ${gate.status}`).join(', ')} | ${task.status} |`);
  lines.push('', trace.gaps.length ? '## Gaps' : 'No gaps.');
  for (const gap of trace.gaps) lines.push(`- ${gap.type} ${gap.at}: ${gap.detail}`);
  return `${lines.join('\n')}\n`;
}
