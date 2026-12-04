import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';

/** Creates a temporary directory containing `files` (relative path → content). */
export function writeTree(files: Record<string, string>, prefix = 'tree-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const IGNORED = ['.git', '.ai-agent-setup/backups', '.ai-agent-setup/transactions'];

/** Path → sha256 of every file, ignoring git data and the installer's history directories. */
export function hashTree(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const path = relative(root, full).split(sep).join('/');
      if (IGNORED.some((ignored) => path === ignored || path.startsWith(`${ignored}/`))) continue;
      if (entry.isDirectory()) walk(full);
      else result[path] = createHash('sha256').update(readFileSync(full)).digest('hex');
    }
  };
  walk(root);
  return result;
}

/** Everything under `dir`, links not followed: kind, permissions and content (or link target) per path. */
export function snapshotTree(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const full = join(current, name);
      const path = relative(dir, full).split(sep).join('/');
      const stat = lstatSync(full);
      const mode = (stat.mode & 0o777).toString(8);
      if (stat.isSymbolicLink()) result[path] = `link ${readlinkSync(full)}`;
      else if (stat.isDirectory()) {
        result[path] = `dir ${mode}`;
        walk(full);
      } else result[path] = `file ${mode} ${createHash('sha256').update(readFileSync(full)).digest('hex')}`;
    }
  };
  walk(dir);
  return result;
}
