import { chmodSync, linkSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runSetup } from '../../src/app/setup';
import { rollback } from '../../src/installer';
import { readProjectEntry, readProjectFile, writeProjectFile } from '../../src/shared/project-fs';
import { snapshotTree, writeTree } from '../helpers/fs-tree';
import { REPO_ROOT } from '../helpers/v1-cli';

/**
 * A file the toolkit reads may be a hard link to a file outside the project (a link that path checks
 * cannot see), and a file it replaces may be private. Its content must never end up in a file that
 * more people can read than before.
 */
const DIST = join(REPO_ROOT, 'dist');
const now = () => new Date('2026-12-04T09:00:00Z');
const SECRET = 'SECRET-OUTSIDE-0600\n';
const posixOnly = describe.skipIf(process.platform === 'win32');

function sandbox(project: Record<string, string> = {}) {
  const files: Record<string, string> = { 'outside/secret.txt': SECRET, 'project/README.md': '# App\n' };
  for (const [path, content] of Object.entries(project)) files[`project/${path}`] = content;
  const base = writeTree(files, 'hardlink-');
  chmodSync(join(base, 'outside', 'secret.txt'), 0o600);
  return { base, root: join(base, 'project'), outside: join(base, 'outside') };
}

const mode = (path: string) => statSync(path).mode & 0o777;

/** Every regular file under `dir` that contains `text`, with its permissions. */
function filesContaining(dir: string, text: string): Array<{ path: string; mode: number }> {
  const found: Array<{ path: string; mode: number }> = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && readFileSync(full, 'utf8').includes(text)) found.push({ path: relative(dir, full), mode: mode(full) });
    }
  };
  walk(dir);
  return found;
}

posixOnly('hard links', () => {
  it('should refuse to read a project file that is a hard link to a file outside', () => {
    const { root, outside } = sandbox();
    linkSync(join(outside, 'secret.txt'), join(root, 'notes.md'));

    expect(() => readProjectFile(root, 'notes.md')).toThrow(/hard link/);
    expect(() => readProjectEntry(root, 'notes.md')).toThrow(/Nothing there was touched/);
  });

  it('should also refuse a file hard-linked to another file of the project (its other name may be anywhere)', () => {
    const { root } = sandbox({ 'a.md': 'a\n' });
    linkSync(join(root, 'a.md'), join(root, 'b.md'));

    expect(() => readProjectFile(root, 'b.md')).toThrow(/hard link/);
  });

  it('should refuse setup, writing nothing and copying nothing, when a file it merges is a hard link to a private file outside', () => {
    const { base, root, outside } = sandbox({ '.claude/settings.json': '{}\n' });
    linkSync(join(outside, 'secret.txt'), join(root, '.claude', 'CLAUDE.md'));
    const before = snapshotTree(base);

    expect(() => runSetup({ root, adapters: ['claude-code'], distDir: DIST, now })).toThrow(/hard link/);
    expect(snapshotTree(base)).toEqual(before);
    expect(filesContaining(root, SECRET.trim())).toEqual([{ path: '.claude/CLAUDE.md', mode: 0o600 }]);
  });
});

posixOnly('permissions of a file the toolkit replaces', () => {
  it.each([0o600, 0o640, 0o644, 0o755])('should keep mode %o when it replaces a file without a mode given', (original) => {
    const { root } = sandbox({ 'doc.md': 'old\n' });
    chmodSync(join(root, 'doc.md'), original);

    writeProjectFile(root, 'doc.md', 'new\n', 'tag');

    expect(readFileSync(join(root, 'doc.md'), 'utf8')).toBe('new\n');
    expect(mode(join(root, 'doc.md'))).toBe(original);
  });

  it('should still apply an explicit mode exactly, and give a new file the default permissions', () => {
    const { root } = sandbox({ 'doc.md': 'old\n' });
    chmodSync(join(root, 'doc.md'), 0o600);

    writeProjectFile(root, 'doc.md', 'new\n', 'tag', { mode: 0o640 });
    writeProjectFile(root, 'fresh.md', 'new\n', 'tag');
    writeFileSync(join(root, 'reference.md'), 'x');

    expect(mode(join(root, 'doc.md'))).toBe(0o640);
    expect(mode(join(root, 'fresh.md'))).toBe(mode(join(root, 'reference.md')));
  });

  it('should keep a private CLAUDE.md private when setup merges into it, and rollback should restore it as it was', () => {
    const { root } = sandbox({ '.claude/CLAUDE.md': '# Mine\nprivate notes\n' });
    chmodSync(join(root, '.claude', 'CLAUDE.md'), 0o600);

    runSetup({ root, adapters: ['claude-code'], distDir: DIST, now });

    expect(readFileSync(join(root, '.claude', 'CLAUDE.md'), 'utf8')).toContain('private notes');
    expect(filesContaining(root, 'private notes').every((file) => file.mode === 0o600)).toBe(true);

    rollback(root);

    expect(readFileSync(join(root, '.claude', 'CLAUDE.md'), 'utf8')).toBe('# Mine\nprivate notes\n');
    expect(mode(join(root, '.claude', 'CLAUDE.md'))).toBe(0o600);
  });

  it('should keep a private settings.json private after a backup-overwrite setup', () => {
    const { root } = sandbox({ '.claude/settings.json': '{"permissions":{"allow":["Bash(ls)"]},"token":"private"}\n' });
    chmodSync(join(root, '.claude', 'settings.json'), 0o600);

    runSetup({ root, adapters: ['claude-code'], distDir: DIST, now, conflictStrategy: 'backup-overwrite' });

    expect(filesContaining(root, '"private"').every((file) => file.mode === 0o600)).toBe(true);
  });
});
