import { readdirSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createProjectFile, makeProjectDirectories } from '../shared/project-fs';
import { safeProjectPath } from '../shared/project-path';

/** Where default test-report commands write, inside the checkout that runs them (git-ignored). */
export const REPORT_DIR = '.ai-agent-setup/reports';

/** Files at `relative`, newest first; each `*` matches within one path segment. */
export function matchFiles(root: string, relative: string): string[] {
  const absolute = isAbsolute(relative) ? relative : join(root, relative);
  if (!relative.includes('*')) {
    try {
      return statSync(absolute).isFile() ? [absolute] : [];
    } catch {
      return [];
    }
  }
  let candidates = [isAbsolute(relative) ? '/' : root];
  for (const segment of relative.split('/').filter(Boolean)) {
    const pattern = new RegExp(`^${segment.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);
    candidates = candidates.flatMap((dir) => {
      try {
        return readdirSync(dir)
          .filter((name) => pattern.test(name))
          .map((name) => join(dir, name));
      } catch {
        return [];
      }
    });
  }
  return candidates.filter((path) => statSync(path).isFile()).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
}

/** Creates the report folder with a `.gitignore`, so reports never show up as project changes. */
export function prepareReportDir(root: string): void {
  const ignore = `${REPORT_DIR}/.gitignore`;
  safeProjectPath(root, ignore);
  makeProjectDirectories(root, REPORT_DIR);
  try {
    createProjectFile(root, ignore, '# Test reports of ai-agent-setup gates: never committed.\n*\n');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}
