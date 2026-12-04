import { performance } from 'node:perf_hooks';
import type { ChangeDoc, LockContext, Spec, SpecLock, SpecProblem, SpecState, SpecTask, TaskState } from '../../../src/core/spec';
import { CHANGE_DEFECTS, DEFECTS, type Scenario } from './scenarios';

/**
 * Measures one implementation of src/core/spec on the scenarios. The "before" implementation (main
 * 87bfa9b) has parseSpec, specProblems, lockSpec and orderTasks only; the rest is measured when present.
 * Nothing here calls a model or estimates: every number is computed from the fixtures.
 */
export interface SpecApi {
  parseSpec: (text: string) => { spec: Spec; problems: SpecProblem[] };
  specProblems: (spec: Spec, context: LockContext) => SpecProblem[];
  lockSpec: (spec: Spec, text: string, context: LockContext, now: Date) => { lock: SpecLock | null; problems: SpecProblem[] };
  orderTasks: (tasks: SpecTask[]) => { ordered: SpecTask[]; cycle: string[] };
  analyzeSpec?: (spec: Spec, errors?: SpecProblem[]) => { score: number; readiness: string; findings: SpecProblem[]; roles: unknown[] };
  planWork?: (spec: Spec) => { waves: string[][]; criticalPath: { tasks: string[]; length: number; weighted: boolean }; packages: unknown[] };
  buildContextPackage?: (lock: SpecLock, task: string, inputs: { constitution: null; constitutionSha256: null; files: Array<{ path: string; bytes: number; sha256: null }> }) => { bytes: number; dropped: unknown[] };
  parseChange?: (text: string) => { change: ChangeDoc; problems: SpecProblem[] };
  reviewChange?: (change: ChangeDoc, base: Spec | null, context: LockContext) => SpecProblem[];
  emptyState?: (lock: SpecLock) => SpecState;
  checkpoint?: (state: SpecState, task: string, update: { state: TaskState; note?: string; now: Date }) => SpecState;
  resumePoint?: (lock: SpecLock, state: SpecState) => { next: string[] };
}

export const CONTEXT: LockContext = {
  gates: new Set(['gate.unit-tests', 'gate.e2e-tests', 'gate.build', 'gate.no-regression', 'gate.accessibility', 'gate.design-system', 'gate.design-render']),
  agents: new Set(['agent.backend', 'agent.frontend', 'agent.mobile', 'agent.architect', 'agent.tester']),
};
const NOW = new Date('2026-12-04T00:00:00Z');
const V2_SECTIONS = /^## (Scope|In scope|Assumptions|Decisions|Risks|Contracts)\s*$/;
const V2_FIELDS = /^\s+- (Screens|States|Roles|Effort|Risk|Rollback|Confirmed|ADR|Mitigation): /;

/** The spec as the v1 format can say it: v2-only sections and fields dropped, NFR-xxx renamed FR-9xx. */
export function projectToV1(text: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of text.split('\n')) {
    if (/^## /.test(line)) skipping = V2_SECTIONS.test(line);
    if (skipping || V2_FIELDS.test(line)) continue;
    out.push(line.replace(/\bNFR-0(\d{2})\b/g, 'FR-9$1'));
  }
  return out.join('\n');
}

