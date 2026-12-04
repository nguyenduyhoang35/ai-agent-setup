import { randomBytes } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { isGitDir, segmentsOf } from './project-path';

/**
 * File operations in a project that another process writing in the project cannot redirect out of
 * it. A path that was checked and then used again can meanwhile lead somewhere else, so these never
 * use a project path twice: they enter its directories one at a time (chdir), check where the process
 * really is after each step, and then act on the last name only, relative to the directory they hold.
 */

const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NON_BLOCKING = constants.O_NONBLOCK ?? 0;
const MISSING = new Set(['ENOENT', 'ENOTDIR']);

const REFUSED = 'E_PROJECT_REFUSED';

const refuse = (path: string, why: string) => Object.assign(new Error(`Refusing ${JSON.stringify(path)}: ${why}. Nothing there was touched`), { code: REFUSED });

/** True for the errors these operations raise when they refuse a path (never for a missing file). */
export const isRefusal = (error: unknown): boolean => errorCode(error) === REFUSED;

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException | null)?.code ?? '';
}

/** Location of `target` relative to the project; null when it is outside it or in .git. */
function insidePath(realRoot: string, target: string): string | null {
  const path = relative(realRoot, target);
  const segments = path === '' ? [] : path.split(sep);
  return isAbsolute(path) || segments[0] === '..' || segments.some(isGitDir) ? null : segments.join('/');
}

/**
 * Runs `action` with the process inside directory `dir` of the project, entered one segment at a
 * time and checked after each one. With `create`, missing directories are made on the way; their
 * paths are returned, shallowest first. The previous working directory is always restored.
 */
function inDirectory<T>(root: string, path: string, dir: readonly string[], create: boolean, action: (realRoot: string) => T): { value: T; created: string[] } {
  if (!isMainThread) throw new Error('ai-agent-setup changes project files only from the main thread');
  const absoluteRoot = resolve(root);
  const previous = process.cwd();
  const created: string[] = [];
  try {
    process.chdir(absoluteRoot);
    const realRoot = realpathSync.native('.');
    for (const [index, segment] of dir.entries()) {
      if (create) {
        try {
          mkdirSync(segment);
          created.push(dir.slice(0, index + 1).join('/'));
        } catch (error) {
          if (errorCode(error) !== 'EEXIST') throw error;
        }
      }
      process.chdir(segment);
      if (insidePath(realRoot, realpathSync.native('.')) === null) {
        throw refuse(path, `${JSON.stringify(dir.slice(0, index + 1).join('/'))} leads outside the project (or into .git); it may have been replaced while the toolkit ran`);
      }
    }
    return { value: action(realRoot), created };
  } finally {
    process.chdir(previous);
  }
}

function split(path: string): { dir: string[]; name: string } {
  const segments = segmentsOf(path);
  return { dir: segments.slice(0, -1), name: segments.at(-1)! };
}

type Read = { content: Buffer; mode: number } | { link: string } | null;

/** Reads `name` in the directory held: never through a link and never blocking on a pipe. */
function readHere(path: string, name: string, realRoot: string): Read {
  const stat = lstatSync(name, { throwIfNoEntry: false });
  if (!stat) return null;
  if (stat.isSymbolicLink()) {
    let target: string;
    try {
      target = realpathSync.native(name);
    } catch {
      return null;
    }
    const link = insidePath(realRoot, target);
    if (link === null) throw refuse(path, 'it is a link that leads outside the project (or into .git)');
    return { link };
  }
  let fd: number;
  try {
    fd = openSync(name, constants.O_RDONLY | NO_FOLLOW | NON_BLOCKING);
  } catch (error) {
    if (MISSING.has(errorCode(error))) return null;
    if (errorCode(error) === 'ELOOP') throw refuse(path, 'it was replaced by a link while the toolkit read it');
    throw error;
  }
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) return null;
    // The other names of a hard link can be anywhere, outside the project too: fail closed.
    if (opened.nlink > 1) throw refuse(path, `it has ${opened.nlink} hard links and may be a file from outside the project; make it a separate copy`);
    return { content: readFileSync(fd), mode: opened.mode & 0o7777 };
  } finally {
    closeSync(fd);
  }
}

function readOnce(root: string, path: string, at: string): Read {
  const { dir, name } = split(at);
  try {
    return inDirectory(root, path, dir, false, (realRoot) => readHere(path, name, realRoot)).value;
  } catch (error) {
    if (MISSING.has(errorCode(error))) return null;
    throw error;
  }
}

/**
 * Content and permissions of a project file; null when it does not exist or is not a regular file.
 * A link is followed once, to where it fully resolves, and only while that stays in the project.
 */
