import { createHash } from 'node:crypto';
import type { GateStatus, ImpactReport, ProjectModule } from '../core/contracts';
import { detectProject } from '../core/project-detection';
import { buildProjectModel } from '../core/project-intelligence';
import {
  agentFileState,
  analyzeSpec,
  buildContextPackage,
  checkpoint,
  CONSTITUTION_PATH,
  contextDigest,
  draftConstitution,
  parseConstitution,
  parseSpec,
  planWork,
  rebaseState,
  resumePoint,
  specDigest,
  specProblems,
  type AgentFileState,
  type Constitution,
  type ContextFile,
  type ContextPackage,
  type ContextRelated,
  type ResumePoint,
  type SpecAnalysis,
  type SpecProblem,
  type SpecState,
  type TaskState,
  type WorkPlan,
} from '../core/spec';
import { agentRules } from '../adapters/common/spec-agent-files';
import type { HostId } from '../adapters/common/host-matrix';
import { readSpecState, specStatePath } from '../quality';
import { isRefusal, readProjectFile, writeProjectFile } from '../shared/project-fs';
import { runQualityGates } from './gates';
import { runImpact } from './impact';
import { ensureIgnoredDir, projectIdentity } from './run-files';
import { assertSpecId, lockContext, readLock } from './spec';
import { memoryForFiles } from './memory';
import { indexedRelatedFiles } from './repo-index';

/** Local state of the spec workflow; git-ignored like every other run artifact. */
export const SPEC_WORK_DIR = '.ai-agent-setup/spec';
const sha = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');
const write = (root: string, path: string, value: unknown) => writeProjectFile(root, path, `${JSON.stringify(value, null, 2)}\n`, 'spec', { createParents: true });
const specText = (root: string, id: string): string => {
  const text = readProjectFile(root, `specs/${assertSpecId(id)}/spec.md`)?.toString('utf8');
  if (text === undefined) throw new Error(`No specs/${id}/spec.md; create it with: spec specify "<request>" --id ${id}`);
  return text;
};

function readJson<T>(root: string, path: string): T | null {
  const raw = readProjectFile(root, path);
  if (!raw) return null;
  try {
    return JSON.parse(raw.toString('utf8')) as T;
  } catch {
    return null;
  }
}

/** The project constitution with its digest, or null when the project has none. */
export function readConstitution(root: string): { constitution: Constitution; sha256: string; problems: SpecProblem[] } | null {
  const raw = readProjectFile(root, CONSTITUTION_PATH);
  if (!raw) return null;
  return { ...parseConstitution(raw.toString('utf8')), sha256: sha(raw) };
}

/** `spec constitution`: a first constitution from what the project is. Never overwrites. */
export function writeConstitution(root: string): { path: string; principles: number } {
  if (readProjectFile(root, CONSTITUTION_PATH)) throw new Error(`${CONSTITUTION_PATH} already exists; edit it (keep the P-xxx ids stable)`);
  const profile = detectProject(root);
  const ui = profile.frameworks.some((name) => /react|vue|svelte|angular|next|nuxt|astro|flutter|expo|react-native/i.test(name));
  const text = draftConstitution(identityName(root), { languages: profile.languages, testRunners: profile.testRunners, ui });
  writeProjectFile(root, CONSTITUTION_PATH, text, 'spec', { createParents: true });
  return { path: CONSTITUTION_PATH, principles: parseConstitution(text).constitution.principles.length };
}

const identityName = (root: string) => projectIdentity(root).name;

export interface SpecAnalysisOutcome {
  analysis: SpecAnalysis;
  work: WorkPlan;
  problems: SpecProblem[];
}

/** `spec analyze`: readiness, contradictions, roles and the work plan of spec.md as it is now. */
export function analyzeProjectSpec(root: string, id: string): SpecAnalysisOutcome {
  const parsed = parseSpec(specText(root, id));
  const problems = [...parsed.problems, ...specProblems(parsed.spec, lockContext())];
  return { analysis: analyzeSpec(parsed.spec, problems), work: planWork(parsed.spec), problems };
}