function diagnostics(api: SpecApi, text: string): Set<string> {
  const { spec, problems } = api.parseSpec(text);
  const all = [...problems, ...api.specProblems(spec, CONTEXT)];
  if (api.analyzeSpec) all.push(...api.analyzeSpec(spec).findings);
  return new Set(all.map((problem) => `${problem.code}@${problem.at}`));
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

export interface ScenarioResult {
  id: string;
  title: string;
  lockable: boolean;
  errorsOnClean: number;
  readiness: { score: number; readiness: string; findings: number } | null;
  plan: { order: boolean; waves: number | null; criticalPath: number | null; weighted: boolean | null; packages: number | null; roles: number | null };
  defects: Array<{ id: string; applied: boolean; detected: boolean }>;
  change: { cleanErrors: number; defects: Array<{ id: string; applied: boolean; detected: boolean }> } | null;
  context: { meanPackageBytes: number; specBytes: number; ratio: number } | null;
  resume: { correct: number; total: number } | null;
  medianCheckMs: number;
}

export function measure(api: SpecApi, scenario: Scenario, options: { v1: boolean; runs?: number }): ScenarioResult {
  const view = (text: string) => (options.v1 ? projectToV1(text) : text);
  const text = view(scenario.spec);
  const parsed = api.parseSpec(text);
  const locked = api.lockSpec(parsed.spec, text, CONTEXT, NOW);
  const errors = [...parsed.problems, ...locked.problems].filter((problem) => problem.severity === 'error');
  const clean = diagnostics(api, text);
  const defects = scenario.defects.map((id) => {
    const mutated = DEFECTS[id]!.mutate(scenario.spec);
    const applied = mutated !== scenario.spec;
    const found = applied ? [...diagnostics(api, view(mutated))].some((key) => !clean.has(key)) : false;
    return { id, applied, detected: found };
  });
  const analysis = api.analyzeSpec?.(parsed.spec, errors) ?? null;
  const work = api.planWork?.(parsed.spec) ?? null;
  let change: ScenarioResult['change'] = null;
  if (scenario.change && api.parseChange && api.reviewChange) {
    const reviewErrors = (doc: string) => {
      const read = api.parseChange!(doc);
      return [...read.problems, ...api.reviewChange!(read.change, parsed.spec, CONTEXT)].filter((problem) => problem.severity === 'error');
    };
    const base = new Set(reviewErrors(scenario.change.text).map((problem) => `${problem.code}@${problem.at}`));
    change = {
      cleanErrors: base.size,
      defects: scenario.change.defects.map((id) => {
        const mutated = CHANGE_DEFECTS[id]!.mutate(scenario.change!.text);
        const applied = mutated !== scenario.change!.text;
        return { id, applied, detected: applied && reviewErrors(mutated).some((problem) => !base.has(`${problem.code}@${problem.at}`)) };
      }),
    };
  } else if (scenario.change) change = { cleanErrors: 0, defects: scenario.change.defects.map((id) => ({ id, applied: true, detected: false })) };
  let context: ScenarioResult['context'] = null;
  if (api.buildContextPackage && locked.lock) {
    const lock = locked.lock;
    const tasks = lock.tasks.map((task) => api.buildContextPackage!(lock, task.id, { constitution: null, constitutionSha256: null, files: task.files.map((path) => ({ path, bytes: 0, sha256: null })) }).bytes);
    const specBytes = Buffer.byteLength(scenario.spec);
    const mean = Math.round(tasks.reduce((sum, bytes) => sum + bytes, 0) / Math.max(1, tasks.length));
    context = { meanPackageBytes: mean, specBytes, ratio: Number((mean / specBytes).toFixed(2)) };
  }
  let resume: ScenarioResult['resume'] = null;
  if (scenario.progress && api.emptyState && api.checkpoint && api.resumePoint && locked.lock) {
    let state = api.emptyState(locked.lock);
    let correct = 0;
    for (const step of scenario.progress) {
      state = api.checkpoint(state, step.task, { state: step.state, ...(step.note ? { note: step.note } : {}), now: NOW });
      if (JSON.stringify(api.resumePoint(locked.lock, state).next) === JSON.stringify(step.next)) correct += 1;
    }
    resume = { correct, total: scenario.progress.length };
  }
  const times: number[] = [];
  for (let run = 0; run < (options.runs ?? 25); run++) {
    const started = performance.now();
    const again = api.parseSpec(text);
    api.specProblems(again.spec, CONTEXT);
    api.analyzeSpec?.(again.spec);
    api.planWork?.(again.spec);
    times.push(performance.now() - started);
  }
  return {
    id: scenario.id,
    title: scenario.title,
    lockable: locked.lock !== null && errors.length === 0,
    errorsOnClean: errors.length,
    readiness: analysis ? { score: analysis.score, readiness: analysis.readiness, findings: analysis.findings.length } : null,
    plan: { order: api.orderTasks(parsed.spec.tasks).cycle.length === 0, waves: work?.waves.length ?? null, criticalPath: work?.criticalPath.length ?? null, weighted: work?.criticalPath.weighted ?? null, packages: work?.packages.length ?? null, roles: analysis?.roles.length ?? null },
    defects,
    change,
    context,
    resume,
    medianCheckMs: Number(median(times).toFixed(3)),
  };
}
