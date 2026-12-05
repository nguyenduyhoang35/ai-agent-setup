import { createHash } from 'node:crypto';
import { MAX_QUESTIONS, type Spec, type SpecLock, type SpecProblem, type SpecTask } from './model';

const SAFE_PATH = /^(?!\/)(?![A-Za-z]:)(?!.*\\)(?!.*(^|\/)\.\.(\/|$))[^\0]+$/;

const GIVEN_WHEN_THEN = /\bgiven\b[\s\S]*\bwhen\b[\s\S]*\bthen\b/i;

export const specDigest = (text: string): string => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

export interface LockContext {
  /** Gate ids the gate registry knows. */
  gates: ReadonlySet<string>;
  /** Agent ids installed in the catalog; an unknown agent is an error. */
  agents: ReadonlySet<string>;
}

const error = (code: string, at: string, message: string): SpecProblem => ({ severity: 'error', code, at, message });
const warning = (code: string, at: string, message: string): SpecProblem => ({ severity: 'warning', code, at, message });

function duplicates(ids: string[]): string[] {
  return ids.filter((id, index) => ids.indexOf(id) !== index);
}

/** Requirements: ids unique, each with at least one given/when/then scenario; a scenario without a test cannot PASS. */
function requirementProblems(spec: Spec): SpecProblem[] {
  const problems: SpecProblem[] = [];
  const ids = spec.requirements.flatMap((requirement) => [requirement.id, ...requirement.scenarios.map((scenario) => scenario.id)]);
  for (const id of new Set(duplicates(ids))) problems.push(error('E_SPEC_DUPLICATE', id, `${id} is used more than once`));
  if (spec.requirements.length === 0) problems.push(error('E_SPEC_EMPTY', 'Requirements', 'no requirement (FR-001: …)'));
  for (const requirement of spec.requirements) {
    if (requirement.scenarios.length === 0) problems.push(error('E_SPEC_NO_SCENARIO', requirement.id, `${requirement.id} has no acceptance scenario (SC-…)`));
    for (const scenario of requirement.scenarios) {
      if (!GIVEN_WHEN_THEN.test(scenario.text)) problems.push(error('E_SPEC_SCENARIO_FORM', scenario.id, `${scenario.id} is not "Given …, when …, then …"`));
      if (!scenario.test) problems.push(warning('W_SPEC_NO_TEST', scenario.id, `${scenario.id} names no test: it stays NOT_VERIFIED until it does`));
    }
  }
  return problems;
}

function questionProblems(spec: Spec): SpecProblem[] {
  const open = spec.questions.filter((question) => !question.answer);
  const problems = open.map((question) => error('E_SPEC_OPEN_QUESTION', question.id, `${question.id} is not answered: ${question.text}`));
  if (spec.questions.length > MAX_QUESTIONS) problems.push(error('E_SPEC_TOO_MANY_QUESTIONS', 'Questions', `${spec.questions.length} questions; ask at most ${MAX_QUESTIONS} and decide the rest`));
  return problems;
}

function taskProblems(spec: Spec, context: LockContext): SpecProblem[] {
  const problems: SpecProblem[] = [];
  const known = new Set(spec.requirements.flatMap((requirement) => [requirement.id, ...requirement.scenarios.map((scenario) => scenario.id)]));
  const taskIds = new Set(spec.tasks.map((task) => task.id));
  for (const id of new Set(duplicates(spec.tasks.map((task) => task.id)))) problems.push(error('E_SPEC_DUPLICATE', id, `${id} is used more than once`));
  if (spec.tasks.length === 0) problems.push(error('E_SPEC_EMPTY', 'Tasks', 'no task (T-001: …)'));
  for (const task of spec.tasks) {
    if (task.covers.length === 0) problems.push(error('E_SPEC_TASK_COVERS', task.id, `${task.id} covers no requirement`));
    for (const id of task.covers.filter((ref) => !known.has(ref))) problems.push(error('E_SPEC_UNKNOWN_REF', task.id, `${task.id} covers ${id}, which is not in Requirements`));
    for (const id of task.after.filter((ref) => !taskIds.has(ref))) problems.push(error('E_SPEC_UNKNOWN_REF', task.id, `${task.id} comes after ${id}, which is not a task`));
    if (task.gates.length === 0) problems.push(error('E_SPEC_TASK_GATES', task.id, `${task.id} names no gate: nothing could show it is done`));
    for (const gate of task.gates.filter((id) => !context.gates.has(id))) problems.push(error('E_SPEC_UNKNOWN_GATE', task.id, `${task.id}: ${gate} is not in the gate registry`));
    if (task.agent && !context.agents.has(task.agent)) problems.push(error('E_SPEC_UNKNOWN_AGENT', task.id, `${task.id}: ${task.agent} is not an agent of the catalog`));
  }
  return problems;
}

