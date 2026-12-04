import { join } from 'node:path';
import type { GateStatus, Plan, PlanOverrides } from '../core/contracts';
import { createHash } from 'node:crypto';
import { analyzeSpec, clarifyingQuestions, CONSTITUTION_PATH, draftSpec, lockSpec, mergeTrace, parseSpec, renderTrace, SPEC_ID, specDigest, specProblems, traceRequirements, traceTasks, type LockContext, type RequirementsTrace, type SpecLock, type SpecProblem, type SpecTrace } from '../core/spec';
import { GATES, LOCK_COPIES_DIR } from '../quality';
import { Registry, validateCatalog } from '../registry';
import { readProjectFile, writeProjectFile } from '../shared/project-fs';
import { runQualityGates, type GateRunOutcome } from './gates';
import { runPlan } from './plan';
import { projectPath, runFile, writeJson, writeText } from './run-files';
import { safeProjectPath } from '../shared/project-path';

const PACKAGE_ROOT = join(__dirname, '..', '..');
export const SPEC_TRACE_GATE = 'gate.spec-trace';

const specPath = (id: string) => `specs/${assertSpecId(id)}/spec.md`;
const lockPath = (id: string) => `specs/${assertSpecId(id)}/spec.lock.json`;

export function assertSpecId(id: string): string {
  if (!SPEC_ID.test(id) || id.length > 64) throw new Error(`Invalid spec id "${id}" (lower-case words joined by "-")`);
  return id;
}

function readSpecText(root: string, id: string): string {
  const text = readProjectFile(root, specPath(id))?.toString('utf8');
  if (text === undefined) throw new Error(`No ${specPath(id)}; create it with: spec specify "<request>" --id ${id}`);
  return text;
}

const lockCopyPath = (id: string) => `${LOCK_COPIES_DIR}/${assertSpecId(id)}.json`;

/** The lock `spec plan` wrote: the copy under .ai-agent-setup when there is one, else the project's. */
export function readLock(root: string, id: string): SpecLock {
  const raw = readProjectFile(root, lockCopyPath(id)) ?? readProjectFile(root, lockPath(id));
  if (!raw) throw new Error(`No ${lockPath(id)}; lock the spec with: spec plan ${id}`);
  return JSON.parse(raw.toString('utf8')) as SpecLock;
}

/** What the lock is checked against: the gate registry and the agents of the bundled catalog. */
export function lockContext(): LockContext {
  const report = validateCatalog(join(PACKAGE_ROOT, 'catalog'));
  const agents = new Registry(report.entries).all().filter((entry) => entry.kind === 'Agent').map((entry) => entry.id);
  return { gates: new Set(GATES.map((gate) => gate.id)), agents: new Set(agents) };
}

/** `spec specify`: a draft spec.md with the request and at most three questions. Never overwrites. */
export function specify(root: string, id: string, request: string, title?: string): { path: string; questions: string[] } {
  if (!request.trim()) throw new Error('Describe the request: spec specify "<request>" --id <id>');
  const path = specPath(id);
  if (readProjectFile(root, path)) throw new Error(`${path} already exists; edit it, or choose another --id`);
  const heading = title?.trim() || request.trim().split(/[.\n]/)[0]!.slice(0, 80);
  writeProjectFile(root, path, draftSpec(id, heading, request), 'spec', { createParents: true });
  return { path, questions: clarifyingQuestions(request).map((question) => `${question.id}: ${question.text}`) };
}

