import type { GateStatus, ImpactReport } from '../core/contracts';
import {
  applyChange,
  changeAsSpec,
  combine,
  draftChange,
  lockSpec,
  orderTasks,
  parseChange,
  parseSpec,
  readLockJson,
  renderSpec,
  requirementsStatus,
  reviewChange,
  SPEC_ID,
  specDigest,
  traceRequirements,
  traceTasks,
  type ChangeDoc,
  type RequirementsTrace,
  type SpecLock,
  type SpecProblem,
  type TestCounts,
} from '../core/spec';
import { CHANGE_LOCK_COPIES_DIR, changeLockCopyPath } from '../quality';
import { listProjectDirectory, readProjectFile, removeEmptyProjectDirectory, removeProjectFile, writeProjectFile } from '../shared/project-fs';
import { runQualityGates, type GateRunOutcome } from './gates';
import { ensureIgnoredDir, projectIdentity } from './run-files';
import { assertSpecId, lockContext, planSpec, SPEC_TRACE_GATE, type SpecPlanOutcome } from './spec';
import { SPEC_WORK_DIR, specImpact } from './spec-intel';

/**
 * Change-driven work on a living spec: propose → review → apply (lock) → verify → archive. The deltas
 * are applied to specs/<spec>/spec.md only at archive, after a passing verify recorded on this commit.
 */
export const SPEC_CHANGE_GATE = 'gate.spec-change';

const changeDir = (spec: string, id: string) => `specs/${assertSpecId(spec)}/changes/${assertChangeId(id)}`;
const changeFile = (spec: string, id: string) => `${changeDir(spec, id)}/change.md`;
const changeLockFile = (spec: string, id: string) => `${changeDir(spec, id)}/change.lock.json`;
const verifiedFile = (spec: string, id: string) => `${SPEC_WORK_DIR}/changes/${assertSpecId(spec)}--${assertChangeId(id)}.verified.json`;
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export function assertChangeId(id: string): string {
  if (!SPEC_ID.test(id) || id.length > 64 || id === 'archive') throw new Error(`Invalid change id "${id}" (lower-case words joined by "-", not "archive")`);
  return id;
}

const read = (root: string, path: string) => readProjectFile(root, path)?.toString('utf8') ?? null;

function readChange(root: string, spec: string, id: string): { text: string; change: ChangeDoc; problems: SpecProblem[] } {
  const text = read(root, changeFile(spec, id));
  if (text === null) throw new Error(`No ${changeFile(spec, id)}; create it with: spec change propose ${spec} --id ${id} "<why>"`);
  const parsed = parseChange(text);
  if (parsed.change.spec && parsed.change.spec !== spec) parsed.problems.push({ severity: 'error', code: 'E_CHANGE_SPEC', at: 'line 2', message: `the change names spec "${parsed.change.spec}" but it is in specs/${spec}` });
  if (parsed.change.id && parsed.change.id !== id) parsed.problems.push({ severity: 'error', code: 'E_SPEC_ID', at: 'line 1', message: `the heading names change "${parsed.change.id}" but the folder is "${id}"` });
  return { text, ...parsed };
}

function readBase(root: string, spec: string): { text: string; spec: ReturnType<typeof parseSpec>['spec'] } {
  const text = read(root, `specs/${assertSpecId(spec)}/spec.md`);
  if (text === null) throw new Error(`No specs/${spec}/spec.md: a change applies to a living spec. Write one first (spec specify "<request>" --id ${spec}), for existing code too.`);
  return { text, spec: parseSpec(text).spec };
}

/** The change lock kept where a sandboxed agent cannot write; null when the change is not applied. */
function readChangeLock(root: string, spec: string, id: string): SpecLock | null {
  const raw = read(root, changeLockCopyPath(spec, id));
  if (raw === null) return null;
  try {
    const lock = readLockJson(JSON.parse(raw), id);
    return lock?.change?.spec === spec ? lock : null;
  } catch {
    return null;
  }
}

