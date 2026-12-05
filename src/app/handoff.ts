import { spawnSync } from 'node:child_process';
import type { MemoryAdvice } from '../core/memory';
import { lockedSpecs } from '../quality/spec-locks';
import { listProjectDirectory, readProjectFile, writeProjectFile } from '../shared/project-fs';
import { memoryForFiles, type Trust } from './memory';
import { ensureIgnoredDir, RUNS_DIR } from './run-files';
import { computeRunResult } from './runs';
import { readTaskState, resume, type ResumeOutcome } from './spec-intel';

/** Session notes for the next person or agent; local, never committed by default. */
export const HANDOFF_DIR = '.ai-agent-setup/handoff';
const RECENT_RUNS = 5;
const MAX_CHANGED = 200;

/** A spec's resume point with the notes of its tasks in progress. */
export type SpecStanding = ResumeOutcome & { notes: Record<string, string> };

export interface Handoff {
  schemaVersion: 'handoff/v1';
  generatedAt: string;
  message: string | null;
  project: { commit: string | null; branch: string | null; changed: string[]; changedTruncated: boolean };
  /** Where each locked spec stands, from its checkpoints (claims; verify decides PASS). */
  specs: Array<SpecStanding | { spec: string; error: string }>;
  runs: Array<{ runId: string; status: string; reason: string; integrity: string }>;
  /** Approved memory for the changed files; entries that could not be trusted are listed, not used. */
  memory: { advice: MemoryAdvice[]; excluded: Array<{ id: string; trust: Trust; detail: string }> };
  next: string[];
}

const git = (root: string, args: string[]) => {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
};

/** Changed and untracked files (not ignored), as git reports them. */
function changedFiles(root: string): string[] {
  const listed = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: root, encoding: 'utf8' });
  if (listed.status !== 0) return [];
  const entries = listed.stdout.split('\0').filter(Boolean);
  const files: string[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    files.push(entry.slice(3));
    // A rename is followed by its old name.
    if (entry[0] === 'R' || entry[0] === 'C') index += 1;
  }
  return [...new Set(files)].sort();
}

function recentRuns(root: string): Handoff['runs'] {
  const ids = listProjectDirectory(root, RUNS_DIR).filter((name) => name.startsWith('run-')).sort().reverse().slice(0, RECENT_RUNS);
  return ids.map((runId) => {
    try {
      const result = computeRunResult(root, runId);
      return { runId, status: result.status, reason: result.reason, integrity: result.integrity.status };
    } catch (error) {
      return { runId, status: 'UNREADABLE', reason: (error as Error).message, integrity: 'UNKNOWN' };
    }
  });
}

function nextSteps(handoff: Omit<Handoff, 'next'>): string[] {
  const steps: string[] = [];
  for (const spec of handoff.specs) {
    if ('error' in spec) {
      steps.push(`${spec.spec}: ${spec.error}`);
      continue;
    }
    if (spec.staleLock) steps.push(`${spec.spec}: spec.md changed after the lock; run spec plan ${spec.spec} first`);
    if (spec.staleContexts.length) steps.push(`${spec.spec}: rebuild context for ${spec.staleContexts.join(', ')} (spec context)`);
    for (const task of spec.inProgress) steps.push(`${spec.spec}: continue ${task}${spec.notes[task] ? ` (${spec.notes[task]})` : ''}`);
    for (const task of spec.next) steps.push(`${spec.spec}: start ${task}`);
    for (const item of spec.blocked) steps.push(`${spec.spec}: ${item.task} is blocked${item.note ? ` (${item.note})` : ''}`);
  }
  for (const run of handoff.runs.filter((item) => !['SUCCEEDED', 'CANCELLED'].includes(item.status))) steps.push(`run ${run.runId}: ${run.status} (${run.reason}); see run status ${run.runId}`);
  for (const item of handoff.memory.excluded) steps.push(`memory ${item.id} not used: ${item.detail}`);
  return steps;
}

