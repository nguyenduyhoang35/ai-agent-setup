import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { STATE_DIR } from '../installer';
import { appendProjectFile, createProjectFile, makeProjectDirectories, writeProjectFile } from '../shared/project-fs';
import { safeProjectPath } from '../shared/project-path';

/** Local-first run artifacts (ADR-009). Each directory carries its own `.gitignore` of `*`. */
export const RUNS_DIR = `${STATE_DIR}/runs`;
export const GATES_DIR = `${STATE_DIR}/gates`;
const RUN_ID = /^run-[0-9TZ]+-[0-9a-f]{6}$/;

export function newRunId(date: Date): string {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `run-${stamp}-${randomBytes(3).toString('hex')}`;
}

export function assertRunId(id: string): string {
  if (!RUN_ID.test(id)) throw new Error(`Invalid run id "${id}"`);
  return id;
}

/** Creates a state directory that Git ignores even when the project's .gitignore does not. */
export function ensureIgnoredDir(root: string, relative: string): string {
  safeProjectPath(root, `${relative}/.gitignore`);
  makeProjectDirectories(root, relative);
  try {
    createProjectFile(root, `${relative}/.gitignore`, '# Local run artifacts (ai-agent-setup): never committed by default.\n*\n');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return join(root, relative);
}

/** A file or directory of a run, refused when a link would take it outside the project. */
export function runFile(root: string, runId: string, path: string): string {
  return safeProjectPath(root, `${RUNS_DIR}/${assertRunId(runId)}/${path}`);
}

export function runDir(root: string, runId: string): string {
  ensureIgnoredDir(root, RUNS_DIR);
  makeDirs(root, runFile(root, runId, 'evidence'));
  return join(root, RUNS_DIR, runId);
}

export function sha256(content: string | Buffer): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`;
}

/** A git command's trimmed output in the project, or null when it fails. */
export function git(root: string, args: string[]): string | null {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  return result.error || result.status !== 0 ? null : result.stdout.trim();
}

/** Project name (package.json name or directory) and the current commit, if any. */
export function projectIdentity(root: string): { name: string; commit: string | null; dirty: boolean } {
  let name = basename(root);
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: unknown };
    if (typeof pkg.name === 'string' && pkg.name) name = pkg.name;
  } catch {
    // No package.json: keep the directory name.
  }
  const commit = git(root, ['rev-parse', 'HEAD']);
  const status = commit ? git(root, ['status', '--porcelain']) : null;
  return { name, commit, dirty: Boolean(status) };
}

/** Project-relative path with forward slashes, as stored in records. */
export function projectPath(root: string, file: string): string {
  return relative(root, file).split('\\').join('/');
}

/**
 * Reads a JSON Lines file; a missing file is an empty list. A line that is not valid JSON (for
 * example a torn concurrent append) is skipped and reported by its 1-based number.
 */
export function readJsonLines<T>(file: string): { items: T[]; badLines: number[] } {
  const result: { items: T[]; badLines: number[] } = { items: [], badLines: [] };
  if (!existsSync(file)) return result;
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (!line.trim()) return;
      try {
        result.items.push(JSON.parse(line) as T);
      } catch {
        result.badLines.push(index + 1);
      }
    });
  return result;
}

/*
 * Writers for files made by `runFile` or `safeProjectPath`: they act through the project directory
 * held (see project-fs), so a directory replaced by a link in the meantime is not followed out.
 */

export function writeText(root: string, file: string, text: string): void {
  writeProjectFile(root, projectPath(root, file), text, 'record');
}

export function writeJson(root: string, file: string, value: unknown): void {
  writeText(root, file, `${JSON.stringify(value, null, 2)}\n`);
}

export function appendText(root: string, file: string, text: string): void {
  appendProjectFile(root, projectPath(root, file), text);
}

export function makeDirs(root: string, dir: string): void {
  makeProjectDirectories(root, projectPath(root, dir));
}
