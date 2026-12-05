import { createHash } from 'node:crypto';
import { acceptanceOfTask, requirementsOfTask } from './analyze';
import type { Constitution } from './constitution';
import { orderTasks } from './lock';
import type { SpecLock } from './model';
import { roleOfTask, ROLES } from './roles';

/**
 * Context engineering: what one task needs and nothing more (the idea of gsd-build/get-shit-done:
 * small per-task context and a state file to resume from). The package records the digest of every
 * input it was built from, so a package built before the spec or a file changed is detected as stale.
 */
export const DEFAULT_CONTEXT_BUDGET = 12 * 1024;

export interface ContextFile {
  path: string;
  bytes: number;
  /** sha256 of the content, or null when the file does not exist yet. */
  sha256: string | null;
}

export interface ContextItem {
  kind: 'task' | 'requirement' | 'scenario' | 'nfr' | 'principle' | 'decision' | 'memory' | 'assumption' | 'risk' | 'contract' | 'role' | 'file' | 'related' | 'out-of-scope';
  id: string;
  text: string;
}

export interface ContextPackage {
  schemaVersion: 'spec-context/v1';
  spec: string;
  task: string;
  /** Digest of the inputs (lock digest, constitution, files); compare with contextDigest to detect staleness. */
  inputsSha256: string;
  budgetBytes: number;
  bytes: number;
  items: ContextItem[];
  /** Items left out to stay within the budget, lowest priority first. */
  dropped: Array<{ kind: ContextItem['kind']; id: string }>;
  gates: string[];
  agent: string | null;
}

/** Priority when the budget is tight: the task, its acceptance and the MUST principles are never dropped. */
const DROP_ORDER: Array<ContextItem['kind']> = ['related', 'out-of-scope', 'assumption', 'file', 'contract', 'risk', 'decision', 'memory', 'nfr', 'role'];

/** Approved project memory for the task's files (advice only; see core/memory). */
export interface ContextMemory {
  id: string;
  version: number;
  text: string;
}

/** A project file linked to the task's files through imports (from the repository index). */
export interface ContextRelated {
  path: string;
  relation: 'dependency' | 'dependent';
}

export function contextDigest(lock: SpecLock, constitutionSha256: string | null, files: ContextFile[], memory: readonly ContextMemory[] = [], related: readonly ContextRelated[] = []): string {
  const hash = createHash('sha256').update(`${lock.specSha256}\n${constitutionSha256 ?? '-'}\n`);
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) hash.update(`${file.path}\0${file.sha256 ?? '-'}\n`);
  // Only when there is memory, so packages built without any keep their digest.
  for (const entry of [...memory].sort((a, b) => a.id.localeCompare(b.id))) hash.update(`memory\0${entry.id}@v${entry.version}\0${entry.text}\n`);
  // Likewise only when the project has a repository index.
  for (const file of [...related].sort((a, b) => a.path.localeCompare(b.path))) hash.update(`related\0${file.path}\0${file.relation}\n`);
  return hash.digest('hex');
}

const size = (items: ContextItem[]) => Buffer.byteLength(JSON.stringify(items));

/** The minimal package for one task of a locked spec, trimmed to the budget. */
export function buildContextPackage(lock: SpecLock, taskId: string, inputs: { constitution: Constitution | null; constitutionSha256: string | null; files: ContextFile[]; memory?: readonly ContextMemory[]; related?: readonly ContextRelated[]; budgetBytes?: number }): ContextPackage {
  const task = lock.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error(`${lock.id} has no task ${taskId} (tasks: ${lock.tasks.map((item) => item.id).join(', ')})`);
  const budgetBytes = inputs.budgetBytes ?? DEFAULT_CONTEXT_BUDGET;
  const requirementIds = new Set(requirementsOfTask(lock, task));
  const acceptance = new Set(acceptanceOfTask(lock, task));
  const role = roleOfTask(task);
  const items: ContextItem[] = [{ kind: 'task', id: task.id, text: `${task.text} (after ${task.after.join(', ') || 'none'}; gates ${task.gates.join(', ')})` }];
  for (const requirement of lock.requirements.filter((item) => requirementIds.has(item.id))) {
    items.push({ kind: 'requirement', id: requirement.id, text: requirement.text + (requirement.ui ? ` [screens: ${requirement.ui.screens.join(', ')}; states: ${requirement.ui.states.join(', ')}; roles: ${requirement.ui.roles.join(', ')}]` : '') });
    for (const scenario of requirement.scenarios.filter((item) => acceptance.has(item.id))) items.push({ kind: 'scenario', id: scenario.id, text: `${scenario.text}${scenario.test ? ` Test: ${scenario.test}` : ''}` });
  }
  for (const principle of inputs.constitution?.principles.filter((item) => item.level === 'MUST') ?? []) items.push({ kind: 'principle', id: principle.id, text: principle.text });
  for (const entry of inputs.memory ?? []) items.push({ kind: 'memory', id: `${entry.id}@v${entry.version}`, text: entry.text });
  for (const requirement of lock.requirements.filter((item) => item.kind === 'non-functional' && !requirementIds.has(item.id))) items.push({ kind: 'nfr', id: requirement.id, text: requirement.text });
  for (const decision of lock.decisions ?? []) items.push({ kind: 'decision', id: decision.id, text: decision.text + (decision.adr ? ` (ADR ${decision.adr})` : '') });
  const risks = new Set(task.risk ?? []);
  for (const risk of (lock.risks ?? []).filter((item) => risks.has(item.id))) items.push({ kind: 'risk', id: risk.id, text: `${risk.text}${risk.rollback ? `; rollback: ${risk.rollback}` : ''}` });
  if (task.rollback) items.push({ kind: 'risk', id: `${task.id}-rollback`, text: `Rollback: ${task.rollback}` });
  for (const contract of lock.contracts ?? []) items.push({ kind: 'contract', id: contract.id, text: `${contract.kind} ${contract.path}` });
  if (role) items.push({ kind: 'role', id: role.id, text: `${role.name}: ${role.responsibility} Review: ${role.criteria.join('; ')}` });
  for (const file of inputs.files) items.push({ kind: 'file', id: file.path, text: file.sha256 ? `${file.bytes} bytes, sha256 ${file.sha256.slice(0, 12)}` : 'new file' });
  for (const file of inputs.related ?? []) items.push({ kind: 'related', id: file.path, text: file.relation === 'dependency' ? 'imported by a file of this task' : 'imports a file of this task' });
  for (const assumption of lock.assumptions ?? []) items.push({ kind: 'assumption', id: assumption.id, text: assumption.text });
  for (const item of lock.outOfScope) items.push({ kind: 'out-of-scope', id: 'out-of-scope', text: item });
  const dropped: ContextPackage['dropped'] = [];
  for (const kind of DROP_ORDER) {
    while (size(items) > budgetBytes) {
      const index = items.map((item) => item.kind).lastIndexOf(kind);
      if (index < 0) break;
      const [removed] = items.splice(index, 1);
      dropped.push({ kind: removed!.kind, id: removed!.id });
    }
  }
  return { schemaVersion: 'spec-context/v1', spec: lock.id, task: task.id, inputsSha256: contextDigest(lock, inputs.constitutionSha256, inputs.files, inputs.memory, inputs.related), budgetBytes, bytes: size(items), items, dropped, gates: task.gates, agent: task.agent ?? role?.agent ?? null };
}