/** Analysis findings as `spec check` warnings (the lock decision is unchanged: errors still come from specProblems). */
export function analysisWarnings(root: string, id: string): SpecProblem[] {
  const parsed = parseSpec(specText(root, id));
  return analyzeSpec(parsed.spec).findings.filter((finding) => finding.severity === 'warning');
}

export interface Discovery {
  schemaVersion: 'spec-discovery/v1';
  createdAt: string;
  commit: string | null;
  dirty: boolean;
  languages: string[];
  frameworks: string[];
  packageManagers: string[];
  testRunners: string[];
  linters: string[];
  ci: string[];
  workspaces: string[];
  files: number;
  truncated: boolean;
  modules: Array<Pick<ProjectModule, 'path' | 'files' | 'languages'>>;
  areas: string[];
  scripts: Record<string, string>;
  specs: string[];
  constitution: boolean;
}

/** `spec discover`: what the existing code is, from Project Detection and Project Intelligence. */
export function discover(root: string, now = new Date()): { discovery: Discovery; path: string } {
  const profile = detectProject(root);
  const model = buildProjectModel(root, profile);
  const identity = projectIdentity(root);
  const pkg = readJson<{ scripts?: Record<string, string> }>(root, 'package.json');
  const specs = model.paths.filter((path) => /^specs\/[^/]+\/spec\.md$/.test(path)).map((path) => path.split('/')[1]!);
  const discovery: Discovery = {
    schemaVersion: 'spec-discovery/v1',
    createdAt: now.toISOString(),
    commit: identity.commit,
    dirty: identity.dirty,
    languages: profile.languages,
    frameworks: profile.frameworks,
    packageManagers: profile.packageManagers,
    testRunners: profile.testRunners,
    linters: profile.linters,
    ci: profile.ci,
    workspaces: profile.workspaces ?? [],
    files: model.files,
    truncated: model.truncated,
    modules: model.modules.map((module) => ({ path: module.path, files: module.files, languages: module.languages })),
    areas: model.areas.map((area) => area.id),
    scripts: pkg?.scripts ?? {},
    specs,
    constitution: readProjectFile(root, CONSTITUTION_PATH) !== null,
  };
  ensureIgnoredDir(root, SPEC_WORK_DIR);
  const path = `${SPEC_WORK_DIR}/discovery.json`;
  write(root, path, discovery);
  return { discovery, path };
}

export interface Baseline {
  schemaVersion: 'spec-baseline/v1';
  createdAt: string;
  commit: string | null;
  dirty: boolean;
  runId: string;
  gates: Record<string, { status: GateStatus; reason: string | null }>;
}

/** `spec baseline`: gate results before a change, so a later FAIL can be told from one that was already there. */
export async function baseline(root: string, options: { gates?: string[]; now?: () => Date } = {}): Promise<{ baseline: Baseline; path: string; reportPath: string }> {
  const now = options.now ?? (() => new Date());
  const identity = projectIdentity(root);
  const outcome = await runQualityGates({ root, ...(options.gates?.length ? { gates: options.gates } : {}), now });
  const value: Baseline = {
    schemaVersion: 'spec-baseline/v1',
    createdAt: now().toISOString(),
    commit: identity.commit,
    dirty: identity.dirty,
    runId: outcome.report.runId,
    gates: Object.fromEntries(outcome.report.records.map((record) => [record.gate, { status: record.status, reason: record.reason }])),
  };
  ensureIgnoredDir(root, SPEC_WORK_DIR);
  const path = `${SPEC_WORK_DIR}/baseline.json`;
  write(root, path, value);
  return { baseline: value, path, reportPath: outcome.reportPath };
}

export function readBaseline(root: string): Baseline | null {
  const value = readJson<Baseline>(root, `${SPEC_WORK_DIR}/baseline.json`);
  return value?.schemaVersion === 'spec-baseline/v1' ? value : null;
}

/** `spec impact`: Impact Analysis of the files a change touches (explicit, since a ref, or uncommitted). */
export function specImpact(root: string, options: { files?: string[]; since?: string }): ImpactReport {
  return runImpact({ root, ...(options.files?.length ? { files: options.files } : {}), ...(options.since ? { since: options.since } : {}) }).impact;
}

