import { existsSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readProjectEntry, removeProjectFile, writeProjectFile } from '../shared/project-fs';
import { safeProjectPath } from '../shared/project-path';
import type { runCommand } from './execute';

type Exec = typeof runCommand;

const MINUTE = 60_000;

/** Branches tried, in order, when the configuration names no base. */
const DEFAULT_BASES = ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master'];

/** A git ref given in gates.json; anything else is rejected before it reaches a shell. */
export const GIT_REF = /^[A-Za-z0-9][A-Za-z0-9._/@^~-]*$/;

export interface BaseCommit {
  sha: string;
  /** The ref the base came from, for messages. */
  ref: string;
}

/** The commit the current work starts from: the merge base of HEAD and the base branch. */
export async function resolveBase(exec: Exec, root: string, configured?: string): Promise<BaseCommit | { error: string }> {
  for (const ref of configured ? [configured] : DEFAULT_BASES) {
    const outcome = await exec(`git merge-base HEAD ${ref}`, { cwd: root, timeoutMs: MINUTE });
    const sha = outcome.output.trim();
    if (outcome.exitCode === 0 && /^[0-9a-f]{40,64}$/.test(sha)) return { sha, ref };
  }
  if (configured) return { error: `cannot find the merge base of HEAD and ${configured}; is it fetched?` };
  return { error: `no base branch found (${DEFAULT_BASES.join(', ')}); set "base" for this gate in .ai-agent-setup/gates.json` };
}

export interface WorkingChanges {
  /** Files that exist in the working tree but differ from the base, or are new. */
  changed: string[];
  /** Files of the base that no longer exist. */
  deleted: string[];
}

/** What differs between the base commit and the working tree, untracked files included. */
export async function workingChanges(exec: Exec, root: string, sha: string): Promise<WorkingChanges | null> {
  const diff = await exec(`git diff --name-status --no-renames -z ${sha}`, { cwd: root, timeoutMs: MINUTE });
  const untracked = await exec('git ls-files --others --exclude-standard -z', { cwd: root, timeoutMs: MINUTE });
  if (diff.exitCode !== 0 || untracked.exitCode !== 0) return null;
  const fields = diff.output.split('\0').filter(Boolean);
  const changes: WorkingChanges = { changed: untracked.output.split('\0').filter(Boolean), deleted: [] };
  for (let index = 0; index + 1 < fields.length; index += 2) {
    (fields[index] === 'D' ? changes.deleted : changes.changed).push(fields[index + 1]!);
  }
  return changes;
}

/** Test sources by the usual conventions of each stack; inline tests (Rust `#[cfg(test)]`) are not separable. */
const TEST_FILE = [
  /(^|\/)(test|tests|__tests__|spec|specs|testing)\//i,
  /\.(test|spec)\.[cm]?[jt]sx?$/i,
  /_test\.(go|py|dart|exs?)$/,
  /(^|\/)test_[^/]+\.py$/,
  /_spec\.rb$/,
  /(Test|Tests|Spec)\.(java|kt|kts|cs|swift|php|scala|groovy)$/,
];

export function isTestFile(path: string): boolean {
  return TEST_FILE.some((pattern) => pattern.test(path));
}

/** Installed dependencies the checkout of the base shares with the project (never in git). */
const DEPENDENCY_DIRS = ['node_modules', '.venv', 'venv', 'vendor'];

/**
 * Runs `work` in a temporary checkout of `sha` (a detached git worktree outside the project) and
 * removes it afterwards. Dependency folders of the project are linked in, so the base runs with the
 * same installed packages.
 */
export async function inBaseCheckout<T>(exec: Exec, root: string, sha: string, work: (dir: string) => Promise<T>): Promise<T> {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'ai-agent-setup-base-')));
  const dir = join(parent, 'tree');
  const added = await exec(`git worktree add --detach "${dir}" ${sha}`, { cwd: root, timeoutMs: 5 * MINUTE });
  if (added.exitCode !== 0) {
    rmSync(parent, { recursive: true, force: true });
    throw new Error(`could not check out the base ${sha.slice(0, 12)}: ${added.output.trim().split('\n').pop() ?? 'git worktree add failed'}`);
  }
  try {
    for (const name of DEPENDENCY_DIRS) {
      const source = join(root, name);
      if (existsSync(source) && statSync(source).isDirectory() && !existsSync(join(dir, name))) symlinkSync(source, join(dir, name), 'junction');
    }
    return await work(dir);
  } finally {
    // Only the temporary checkout made above is removed; --force because it holds untracked reports.
    await exec(`git worktree remove --force "${dir}"`, { cwd: root, timeoutMs: MINUTE });
    rmSync(parent, { recursive: true, force: true });
    await exec('git worktree prune', { cwd: root, timeoutMs: MINUTE });
  }
}

/**
 * Puts the project's current version of the given test files into the base checkout. A base commit may
 * contain links: every path is checked first, and one that would leave the checkout refuses them all.
 */
export function applyTestFiles(root: string, dir: string, changes: WorkingChanges): string[] {
  const checked = (path: string) => (safeProjectPath(dir, path), path);
  const changed = changes.changed.filter(isTestFile).map(checked);
  const deleted = changes.deleted.filter(isTestFile).map(checked);
  for (const path of changed) {
    const file = readProjectEntry(root, path);
    if (file === null) throw new Error(`Cannot copy ${JSON.stringify(path)} into the base checkout: it is not a readable file`);
    writeProjectFile(dir, path, file.content, 'base', { mode: file.mode, createParents: true });
  }
  for (const path of deleted) removeProjectFile(dir, path);
  return [...changed, ...deleted];
}