/** `spec clarify`: the open questions, and answers written under their question in spec.md. */
export function clarify(root: string, id: string, answers: Record<string, string> = {}): { open: string[]; answered: string[] } {
  let text = readSpecText(root, id);
  const answered: string[] = [];
  for (const [question, answer] of Object.entries(answers)) {
    const line = new RegExp(`^- ${question.replace(/[^A-Za-z0-9-]/g, '')}: .*$`, 'm');
    const match = line.exec(text);
    if (!match) throw new Error(`${specPath(id)} has no question ${question}`);
    const after = text.slice(match.index + match[0].length);
    if (/^\n\s+Answer: /.test(after)) throw new Error(`${question} is already answered; edit spec.md to change the answer`);
    text = `${text.slice(0, match.index + match[0].length)}\n  Answer: ${answer.replace(/\s*\n\s*/g, ' ').trim()}${after}`;
    answered.push(question);
  }
  if (answered.length) writeProjectFile(root, specPath(id), text, 'spec');
  const { spec } = parseSpec(text);
  return { open: spec.questions.filter((question) => !question.answer).map((question) => `${question.id}: ${question.text}`), answered };
}

/** The spec's heading must name the folder it is in. */
function idMismatch(headingId: string, id: string): SpecProblem[] {
  return headingId && headingId !== id ? [{ severity: 'error', code: 'E_SPEC_ID', at: 'line 1', message: `the heading names spec "${headingId}" but the folder is "${id}"` }] : [];
}

export interface SpecCheck {
  problems: SpecProblem[];
  /** The lock exists and still matches spec.md. */
  locked: boolean;
  stale: boolean;
}

/** `spec check` (consistency): format, ids, links, coverage, cycle, gates, agents, and lock freshness. */
export function checkSpec(root: string, id: string): SpecCheck {
  const text = readSpecText(root, id);
  const parsed = parseSpec(text);
  const problems = [...parsed.problems, ...specProblems(parsed.spec, lockContext())];
  problems.push(...idMismatch(parsed.spec.id, id));
  const lock = readProjectFile(root, lockPath(id));
  const stale = lock !== null && (JSON.parse(lock.toString('utf8')) as SpecLock).specSha256 !== specDigest(text);
  if (stale) problems.push({ severity: 'warning', code: 'W_SPEC_STALE_LOCK', at: lockPath(id), message: 'spec.md changed after it was locked; run spec plan again' });
  problems.push(...analyzeSpec(parsed.spec).findings.filter((finding) => finding.severity === 'warning'));
  return { problems, locked: lock !== null && !stale, stale };
}

/** Final steps of the plan (no other step depends on them): they verify the whole spec. */
function finalSteps(plan: Plan): string[] {
  const needed = new Set(plan.steps.flatMap((step) => step.dependsOn));
  return plan.steps.filter((step) => !needed.has(step.id)).map((step) => step.id);
}

/** What the planner classifies: the request in its own words (ids and paths would mislead the routing). */
function planText(lock: SpecLock): string {
  return `${lock.title}. ${lock.requirements.map((requirement) => requirement.text).join(' ')}`;
}

/** What the agent is given: the spec to follow and the order of its tasks. */
function objective(lock: SpecLock): string {
  return `Implement specs/${lock.id}/spec.md (${lock.title}); tasks in order: ${lock.tasks.map((task) => task.id).join(', ')}. Each scenario must be proved by the test it names.`;
}

export interface SpecPlanOutcome {
  lock: SpecLock | null;
  problems: SpecProblem[];
  plan: Plan | null;
  savedTo: string | null;
}

/**
 * `spec plan`: locks the spec (refused on any error) and asks the existing planner for a plan of the
 * work. The spec's gates and gate.spec-trace are added to the plan's final steps, so `run verify`
 * cannot SUCCEED those steps until every scenario is proved.
 */