const contextPath = (id: string, task: string) => `${SPEC_WORK_DIR}/context/${assertSpecId(id)}/${task.replace(/[^A-Za-z0-9-]/g, '')}.json`;

/** Size and digest of the files a task names; files that do not exist yet are listed as new. */
function taskFiles(root: string, files: string[]): ContextFile[] {
  return files.map((path) => {
    try {
      const content = readProjectFile(root, path);
      return { path, bytes: content?.length ?? 0, sha256: content ? sha(content) : null };
    } catch (error) {
      if (isRefusal(error)) return { path, bytes: 0, sha256: null };
      throw error;
    }
  });
}

/** Approved, trusted project memory whose scope matches the task's files. */
const taskMemory = (root: string, files: readonly string[]) => memoryForFiles(root, files).advice;

/** Files one import away from the task's files, when the project has a repository index. */
const taskRelated = (root: string, files: readonly string[]): ContextRelated[] => (indexedRelatedFiles(root, files) ?? []).map(({ path, relation }) => ({ path, relation }));

/** `spec context`: the minimal package for one task, stored with the digest of what it was built from. */
export function buildTaskContext(root: string, id: string, task: string, options: { budgetBytes?: number } = {}): { context: ContextPackage; path: string } {
  const lock = readLock(root, id);
  const spec = lock.tasks.find((item) => item.id === task);
  const constitution = readConstitution(root);
  const files = spec?.files ?? [];
  const context = buildContextPackage(lock, task, { constitution: constitution?.constitution ?? null, constitutionSha256: constitution?.sha256 ?? null, files: taskFiles(root, files), memory: taskMemory(root, files), related: taskRelated(root, files), ...(options.budgetBytes ? { budgetBytes: options.budgetBytes } : {}) });
  ensureIgnoredDir(root, SPEC_WORK_DIR);
  const path = contextPath(id, task);
  write(root, path, context);
  return { context, path };
}

/** A stored context package is stale when the lock, the constitution or one of its files changed. */
export function staleContexts(root: string, id: string): string[] {
  const lock = readLock(root, id);
  const constitution = readConstitution(root);
  return lock.tasks.flatMap((task) => {
    const stored = readJson<ContextPackage>(root, contextPath(id, task.id));
    if (!stored) return [];
    return stored.inputsSha256 === contextDigest(lock, constitution?.sha256 ?? null, taskFiles(root, task.files), taskMemory(root, task.files), taskRelated(root, task.files)) ? [] : [task.id];
  });
}

/** The task state, re-based on the current lock (tasks added or removed by a new `spec plan`). */
export function readTaskState(root: string, id: string): SpecState {
  return rebaseState(readSpecState(root, assertSpecId(id)), readLock(root, id));
}

const TASK_STATES: readonly TaskState[] = ['pending', 'in-progress', 'done', 'blocked', 'deferred'];

/** `spec checkpoint`: records a task state. A claim only: verify decides PASS. */
export function checkpointTask(root: string, id: string, task: string, state: string, note?: string, now = new Date()): SpecState {
  if (!TASK_STATES.includes(state as TaskState)) throw new Error(`state must be one of ${TASK_STATES.join(', ')}`);
  const next = checkpoint(readTaskState(root, id), task, { state: state as TaskState, ...(note ? { note } : {}), now });
  ensureIgnoredDir(root, '.ai-agent-setup/spec-state');
  write(root, specStatePath(id), next);
  return next;
}

export interface ResumeOutcome extends ResumePoint {
  spec: string;
  /** Tasks whose stored context package no longer matches its inputs: rebuild with spec context. */
  staleContexts: string[];
  /** spec.md changed after the lock: spec plan again before continuing. */
  staleLock: boolean;
}

/** `spec resume`: where to continue, and what must be refreshed first. */
export function resume(root: string, id: string): ResumeOutcome {
  const lock = readLock(root, id);
  const text = readProjectFile(root, `specs/${assertSpecId(id)}/spec.md`)?.toString('utf8') ?? null;
  return { spec: id, ...resumePoint(lock, readTaskState(root, id)), staleContexts: staleContexts(root, id), staleLock: text !== null && specDigest(text) !== lock.specSha256 };
}