export interface ProposeOutcome {
  path: string;
  impact: ImpactReport | null;
}

/** `spec change propose`: change.md for a living spec, with the impact of the files it will touch. */
export function proposeChange(root: string, spec: string, id: string, why: string, options: { title?: string; files?: string[]; since?: string } = {}): ProposeOutcome {
  if (!why.trim()) throw new Error('Say why: spec change propose <spec> --id <change> "<why>"');
  const base = readBase(root, spec);
  const path = changeFile(spec, id);
  if (readProjectFile(root, path)) throw new Error(`${path} already exists; edit it, or choose another --id`);
  const impact = options.files?.length || options.since ? specImpact(root, { ...(options.files ? { files: options.files } : {}), ...(options.since ? { since: options.since } : {}) }) : null;
  const affected = impact ? [...impact.files.map((file) => `${file}`), ...impact.areas.map((area) => `area ${area.id}${area.risk ? ` (risk ${area.risk.level}: ${area.risk.reason})` : ''}`), `risk ${impact.risk}${impact.riskReasons.length ? `: ${impact.riskReasons.join('; ')}` : ''}`, ...impact.relatedTests.map((test) => `test ${test}`)] : [];
  const title = options.title?.trim() || why.trim().split(/[.\n]/)[0]!.slice(0, 80);
  writeProjectFile(root, path, draftChange(id, spec, title, why, base.spec, affected), 'spec', { createParents: true });
  return { path, impact };
}

/** `spec change review`: what stops the change from being applied (errors) or verified (warnings). */
export function reviewProjectChange(root: string, spec: string, id: string): SpecProblem[] {
  const { change, problems } = readChange(root, spec, id);
  const base = readBase(root, spec);
  const lock = readChangeLock(root, spec, id);
  const drift: SpecProblem[] = lock && specDigest(base.text) !== lock.change!.baseSha256 ? [{ severity: 'error', code: 'E_CHANGE_BASE_STALE', at: `specs/${spec}/spec.md`, message: 'the living spec changed after this change was applied; review the deltas against it and apply again' }] : [];
  return [...problems, ...reviewChange(change, base.spec, lockContext()), ...drift];
}

export interface ApplyOutcome {
  lock: SpecLock | null;
  problems: SpecProblem[];
}

/**
 * `spec change apply`: locks the change (refused on any review error). The lock records the digest of
 * change.md and of the living spec it was written against; a later edit of either is detected.
 */
export function applyProjectChange(root: string, spec: string, id: string, now = new Date()): ApplyOutcome {
  const { text, change, problems: parsed } = readChange(root, spec, id);
  const base = readBase(root, spec);
  const problems = [...parsed, ...reviewChange(change, base.spec, lockContext())];
  if (problems.some((problem) => problem.severity === 'error')) return { lock: null, problems };
  const own = changeAsSpec(change);
  const lock: SpecLock = {
    schemaVersion: 'spec-lock/v2',
    id,
    title: change.title,
    specSha256: specDigest(text),
    lockedAt: now.toISOString(),
    requirements: own.requirements,
    questions: [],
    tasks: orderTasks(own.tasks).ordered,
    outOfScope: own.outOfScope,
    planId: null,
    change: { spec, change: id, removed: change.removed.map((item) => item.id), baseSha256: specDigest(base.text) },
  };
  ensureIgnoredDir(root, CHANGE_LOCK_COPIES_DIR);
  writeProjectFile(root, changeLockFile(spec, id), json(lock), 'spec');
  writeProjectFile(root, changeLockCopyPath(spec, id), json(lock), 'spec');
  return { lock, problems };
}

export interface ChangeVerifyOutcome {
  status: GateStatus;
  /** The change's own requirements (added and modified) against this run's test report. */
  change: RequirementsTrace;
  /** Requirements of the living spec the change leaves untouched: they must still pass. */
  unchanged: RequirementsTrace | null;
  tasks: ReturnType<typeof traceTasks>;
  gates: GateRunOutcome;
  recorded: string | null;
}