export function planSpec(root: string, id: string, options: { now?: Date; overrides?: PlanOverrides } = {}): SpecPlanOutcome {
  const now = options.now ?? new Date();
  const text = readSpecText(root, id);
  const parsed = parseSpec(text);
  const context = lockContext();
  const constitution = readProjectFile(root, CONSTITUTION_PATH);
  const analysis = analyzeSpec(parsed.spec);
  const extras = { constitutionSha256: constitution ? createHash('sha256').update(constitution).digest('hex') : null, analysis: { score: analysis.score, readiness: analysis.readiness, missing: analysis.missing }, roles: analysis.roles.map((role) => role.id) };
  const draft = lockSpec(parsed.spec, text, context, now, null, extras);
  const problems = [...parsed.problems, ...idMismatch(parsed.spec.id, id), ...draft.problems];
  if (!draft.lock || problems.some((problem) => problem.severity === 'error')) return { lock: null, problems, plan: null, savedTo: null };
  const { plan, savedTo } = runPlan({ root, task: planText(draft.lock), now: () => now, ...(options.overrides ? { overrides: options.overrides } : {}) });
  const gates = [...new Set([...draft.lock.tasks.flatMap((task) => task.gates), SPEC_TRACE_GATE])];
  const finals = new Set(finalSteps(plan));
  const planned: Plan = { ...plan, task: objective(draft.lock), gates: [...new Set([...plan.gates, ...gates])], steps: plan.steps.map((step) => (finals.has(step.id) ? { ...step, gates: [...new Set([...step.gates, ...gates])] } : step)) };
  if (savedTo) writeJson(root, safeProjectPath(root, savedTo), planned);
  const lock: SpecLock = { ...draft.lock, planId: savedTo ? planned.id : null };
  const content = `${JSON.stringify(lock, null, 2)}\n`;
  writeProjectFile(root, lockPath(id), content, 'spec');
  writeProjectFile(root, lockCopyPath(id), content, 'spec', { createParents: true });
  return { lock, problems, plan: planned, savedTo };
}

/** `spec tasks`: the locked tasks in dependency order. */
export function specTasks(root: string, id: string): SpecLock['tasks'] {
  return readLock(root, id).tasks;
}

export interface SpecVerifyOutcome {
  trace: SpecTrace;
  gates: GateRunOutcome;
  /** Project-relative paths of the stored trace (JSON and Markdown). */
  files: string[];
}

/** The requirements part the spec-trace gate measured for this spec, or an unproved one. */
function measuredRequirements(gates: GateRunOutcome, lock: SpecLock, text: string | null): RequirementsTrace {
  const record = gates.report.records.find((item) => item.gate === SPEC_TRACE_GATE);
  const specs = record?.evidence.find((item) => item.type === 'review-note' && Array.isArray(item.summary?.specs))?.summary?.specs as RequirementsTrace[] | undefined;
  return specs?.find((item) => item.spec === lock.id) ?? traceRequirements(lock, text, null);
}

/**
 * `spec verify` (converge): runs gate.spec-trace and every gate the tasks name through the Quality
 * Gate Engine, then joins them into one trace. PASS only from gate records of this run.
 */
export async function verifySpec(root: string, id: string, options: { runId?: string; now?: () => Date; signal?: AbortSignal } = {}): Promise<SpecVerifyOutcome> {
  const lock = readLock(root, id);
  const text = readProjectFile(root, specPath(id))?.toString('utf8') ?? null;
  const wanted = [...new Set([SPEC_TRACE_GATE, ...lock.tasks.flatMap((task) => task.gates)])];
  const gates = await runQualityGates({ root, gates: wanted, ...(options.runId ? { runId: options.runId } : {}), ...(options.now ? { now: options.now } : {}), ...(options.signal ? { signal: options.signal } : {}) });
  const statuses: Record<string, GateStatus> = Object.fromEntries(gates.report.records.map((record) => [record.gate, record.status]));
  const trace = mergeTrace(measuredRequirements(gates, lock, text), traceTasks(lock, statuses));
  const json = runFile(root, gates.report.runId, `spec-${id}-trace.json`);
  const markdown = runFile(root, gates.report.runId, `spec-${id}-trace.md`);
  writeJson(root, json, trace);
  writeText(root, markdown, renderTrace(trace));
  return { trace, gates, files: [projectPath(root, json), projectPath(root, markdown)] };
}

