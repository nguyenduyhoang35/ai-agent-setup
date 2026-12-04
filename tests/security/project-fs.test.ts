import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listProjectDirectory, makeProjectDirectories, readProjectEntry, readProjectFile, removeEmptyProjectDirectory, removeProjectFile, writeProjectFile } from '../../src/shared/project-fs';
import { writeTree } from '../helpers/fs-tree';

/** The file operations the installer uses: what they do with links, missing paths and odd files. */
const posixOnly = describe.skipIf(process.platform === 'win32');

function sandbox(project: Record<string, string> = {}) {
  const files: Record<string, string> = { 'outside/keep.txt': 'not yours\n', 'project/README.md': '# App\n' };
  for (const [path, content] of Object.entries(project)) files[`project/${path}`] = content;
  const base = writeTree(files, 'project-fs-');
  return { base, root: join(base, 'project'), outside: join(base, 'outside') };
}

describe('writeProjectFile', () => {
  it('should create parents when asked and report the ones it created, shallowest first', () => {
    const { root } = sandbox();

    expect(writeProjectFile(root, 'a/b/c.md', 'x\n', 'tag', { createParents: true })).toEqual(['a', 'a/b']);
    expect(readFileSync(join(root, 'a', 'b', 'c.md'), 'utf8')).toBe('x\n');
  });

  it('should fail, leaving nothing behind, when the parent is missing and not to be created', () => {
    const { root } = sandbox();

    expect(() => writeProjectFile(root, 'missing/c.md', 'x\n', 'tag')).toThrow(/ENOENT/);
    expect(existsSync(join(root, 'missing'))).toBe(false);
  });

  it('should refuse a path that is not a plain relative one', () => {
    const { root } = sandbox();

    expect(() => writeProjectFile(root, '../escape.md', 'x', 'tag')).toThrow(/Refusing/);
    expect(() => writeProjectFile(root, '.git/config', 'x', 'tag')).toThrow(/\.git/);
  });
});

posixOnly('writeProjectFile and links', () => {
  it('should set the permissions given exactly, whatever the umask', () => {
    const { root } = sandbox();
    writeProjectFile(root, 'run.sh', '#!/bin/sh\n', 'tag', { mode: 0o750 });

    expect(statSync(join(root, 'run.sh')).mode & 0o777).toBe(0o750);
  });

  it('should replace a link at the name with a file instead of writing through it', () => {
    const { root, outside } = sandbox();
    symlinkSync(join(outside, 'keep.txt'), join(root, 'note.md'));
    writeProjectFile(root, 'note.md', 'mine\n', 'tag');

    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('not yours\n');
    expect(readFileSync(join(root, 'note.md'), 'utf8')).toBe('mine\n');
  });

  it('should refuse to create a directory through a link planted at its name', () => {
    const { root, outside } = sandbox();
    symlinkSync(outside, join(root, 'state'));

    expect(() => makeProjectDirectories(root, 'state/backups')).toThrow(/outside the project/);
    expect(existsSync(join(outside, 'backups'))).toBe(false);
  });

  it('should report an error other than "already there" when a directory cannot be made', () => {
    const { root } = sandbox({ 'locked/README.md': 'x\n' });
    chmodSync(join(root, 'locked'), 0o500);
    try {
      expect(() => makeProjectDirectories(root, 'locked/inner')).toThrow(/EACCES|EPERM/);
    } finally {
      chmodSync(join(root, 'locked'), 0o700);
    }
  });
});

posixOnly('readProjectEntry', () => {
  it('should return the permissions with the content', () => {
    const { root } = sandbox({ 'run.sh': '#!/bin/sh\n' });
    chmodSync(join(root, 'run.sh'), 0o754);

    expect(readProjectEntry(root, 'run.sh')).toEqual({ content: Buffer.from('#!/bin/sh\n'), mode: 0o754 });
  });

  it('should return null for a dangling link and for a link to the project itself', () => {
    const { root } = sandbox();
    symlinkSync(join(root, 'gone.md'), join(root, 'dangling.md'));
    symlinkSync(root, join(root, 'self'));

    expect(readProjectFile(root, 'dangling.md')).toBeNull();
    expect(readProjectFile(root, 'self')).toBeNull();
  });

  it('should return null, without waiting, for a named pipe', () => {
    const { root } = sandbox();
    const made = spawnSync('mkfifo', [join(root, 'pipe')]);
    if (made.status !== 0) return;

    expect(readProjectFile(root, 'pipe')).toBeNull();
  });

  it('should return null when a directory on the way is a file', () => {
    const { root } = sandbox();

    expect(readProjectFile(root, 'README.md/inner.md')).toBeNull();
  });
});

posixOnly('removeProjectFile and removeEmptyProjectDirectory', () => {
  it('should delete a link, not what it points to', () => {
    const { root, outside } = sandbox();
    symlinkSync(join(outside, 'keep.txt'), join(root, 'link.md'));

    expect(removeProjectFile(root, 'link.md')).toBe(true);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('not yours\n');
  });

  it('should say false when there is nothing to delete', () => {
    const { root } = sandbox();

    expect(removeProjectFile(root, 'missing.md')).toBe(false);
    expect(removeProjectFile(root, 'nope/missing.md')).toBe(false);
    expect(removeEmptyProjectDirectory(root, 'nope/dir')).toBe(false);
  });

  it('should keep a directory that is not empty, and a link to a directory', () => {
    const { root, outside } = sandbox({ 'full/a.md': 'a\n' });
    mkdirSync(join(outside, 'empty'));
    symlinkSync(join(outside, 'empty'), join(root, 'linked'));

    expect(removeEmptyProjectDirectory(root, 'full')).toBe(false);
    expect(removeEmptyProjectDirectory(root, 'linked')).toBe(false);
    expect(existsSync(join(outside, 'empty'))).toBe(true);
  });

  it('should delete an empty directory', () => {
    const { root } = sandbox();
    mkdirSync(join(root, 'empty'));

    expect(removeEmptyProjectDirectory(root, 'empty')).toBe(true);
    expect(existsSync(join(root, 'empty'))).toBe(false);
  });
});

describe('listProjectDirectory', () => {
  it('should list a directory and return nothing for a missing one', () => {
    const { root } = sandbox({ 'docs/a.md': 'a\n' });
    writeFileSync(join(root, 'docs', 'b.md'), 'b\n');

    expect(listProjectDirectory(root, 'docs').sort()).toEqual(['a.md', 'b.md']);
    expect(listProjectDirectory(root, 'missing')).toEqual([]);
  });

  it('should refuse a path that is not a plain relative one', () => {
    const { root } = sandbox();

    expect(() => listProjectDirectory(root, '..')).toThrow(/Refusing/);
  });
});