/** The per-test results gate.spec-trace stored in this run. */
function testsOfRun(root: string, gates: GateRunOutcome): TestCounts | null {
  const record = gates.report.records.find((item) => item.gate === SPEC_TRACE_GATE);
  const artifact = record?.evidence.find((item) => item.type === 'artifact' && item.summary?.format !== undefined)?.artifact;
  const raw = artifact ? read(root, artifact) : null;
  if (!raw) return null;
  try {
    return (JSON.parse(raw) as { tests: TestCounts }).tests;
  } catch {
    return null;
  }
}

function untouched(gates: GateRunOutcome, spec: string, lock: SpecLock): RequirementsTrace | null {
  const record = gates.report.records.find((item) => item.gate === SPEC_TRACE_GATE);
  const specs = record?.evidence.find((item) => item.type === 'review-note' && Array.isArray(item.summary?.specs))?.summary?.specs as RequirementsTrace[] | undefined;
  const living = specs?.find((item) => item.spec === spec);
  if (!living) return null;
  const touched = new Set([...lock.requirements.map((requirement) => requirement.id), ...lock.change!.removed]);
  const scenarios = new Set(living.requirements.filter((requirement) => touched.has(requirement.id)).flatMap((requirement) => requirement.scenarios.map((scenario) => scenario.id)));
  return { ...living, requirements: living.requirements.filter((requirement) => !touched.has(requirement.id)), gaps: living.gaps.filter((gap) => !touched.has(gap.at) && !scenarios.has(gap.at)) };
}

/**
 * `spec change verify`: runs gate.spec-trace (the per-test report), gate.spec-change and the gates the
 * change's tasks name. PASS needs the change's scenarios proved, the untouched requirements of the
 * living spec still proved, and every task gate PASS. A PASS is recorded with the commit it was
 * measured on; archive accepts only that record.
 */
export async function verifyProjectChange(root: string, spec: string, id: string, options: { runId?: string; now?: () => Date } = {}): Promise<ChangeVerifyOutcome> {
  const lock = readChangeLock(root, spec, id);
  if (!lock) throw new Error(`${spec}/${id} is not applied; run spec change apply ${spec} ${id}`);
  const text = read(root, changeFile(spec, id));
  const wanted = [...new Set([SPEC_TRACE_GATE, SPEC_CHANGE_GATE, ...lock.tasks.flatMap((task) => task.gates)])];
  const gates = await runQualityGates({ root, gates: wanted, ...(options.runId ? { runId: options.runId } : {}), ...(options.now ? { now: options.now } : {}) });
  const statuses: Record<string, GateStatus> = Object.fromEntries(gates.report.records.map((record) => [record.gate, record.status]));
  const changeTrace = traceRequirements(lock, text, testsOfRun(root, gates));
  const unchanged = untouched(gates, spec, lock);
  const tasks = traceTasks(lock, statuses);
  const status = combine([requirementsStatus(changeTrace), unchanged ? requirementsStatus(unchanged) : 'NOT_VERIFIED', statuses[SPEC_CHANGE_GATE] ?? 'NOT_VERIFIED', ...tasks.tasks.map((task) => task.status)]);
  let recorded: string | null = null;
  if (status === 'PASS') {
    const identity = projectIdentity(root);
    const base = read(root, `specs/${spec}/spec.md`);
    ensureIgnoredDir(root, SPEC_WORK_DIR);
    recorded = verifiedFile(spec, id);
    writeProjectFile(root, recorded, json({ schemaVersion: 'spec-change-verified/v1', spec, change: id, runId: gates.report.runId, commit: identity.commit, dirty: identity.dirty, changeSha256: lock.specSha256, baseSha256: base === null ? null : specDigest(base), lockedAt: lock.lockedAt, verifiedAt: (options.now ?? (() => new Date()))().toISOString() }), 'spec', { createParents: true });
  }
  return { status, change: changeTrace, unchanged, tasks, gates, recorded };
}