export function readProjectEntry(root: string, path: string): { content: Buffer; mode: number } | null {
  const read = readOnce(root, path, path);
  if (read === null || !('link' in read)) return read;
  if (read.link === '') return null;
  const target = readOnce(root, path, read.link);
  if (target !== null && 'link' in target) throw refuse(path, 'its link was changed while the toolkit read it');
  return target;
}

/** Content of a project file; null when it does not exist or is not a regular file. Links are followed while they stay inside. */
export function readProjectFile(root: string, path: string): Buffer | null {
  return readProjectEntry(root, path)?.content ?? null;
}

/** Creates the missing directories of `dir`; returns the ones created, shallowest first. */
export function makeProjectDirectories(root: string, dir: string): string[] {
  return inDirectory(root, dir, segmentsOf(dir), true, () => undefined).created;
}

/**
 * Puts a file in place through a temporary one and a rename, both in the directory held, so it is
 * never half-written and a link at its name is replaced, not written through. The temporary name
 * cannot be guessed and is created exclusively. `mode`, when given, is set exactly (no umask); else a
 * file that is replaced keeps its permissions, so its content never becomes readable by more people.
 */
export function writeProjectFile(
  root: string,
  path: string,
  content: string | Buffer,
  tag: string,
  { mode, createParents = false }: { mode?: number; createParents?: boolean } = {},
): string[] {
  const { dir, name } = split(path);
  return inDirectory(root, path, dir, createParents, () => {
    const replaced = lstatSync(name, { throwIfNoEntry: false });
    const keptMode = mode ?? (replaced?.isFile() ? replaced.mode & 0o7777 : undefined);
    const temporary = `${name}.ai-agent-setup.tmp-${tag}-${randomBytes(8).toString('hex')}`;
    try {
      const fd = openSync(temporary, 'wx', keptMode === undefined ? 0o666 : 0o600);
      try {
        writeFileSync(fd, content);
        if (keptMode !== undefined) fchmodSync(fd, keptMode);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, name);
    } finally {
      rmSync(temporary, { force: true });
    }
  }).created;
}

/** Deletes a project file (a link is deleted, not followed); false when there was nothing to delete. */
export function removeProjectFile(root: string, path: string): boolean {
  const { dir, name } = split(path);
  try {
    return inDirectory(root, path, dir, false, () => {
      if (!lstatSync(name, { throwIfNoEntry: false })) return false;
      unlinkSync(name);
      return true;
    }).value;
  } catch (error) {
    if (MISSING.has(errorCode(error))) return false;
    throw error;
  }
}

/** Deletes a project directory when it is a real, empty directory; false otherwise. */
export function removeEmptyProjectDirectory(root: string, path: string): boolean {
  const { dir, name } = split(path);
  try {
    return inDirectory(root, path, dir, false, () => {
      const stat = lstatSync(name, { throwIfNoEntry: false });
      if (!stat?.isDirectory() || readdirSync(name).length > 0) return false;
      rmdirSync(name);
      return true;
    }).value;
  } catch (error) {
    if (MISSING.has(errorCode(error)) || errorCode(error) === 'ENOTEMPTY') return false;
    throw error;
  }
}

/** Names in a project directory; empty when it does not exist. */
export function listProjectDirectory(root: string, path: string): string[] {
  try {
    return inDirectory(root, path, segmentsOf(path), false, () => readdirSync('.')).value;
  } catch (error) {
    if (MISSING.has(errorCode(error))) return [];
    throw error;
  }
}

/** Appends to a project file, creating it when missing; refuses a link at its name. */
export function appendProjectFile(root: string, path: string, content: string): void {
  const { dir, name } = split(path);
  inDirectory(root, path, dir, false, () => {
    let fd: number;
    try {
      fd = openSync(name, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | NO_FOLLOW, 0o666);
    } catch (error) {
      if (errorCode(error) === 'ELOOP') throw refuse(path, 'it is a link; the toolkit appends only to its own files');
      throw error;
    }
    try {
      writeFileSync(fd, content);
    } finally {
      closeSync(fd);
    }
  });
}

/** Creates a project file that must not exist yet (a link at its name counts) and returns it open for appending. */
export function openNewProjectFile(root: string, path: string): number {
  const { dir, name } = split(path);
  return inDirectory(root, path, dir, false, () => openSync(name, 'ax')).value;
}

/** Creates a project file with `content`; fails (EEXIST) when anything, a link included, is at its name. */
export function createProjectFile(root: string, path: string, content: string): void {
  const fd = openNewProjectFile(root, path);
  try {
    writeFileSync(fd, content);
  } finally {
    closeSync(fd);
  }
}