export type WorkflowMode = 'greenfield' | 'brownfield' | 'change';
export interface WorkflowStep {
  step: string;
  command: string;
  done: boolean | null;
}

/** `spec workflow`: the steps of a mode with the command for each and, where measurable, whether it is done. */
export function workflow(root: string, mode: WorkflowMode, id?: string): WorkflowStep[] {
  const has = (path: string) => readProjectFile(root, path) !== null;
  const spec = id ? `specs/${assertSpecId(id)}` : null;
  const known = (path: string | null) => (path ? has(path) : null);
  const common: WorkflowStep[] = [
    { step: 'Specify the request', command: `spec specify "<request>" --id ${id ?? '<id>'}`, done: known(spec && `${spec}/spec.md`) },
    { step: 'Analyze readiness', command: `spec analyze ${id ?? '<id>'}`, done: null },
    { step: 'Lock and plan', command: `spec plan ${id ?? '<id>'}`, done: known(spec && `${spec}/spec.lock.json`) },
    { step: 'Implement task by task', command: `spec resume ${id ?? '<id>'} · spec context ${id ?? '<id>'} <task> · spec checkpoint ${id ?? '<id>'} <task> done`, done: null },
    { step: 'Verify through the gates', command: `spec verify ${id ?? '<id>'}`, done: null },
  ];
  if (mode === 'greenfield') return [{ step: 'Write the constitution', command: 'spec constitution', done: has(CONSTITUTION_PATH) }, ...common];
  if (mode === 'brownfield') return [{ step: 'Discover the existing code', command: 'spec discover', done: has(`${SPEC_WORK_DIR}/discovery.json`) }, { step: 'Record the gate baseline', command: 'spec baseline', done: has(`${SPEC_WORK_DIR}/baseline.json`) }, { step: 'Measure the impact', command: 'spec impact --files <paths>', done: null }, ...common];
  return [
    { step: 'Propose the change', command: `spec change propose ${id ?? '<spec>'} --id <change> "<why>" --files <paths>`, done: null },
    { step: 'Review the deltas', command: `spec change review ${id ?? '<spec>'} <change>`, done: null },
    { step: 'Apply (lock) the change', command: `spec change apply ${id ?? '<spec>'} <change>`, done: null },
    { step: 'Verify the change', command: `spec change verify ${id ?? '<spec>'} <change>`, done: null },
    { step: 'Archive into the living spec', command: `spec change archive ${id ?? '<spec>'} <change>`, done: null },
  ];
}

export interface AgentInstall {
  host: HostId;
  /** Null for a host with no rule format. */
  path: string | null;
  before: AgentFileState | null;
  action: 'written' | 'unchanged' | 'skipped' | 'unsupported';
  reason: string | null;
}

/** `spec agents`: writes the same instruction body for each host (by default Claude Code, Codex, Cursor and Windsurf). Hand-edited or foreign files are kept. */
export function installAgents(root: string, options: { hosts?: HostId[]; force?: boolean } = {}): AgentInstall[] {
  const { files, unsupported } = agentRules(undefined, options.hosts?.length ? options.hosts : undefined);
  const installed: AgentInstall[] = files.map((file) => {
    const before = agentFileState(readProjectFile(root, file.path)?.toString('utf8') ?? null);
    if (before === 'current') return { host: file.host, path: file.path, before, action: 'unchanged' as const, reason: null };
    if ((before === 'unmanaged' || before === 'edited') && !options.force) return { host: file.host, path: file.path, before, action: 'skipped' as const, reason: before === 'unmanaged' ? 'a file not written by this command is there; move it or use --force' : 'edited by hand since it was written; use --force to replace it' };
    writeProjectFile(root, file.path, file.content, 'spec', { createParents: true });
    return { host: file.host, path: file.path, before, action: 'written' as const, reason: null };
  });
  return [...installed, ...unsupported.map(({ host, fallback }) => ({ host, path: null, before: null, action: 'unsupported' as const, reason: `no rule format; instead ${fallback}` }))];
}