interface VerifiedRecord {
  schemaVersion: 'spec-change-verified/v1';
  runId: string;
  commit: string | null;
  dirty: boolean;
  changeSha256: string;
  baseSha256: string | null;
}

export interface ArchiveOutcome {
  archivedTo: string;
  plan: SpecPlanOutcome;
}

/** Why the recorded verify no longer counts (moai-style freshness: same commit, same change, same base). */
function staleVerify(root: string, spec: string, id: string, lock: SpecLock): string | null {
  const raw = read(root, verifiedFile(spec, id));
  if (raw === null) return `no passing verify recorded; run spec change verify ${spec} ${id}`;
  const record = JSON.parse(raw) as VerifiedRecord;
  const identity = projectIdentity(root);
  const base = read(root, `specs/${spec}/spec.md`);
  if (record.changeSha256 !== lock.specSha256) return 'the change was applied again after it was verified';
  if (record.changeSha256 !== specDigest(read(root, changeFile(spec, id)) ?? '')) return 'change.md changed after it was verified';
  if (base === null || record.baseSha256 !== specDigest(base)) return 'the living spec changed after the change was verified';
  if (record.commit !== identity.commit) return `verified on commit ${record.commit ?? 'none'}, the checkout is now ${identity.commit ?? 'none'}; verify again`;
  return null;
}

/**
 * `spec change archive`: merges the verified deltas into specs/<spec>/spec.md, re-locks it through
 * `spec plan`, moves the change folder to changes/archive/<date>-<id>/ and appends to history.md.
 */
export function archiveChange(root: string, spec: string, id: string, now = new Date()): ArchiveOutcome {
  const lock = readChangeLock(root, spec, id);
  if (!lock) throw new Error(`${spec}/${id} is not applied; run spec change apply ${spec} ${id}`);
  const stale = staleVerify(root, spec, id, lock);
  if (stale) throw new Error(`Not archived: ${stale}`);
  const { change } = readChange(root, spec, id);
  const base = readBase(root, spec);
  const merged = applyChange(base.spec, change);
  const rendered = renderSpec(merged);
  const refused = lockSpec(merged, rendered, lockContext(), now).problems.filter((problem) => problem.severity === 'error');
  if (refused.length) throw new Error(`Not archived: the merged spec would not lock (${refused.map((problem) => `${problem.code} ${problem.at}`).join(', ')})`);
  const date = now.toISOString().slice(0, 10);
  const archive = `specs/${spec}/changes/archive/${date}-${id}`;
  if (listProjectDirectory(root, archive).length) throw new Error(`${archive} already exists`);
  writeProjectFile(root, `specs/${spec}/spec.md`, rendered, 'spec');
  const dir = changeDir(spec, id);
  for (const name of listProjectDirectory(root, dir)) {
    const content = readProjectFile(root, `${dir}/${name}`);
    if (content === null) continue;
    writeProjectFile(root, `${archive}/${name}`, content, 'spec', { createParents: true });
    removeProjectFile(root, `${dir}/${name}`);
  }
  removeEmptyProjectDirectory(root, dir);
  const history = read(root, `specs/${spec}/history.md`) ?? `# History of ${spec}\n`;
  const entry = `\n## ${date} ${id}: ${change.title}\n\n- Added: ${change.added.map((item) => item.id).join(', ') || 'none'}\n- Modified: ${change.modified.map((item) => item.id).join(', ') || 'none'}\n- Removed: ${change.removed.map((item) => `${item.id} (${item.reason})`).join(', ') || 'none'}\n- Archive: ${archive}/change.md\n`;
  writeProjectFile(root, `specs/${spec}/history.md`, history + entry, 'spec');
  removeProjectFile(root, changeLockCopyPath(spec, id));
  removeProjectFile(root, verifiedFile(spec, id));
  return { archivedTo: archive, plan: planSpec(root, spec, { now }) };
}
