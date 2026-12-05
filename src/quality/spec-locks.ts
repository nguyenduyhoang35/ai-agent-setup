import { readLockJson, type SpecLock } from '../core/spec';
import { isRefusal, listProjectDirectory, readProjectFile } from '../shared/project-fs';

export const SPECS_DIR = 'specs';
/** Copies of the locks `spec plan` wrote, where a sandboxed agent cannot write: they are the authority. */
export const LOCK_COPIES_DIR = '.ai-agent-setup/spec-locks';

export interface LockedSpec {
  id: string;
  lock: SpecLock;
  text: string | null;
  /** Why the project lock cannot be trusted (missing, or different from the authority copy). */
  mismatch: string | null;
}

/** Names in a project directory; a refused path lists as empty, any other failure is raised. */
export function listing(root: string, dir: string): string[] {
  try {
    return listProjectDirectory(root, dir);
  } catch (error) {
    if (isRefusal(error)) return [];
    throw error;
  }
}

const text = (root: string, path: string): string | null => readProjectFile(root, path)?.toString('utf8') ?? null;

function parsed(root: string, path: string, id: string): { raw: string | null; lock: SpecLock | null } {
  const raw = text(root, path);
  if (raw === null) return { raw, lock: null };
  try {
    return { raw, lock: readLockJson(JSON.parse(raw), id) };
  } catch {
    return { raw, lock: null };
  }
}

/**
 * Every locked spec. The copy kept under .ai-agent-setup is the authority; a project lock that differs
 * from it byte for byte, or is gone, is reported (the spec was changed after `spec plan`, for example
 * by an agent). Unreadable locks are named in `bad`, not skipped.
 */
export function lockedSpecs(root: string): { specs: LockedSpec[]; bad: string[] } {
  const copies = listing(root, LOCK_COPIES_DIR).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -'.json'.length));
  const ids = [...new Set([...listing(root, SPECS_DIR), ...copies])].sort();
  const specs: LockedSpec[] = [];
  const bad: string[] = [];
  for (const id of ids) {
    const projectPath = `${SPECS_DIR}/${id}/spec.lock.json`;
    const copyPath = `${LOCK_COPIES_DIR}/${id}.json`;
    const project = parsed(root, projectPath, id);
    const copy = copies.includes(id) ? parsed(root, copyPath, id) : null;
    if (copy && !copy.lock) bad.push(copyPath);
    else if (!copy && project.raw !== null && !project.lock) bad.push(projectPath);
    const lock = copy?.lock ?? project.lock;
    if (!lock) continue;
    const mismatch = copy && project.raw !== copy.raw ? `${projectPath} ${project.raw === null ? 'is missing' : 'differs from the copy kept'} in ${LOCK_COPIES_DIR} by spec plan; run spec plan again if the change is intended` : null;
    specs.push({ id, lock, text: text(root, `${SPECS_DIR}/${id}/spec.md`), mismatch });
  }
  return { specs, bad };
}
