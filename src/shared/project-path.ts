import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { realPathLoose } from './key-location';

/** `.git` in the spellings file systems accept for it: any case, NTFS short name, trailing dots or stream. */
const GIT_DIR = /^(?:\.git|git~\d+)[. ]*(?::.*)?$/i;
/** Characters HFS+ leaves out when it compares names (the list git uses), so `.g<U+200C>it` opens `.git` there. */
const HFS_IGNORED = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;
const DRIVE = /^[A-Za-z]:/;
/** `.`, `..` and the spellings of them Windows accepts (trailing dots and spaces are dropped there). */
const DOTS = /^[. ]*$/;

export const isGitDir = (segment: string) => GIT_DIR.test(segment.replace(HFS_IGNORED, ''));

/** Segments of a plain relative project path; throws for anything else (absolute, `..`, `.git`). */
export function segmentsOf(path: string): string[] {
  const refuse = (why: string): never => {
    throw new Error(`Refusing ${JSON.stringify(path)}: ${why}`);
  };
  if (path === '' || path.includes('\0')) return refuse('not a valid project path (nothing outside the project may be touched)');
  const segments = path.split(/[\\/]/);
  if (DRIVE.test(path) || segments.some((segment) => DOTS.test(segment))) {
    return refuse('it could point outside the project; expected a plain relative path');
  }
  if (segments.some(isGitDir)) return refuse('it is inside .git, which the toolkit never writes; that counts as outside the project');
  return segments;
}

/** Real location of a link, or null when it must not be followed (it dangles, leaves `realRoot`, or enters .git). */
function followInside(realRoot: string, link: string): string | null {
  let target: string;
  try {
    target = realpathSync.native(link);
  } catch {
    return null;
  }
  const path = relative(realRoot, target);
  const segments = path.split(sep);
  return isAbsolute(path) || segments[0] === '..' || segments.some(isGitDir) ? null : target;
}

/**
 * Absolute location of `path` in the project, for writing, deleting or restoring. Throws when the path
 * is not a plain relative one, or when a symlink on the way (the last segment included) leads outside
 * the project. Segments that do not exist yet are fine; links that stay inside the project are followed.
 */
export function safeProjectPath(root: string, path: string): string {
  const segments = segmentsOf(path);
  const realRoot = realPathLoose(root);
  let current = realRoot;
  for (const [index, segment] of segments.entries()) {
    const next = join(current, segment);
    const stat = lstatSync(next, { throwIfNoEntry: false });
    if (!stat) break;
    if (!stat.isSymbolicLink()) {
      current = next;
      continue;
    }
    const target = followInside(realRoot, next);
    if (target === null) {
      const link = segments.slice(0, index + 1).join('/');
      throw new Error(
        `Refusing ${JSON.stringify(path)}: ${JSON.stringify(link)} is a link that leads outside the project (or into .git, or nowhere). Replace the link with a real file or directory, then run again`,
      );
    }
    current = target;
  }
  return join(root, ...segments);
}