/** Task states a person or the runtime records. They never make a gate PASS; verify decides that. */
export type TaskState = 'pending' | 'in-progress' | 'done' | 'blocked' | 'deferred';

export interface TaskProgress {
  state: TaskState;
  updatedAt: string;
  note: string | null;
}

export interface SpecState {
  schemaVersion: 'spec-state/v1';
  spec: string;
  /** Lock digest the state belongs to; a new lock keeps states of tasks that still exist. */
  specSha256: string;
  tasks: Record<string, TaskProgress>;
  /** Decisions taken while working, appended (never rewritten). */
  log: Array<{ at: string; task: string | null; text: string }>;
}

export function emptyState(lock: SpecLock): SpecState {
  return { schemaVersion: 'spec-state/v1', spec: lock.id, specSha256: lock.specSha256, tasks: Object.fromEntries(lock.tasks.map((task) => [task.id, { state: 'pending', updatedAt: lock.lockedAt, note: null }])), log: [] };
}

/** State re-based on a (new) lock: known tasks keep their state, new ones start pending, removed ones go. */
export function rebaseState(state: SpecState | null, lock: SpecLock): SpecState {
  const fresh = emptyState(lock);
  if (!state) return fresh;
  const tasks = Object.fromEntries(Object.entries(fresh.tasks).map(([id, progress]) => [id, state.tasks[id] ?? progress]));
  const changed = state.specSha256 !== lock.specSha256;
  return { ...fresh, tasks, log: [...state.log, ...(changed ? [{ at: lock.lockedAt, task: null, text: 'spec re-locked; task states carried over where the task still exists' }] : [])] };
}

export function checkpoint(state: SpecState, task: string, update: { state: TaskState; note?: string; now: Date }): SpecState {
  if (!state.tasks[task]) throw new Error(`${state.spec} has no task ${task}`);
  if ((update.state === 'blocked' || update.state === 'deferred') && !update.note?.trim()) throw new Error(`a ${update.state} task needs a reason (--note)`);
  const at = update.now.toISOString();
  return { ...state, tasks: { ...state.tasks, [task]: { state: update.state, updatedAt: at, note: update.note?.trim() || null } }, log: [...state.log, { at, task, text: `${update.state}${update.note ? `: ${update.note.trim()}` : ''}` }] };
}

export interface ResumePoint {
  /** Tasks whose dependencies are done and that are not done themselves, in plan order. */
  next: string[];
  inProgress: string[];
  blocked: Array<{ task: string; note: string | null }>;
  deferred: Array<{ task: string; note: string | null }>;
  done: string[];
  /** Tasks that wait on a blocked or deferred task. */
  waiting: string[];
}

export function resumePoint(lock: SpecLock, state: SpecState): ResumePoint {
  const of = (id: string) => state.tasks[id]?.state ?? 'pending';
  const ordered = orderTasks(lock.tasks).ordered;
  const done = ordered.filter((task) => of(task.id) === 'done').map((task) => task.id);
  const doneSet = new Set(done);
  const stuck = new Set(ordered.filter((task) => ['blocked', 'deferred'].includes(of(task.id))).map((task) => task.id));
  const waiting: string[] = [];
  for (const task of ordered) if (!doneSet.has(task.id) && !stuck.has(task.id) && task.after.some((id) => stuck.has(id) || waiting.includes(id))) waiting.push(task.id);
  const ready = ordered.filter((task) => !doneSet.has(task.id) && !stuck.has(task.id) && !waiting.includes(task.id) && task.after.every((id) => doneSet.has(id)));
  const list = (kind: TaskState) => ordered.filter((task) => of(task.id) === kind).map((task) => ({ task: task.id, note: state.tasks[task.id]?.note ?? null }));
  return { next: ready.filter((task) => of(task.id) !== 'in-progress').map((task) => task.id), inProgress: ready.filter((task) => of(task.id) === 'in-progress').map((task) => task.id), blocked: list('blocked'), deferred: list('deferred'), done, waiting };
}

/** Role catalog ids, for schemas and adapters. */
export const ROLE_IDS = ROLES.map((role) => role.id);