export function buildHandoff(root: string, options: { message?: string; now?: Date } = {}): Handoff {
  const changed = changedFiles(root);
  const specs = lockedSpecs(root).specs.map(({ id }): Handoff['specs'][number] => {
    try {
      const standing = resume(root, id);
      const tasks = readTaskState(root, id).tasks;
      const notes = Object.fromEntries(standing.inProgress.flatMap((task) => (tasks[task]?.note ? [[task, tasks[task].note]] : [])));
      return { ...standing, notes };
    } catch (error) {
      return { spec: id, error: (error as Error).message };
    }
  });
  const base: Omit<Handoff, 'next'> = {
    schemaVersion: 'handoff/v1',
    generatedAt: (options.now ?? new Date()).toISOString(),
    message: options.message?.trim() || null,
    project: { commit: git(root, ['rev-parse', 'HEAD']), branch: git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']), changed: changed.slice(0, MAX_CHANGED), changedTruncated: changed.length > MAX_CHANGED },
    specs,
    runs: recentRuns(root),
    memory: memoryForFiles(root, changed),
  };
  return { ...base, next: nextSteps(base) };
}

export function renderHandoff(handoff: Handoff): string {
  const lines = [
    `# Handoff ${handoff.generatedAt}`,
    '',
    ...(handoff.message ? [handoff.message, ''] : []),
    `- Branch ${handoff.project.branch ?? 'none'}, commit ${handoff.project.commit?.slice(0, 12) ?? 'none'}; ${handoff.project.changed.length}${handoff.project.changedTruncated ? '+' : ''} changed file(s)`,
    '',
    '## Next',
    ...(handoff.next.length ? handoff.next.map((step) => `- ${step}`) : ['- nothing recorded']),
    '',
    '## Specs (checkpoints are claims; verify decides PASS)',
    ...(handoff.specs.length
      ? handoff.specs.map((spec) => ('error' in spec ? `- ${spec.spec}: ${spec.error}` : `- ${spec.spec}: done ${spec.done.join(', ') || 'none'}; in progress ${spec.inProgress.join(', ') || 'none'}; next ${spec.next.join(', ') || 'none'}`))
      : ['- no locked spec']),
    '',
    '## Recent runs',
    ...(handoff.runs.length ? handoff.runs.map((run) => `- ${run.runId}: ${run.status}, integrity ${run.integrity}`) : ['- none']),
    '',
    '## Memory for the changed files (advice, approved by a person)',
    ...(handoff.memory.advice.length ? handoff.memory.advice.map((item) => `- ${item.id} v${item.version} (${item.confidence ?? 'no'} confidence): ${item.text}`) : ['- none']),
    '',
    '## Changed files',
    ...(handoff.project.changed.length ? handoff.project.changed.map((file) => `- ${file}`) : ['- none']),
  ];
  return `${lines.join('\n')}\n`;
}

const stamp = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/** `handoff write`: the handoff as JSON and Markdown under HANDOFF_DIR. */
export function writeHandoff(root: string, options: { message?: string; now?: Date } = {}): { handoff: Handoff; files: string[] } {
  const handoff = buildHandoff(root, options);
  ensureIgnoredDir(root, HANDOFF_DIR);
  const base = `${HANDOFF_DIR}/${stamp(handoff.generatedAt)}`;
  writeProjectFile(root, `${base}.json`, `${JSON.stringify(handoff, null, 2)}\n`, 'handoff');
  writeProjectFile(root, `${base}.md`, renderHandoff(handoff), 'handoff');
  return { handoff, files: [`${base}.json`, `${base}.md`] };
}

/** The newest handoff written in this project, or null. */
export function readLatestHandoff(root: string): Handoff | null {
  const latest = listProjectDirectory(root, HANDOFF_DIR).filter((name) => name.endsWith('.json')).sort().at(-1);
  if (!latest) return null;
  return JSON.parse(readProjectFile(root, `${HANDOFF_DIR}/${latest}`)!.toString('utf8')) as Handoff;
}
