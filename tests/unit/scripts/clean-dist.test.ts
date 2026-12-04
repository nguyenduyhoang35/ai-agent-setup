import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeTree } from '../../helpers/fs-tree';
import { REPO_ROOT } from '../../helpers/v1-cli';

/** `npm run build` starts from an empty dist, so nothing from an earlier build can be published. */
const SCRIPT = join(REPO_ROOT, 'scripts', 'clean-dist.cjs');
const clean = (packageRoot: string) => spawnSync(process.execPath, [SCRIPT, packageRoot], { encoding: 'utf8' });

describe('scripts/clean-dist.cjs', () => {
  it('should remove dist with a file left over from another branch, and nothing else', () => {
    const root = writeTree({ 'dist/quality/base-tree.js': 'stale', 'dist/cli/main.js': 'old', 'src/cli/main.ts': 'export {};' });

    expect(clean(root).status).toBe(0);
    expect(existsSync(join(root, 'dist'))).toBe(false);
    expect(readFileSync(join(root, 'src', 'cli', 'main.ts'), 'utf8')).toBe('export {};');
  });

  it('should do nothing when there is no dist', () => {
    const root = writeTree({ 'src/a.ts': '' });

    expect(clean(root).status).toBe(0);
  });

  it.skipIf(process.platform === 'win32')('should refuse a dist that is a link, leaving what it points to', () => {
    const base = writeTree({ 'elsewhere/keep.js': 'keep', 'pkg/src/a.ts': '' });
    symlinkSync(join(base, 'elsewhere'), join(base, 'pkg', 'dist'));
    const result = clean(join(base, 'pkg'));

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/refusing to remove/);
    expect(readFileSync(join(base, 'elsewhere', 'keep.js'), 'utf8')).toBe('keep');
  });

  it('should refuse a dist that is a file', () => {
    const root = writeTree({ 'src/a.ts': '' });
    writeFileSync(join(root, 'dist'), 'not a directory');

    expect(clean(root).status).toBe(1);
    expect(existsSync(join(root, 'dist'))).toBe(true);
  });

  it('should be what the build script runs first, and pack must build', () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts.build).toMatch(/^node scripts\/clean-dist\.cjs && tsc /);
    expect(pkg.scripts.prepack).toBe('npm run build');
  });
});