/** Every scenario is delivered by a task that covers it or its requirement. */
function coverageProblems(spec: Spec): SpecProblem[] {
  const covered = new Set(spec.tasks.flatMap((task) => task.covers));
  return spec.requirements.flatMap((requirement) =>
    requirement.scenarios
      .filter((scenario) => !covered.has(scenario.id) && !covered.has(requirement.id))
      .map((scenario) => error('E_SPEC_UNCOVERED', scenario.id, `${scenario.id} (${requirement.id}) is not covered by any task`)),
  );
}

/** Tasks in dependency order (stable: spec order among ready tasks), or the tasks left in a cycle. */
export function orderTasks(tasks: SpecTask[]): { ordered: SpecTask[]; cycle: string[] } {
  const ordered: SpecTask[] = [];
  const done = new Set<string>();
  const ids = new Set(tasks.map((task) => task.id));
  let remaining = [...tasks];
  while (remaining.length) {
    const ready = remaining.filter((task) => task.after.every((id) => done.has(id) || !ids.has(id)));
    if (!ready.length) return { ordered, cycle: remaining.map((task) => task.id) };
    for (const task of ready) {
      ordered.push(task);
      done.add(task.id);
    }
    remaining = remaining.filter((task) => !done.has(task.id));
  }
  return { ordered, cycle: [] };
}

/** Assumptions, decisions, risks and contracts (spec-lock/v2 sections): unique ids, known risks, paths inside the project. */
function noteProblems(spec: Spec): SpecProblem[] {
  const problems: SpecProblem[] = [];
  const ids = [...(spec.assumptions ?? []), ...(spec.decisions ?? []), ...(spec.risks ?? []), ...(spec.contracts ?? [])].map((item) => item.id);
  for (const id of new Set(duplicates(ids))) problems.push(error('E_SPEC_DUPLICATE', id, `${id} is used more than once`));
  const risks = new Set((spec.risks ?? []).map((risk) => risk.id));
  for (const task of spec.tasks) {
    for (const ref of (task.risk ?? []).filter((item) => /^R-\d{3}$/.test(item) && !risks.has(item))) problems.push(error('E_SPEC_UNKNOWN_REF', task.id, `${task.id} names risk ${ref}, which is not in Risks`));
  }
  for (const path of [...(spec.contracts ?? []).map((contract) => contract.path), ...(spec.decisions ?? []).flatMap((note) => (note.adr ? [note.adr] : []))]) {
    if (!SAFE_PATH.test(path)) problems.push(error('E_SPEC_PATH', path, `${path} must be a path inside the project`));
  }
  return problems;
}

/** Everything that stops the spec from being locked (errors) or from passing later (warnings). */
export function specProblems(spec: Spec, context: LockContext): SpecProblem[] {
  const cycle = orderTasks(spec.tasks).cycle;
  return [
    ...requirementProblems(spec),
    ...questionProblems(spec),
    ...taskProblems(spec, context),
    ...coverageProblems(spec),
    ...noteProblems(spec),
    ...(cycle.length ? [error('E_SPEC_CYCLE', cycle.join(', '), `tasks depend on each other in a cycle: ${cycle.join(' → ')}`)] : []),
  ];
}

/** What a v2 lock records beyond the spec itself. */
export type LockExtras = Pick<SpecLock, 'constitutionSha256' | 'analysis' | 'roles' | 'change'>;

/** The lock, or the errors that prevent it. Warnings are returned with the lock. */
export function lockSpec(spec: Spec, text: string, context: LockContext, now: Date, planId: string | null = null, extras: LockExtras = {}): { lock: SpecLock | null; problems: SpecProblem[] } {
  const problems = specProblems(spec, context);
  if (problems.some((problem) => problem.severity === 'error')) return { lock: null, problems };
  const lock: SpecLock = {
    schemaVersion: 'spec-lock/v2',
    id: spec.id,
    title: spec.title,
    specSha256: specDigest(text),
    lockedAt: now.toISOString(),
    requirements: spec.requirements,
    questions: spec.questions,
    tasks: orderTasks(spec.tasks).ordered,
    outOfScope: spec.outOfScope,
    planId,
    ...(spec.scope ? { scope: spec.scope } : {}),
    ...(spec.assumptions ? { assumptions: spec.assumptions } : {}),
    ...(spec.decisions ? { decisions: spec.decisions } : {}),
    ...(spec.risks ? { risks: spec.risks } : {}),
    ...(spec.contracts ? { contracts: spec.contracts } : {}),
    ...extras,
  };
  return { lock, problems };
}

/** A lock as read from disk: v1 and v2 are accepted (v1 has none of the v2 fields); anything else is null. */
export function readLockJson(value: unknown, id: string): SpecLock | null {
  const lock = value as Partial<SpecLock> | null;
  const known = lock?.schemaVersion === 'spec-lock/v1' || lock?.schemaVersion === 'spec-lock/v2';
  const valid = known && lock.id === id && typeof lock.specSha256 === 'string' && Array.isArray(lock.requirements) && Array.isArray(lock.tasks);
  return valid ? (lock as SpecLock) : null;
}
