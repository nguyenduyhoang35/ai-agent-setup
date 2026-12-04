import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runQualityGates } from '../../src/app/gates';
import { approveRun, createRun } from '../../src/app/runs';
import { applyTestFiles } from '../../src/quality/base-tree';
import { prepareReportDir } from '../../src/quality/report-files';
import { applyPlan, planInstall, resolveConflicts, rollback, type ManifestMeta } from '../../src/installer';
import { backupFile, readJournal, restoreJournal, saveJournal, type Journal } from '../../src/installer/transaction';
import { readProjectFile } from '../../src/shared/project-fs';
import type { FileOperation } from '../../src/shared/file-operations';
import { snapshotTree, writeTree } from '../helpers/fs-tree';
import { PLAN_ID, projectWithPlan } from '../helpers/run-project';

/**
 * Time-of-check to time-of-use: another process that can write inside the project swaps a directory
 * (or the file itself) for a link out of the project after the toolkit checked the path and before
 * it uses it. The hook below makes that happen at the worst moment, every time: just before the
 * first file-system change whose path names the target. Nothing outside the project may change.
 */
const hook = vi.hoisted(() => ({ armed: null as null | { names: string; run: () => void } }));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const changing = ['writeFileSync', 'openSync', 'renameSync', 'mkdirSync', 'copyFileSync', 'rmSync', 'unlinkSync', 'rmdirSync'] as const;
  const wrapped = Object.fromEntries(
    changing.map((name) => [
      name,
      (...args: unknown[]) => {
        const armed = hook.armed;
        if (armed && typeof args[0] === 'string' && args[0].includes(armed.names)) {
          hook.armed = null;
          armed.run();
        }
        return (fs[name] as (...rest: unknown[]) => unknown)(...args);
      },
    ]),
  );
  return { ...fs, ...wrapped, default: { ...fs, ...wrapped } };
});

const META: ManifestMeta = {
  toolkitVersion: '2.1.2',
  catalogDigest: `sha256:${'a'.repeat(64)}`,
  adapters: { 'claude-code': { version: '0.1.0', hostCompat: 'unverified' } },
  profile: 'profile.standard',
};
const ID = 'txn-20261204T090000Z';
const now = () => new Date('2026-12-04T09:00:00Z');
const write = (path: string, content: string): FileOperation => ({ kind: 'write', path, content, source: 'skill.x@1.0.0' });
const posixOnly = describe.skipIf(process.platform === 'win32');

function sandbox(project: Record<string, string>) {
  const files: Record<string, string> = { 'outside/a.md': 'victim original\n', 'outside/keep.txt': 'not yours\n' };
  for (const [path, content] of Object.entries(project)) files[`project/${path}`] = content;
  const base = writeTree(files, 'toctou-');
  return { base, root: join(base, 'project'), outside: join(base, 'outside') };
}

/** Swaps project/docs for a link to the outside directory, keeping the real directory aside. */
const swapDocs = (root: string, outside: string) => () => {
  renameSync(join(root, 'docs'), join(root, 'docs.parked'));
  symlinkSync(outside, join(root, 'docs'));
};

function attempt(action: () => unknown): unknown {
  try {
    action();
    return null;
  } catch (error) {
    return error;
  }
}

afterEach(() => {
  hook.armed = null;
});

posixOnly('a directory swapped for a link out of the project after the check', () => {
  it('should not create or overwrite a file outside when it happens during install', () => {
    const { root, outside } = sandbox({ 'docs/README.md': 'docs\n' });
    const before = snapshotTree(outside);
    const plan = resolveConflicts(planInstall({ root, operations: [write('docs/a.md', 'managed\n')], meta: META }), 'backup-overwrite');

    hook.armed = { names: 'a.md', run: swapDocs(root, outside) };
    attempt(() => applyPlan(plan, { op: 'setup', now }));

    expect(hook.armed).toBeNull();
    expect(snapshotTree(outside)).toEqual(before);
  });

  it('should not delete a file outside when it happens during rollback of a created file', () => {
    const { root, outside } = sandbox({ 'docs/README.md': 'docs\n' });
    applyPlan(resolveConflicts(planInstall({ root, operations: [write('docs/a.md', 'managed\n')], meta: META }), 'backup-overwrite'), { op: 'setup', now });
    const before = snapshotTree(outside);

    hook.armed = { names: 'a.md', run: swapDocs(root, outside) };
    attempt(() => rollback(root, { force: true }));

    expect(hook.armed).toBeNull();
    expect(snapshotTree(outside)).toEqual(before);
  });

  it('should not overwrite a file outside when it happens during rollback of a modified file', () => {
    const { root, outside } = sandbox({ 'docs/a.md': 'user text\n' });
    applyPlan(resolveConflicts(planInstall({ root, operations: [write('docs/a.md', 'managed\n')], meta: META }), 'backup-overwrite'), { op: 'setup', now });
    const before = snapshotTree(outside);

    hook.armed = { names: 'a.md', run: swapDocs(root, outside) };
    attempt(() => rollback(root, { force: true }));

    expect(hook.armed).toBeNull();
    expect(snapshotTree(outside)).toEqual(before);
  });
});

posixOnly('a file swapped for a link out of the project after the check', () => {
  it('should replace the link, not write through it, when the journal is saved', () => {
    const { root, outside } = sandbox({ 'README.md': '# App\n' });
    const journal: Journal = { id: ID, op: 'setup', status: 'pending', startedAt: now().toISOString(), created: [], modified: [], createdDirs: [] };
    saveJournal(root, journal);
    const before = snapshotTree(outside);
    const file = join(root, '.ai-agent-setup', 'transactions', `${ID}.json`);

    hook.armed = {
      names: ID,
      run: () => {
        unlinkSync(file);
        symlinkSync(join(outside, 'keep.txt'), file);
      },
    };
    attempt(() => saveJournal(root, { ...journal, status: 'committed' }));

    expect(hook.armed).toBeNull();
    expect(snapshotTree(outside)).toEqual(before);
  });

  it('should not write the backup through a link planted at its predictable name', () => {
    const { root, outside } = sandbox({ 'a.md': 'user text\n' });
    const before = snapshotTree(outside);
    const target = join(root, '.ai-agent-setup', 'backups', ID, 'a.md');

    hook.armed = {
      names: ID,
      run: () => {
        mkdirSync(join(root, '.ai-agent-setup', 'backups', ID), { recursive: true });
        symlinkSync(join(outside, 'keep.txt'), target);
      },
    };
    attempt(() => backupFile(root, ID, 'a.md'));

    expect(hook.armed).toBeNull();
    expect(snapshotTree(outside)).toEqual(before);
  });
});

posixOnly('reading a project file', () => {
  it('should refuse, without reading it, a file replaced by a link between the check and the open', () => {
    const { root, outside } = sandbox({ 'note.md': 'mine\n' });
    hook.armed = {
      names: 'note.md',
      run: () => {
        unlinkSync(join(root, 'note.md'));
        symlinkSync(join(outside, 'a.md'), join(root, 'note.md'));
      },
    };

    expect(() => readProjectFile(root, 'note.md')).toThrow(/replaced by a link/);
    expect(hook.armed).toBeNull();
  });

  it('should follow a link that stays in the project', () => {
    const { root } = sandbox({ 'real.md': 'inside\n' });
    symlinkSync(join(root, 'real.md'), join(root, 'alias.md'));

    expect(readProjectFile(root, 'alias.md')?.toString('utf8')).toBe('inside\n');
  });

  it('should refuse a link that leads out of the project instead of reading through it', () => {
    const { root, outside } = sandbox({ 'README.md': '# App\n' });
    symlinkSync(join(outside, 'a.md'), join(root, 'leak.md'));

    expect(() => readProjectFile(root, 'leak.md')).toThrow(/outside the project/);
  });

  it('should refuse a directory on the way that leads out of the project', () => {
    const { root, outside } = sandbox({ 'README.md': '# App\n' });
    symlinkSync(outside, join(root, 'docs'));

    expect(() => readProjectFile(root, 'docs/a.md')).toThrow(/outside the project/);
  });

  it('should return null for a missing file and for a directory', () => {
    const { root } = sandbox({ 'docs/README.md': 'docs\n' });

    expect(readProjectFile(root, 'missing.md')).toBeNull();
    expect(readProjectFile(root, 'nope/missing.md')).toBeNull();
    expect(readProjectFile(root, 'docs')).toBeNull();
  });

  it('should leave the working directory of the process as it was, also after a refusal', () => {
    const { root, outside } = sandbox({ 'README.md': '# App\n' });
    symlinkSync(outside, join(root, 'docs'));
    const cwd = process.cwd();

    expect(() => readProjectFile(root, 'docs/a.md')).toThrow();
    expect(readProjectFile(root, 'README.md')?.toString('utf8')).toBe('# App\n');
    expect(process.cwd()).toBe(cwd);
  });
});

describe('install and rollback after the change (no race)', () => {
  it('should still install, verify and roll back byte for byte', () => {
    const { base, root } = sandbox({ 'docs/a.md': 'user text\n' });
    const before = snapshotTree(base);
    applyPlan(resolveConflicts(planInstall({ root, operations: [write('docs/a.md', 'managed\n'), write('new/deep/b.md', 'b\n')], meta: META }), 'backup-overwrite'), {
      op: 'setup',
      now,
    });
    expect(readFileSync(join(root, 'docs', 'a.md'), 'utf8')).toBe('managed\n');
    expect(readFileSync(join(root, 'new', 'deep', 'b.md'), 'utf8')).toBe('b\n');

    rollback(root, { force: false });
    const after = snapshotTree(base);
    for (const path of Object.keys(before)) expect(after[path]).toEqual(before[path]);
    expect(Object.keys(after).filter((path) => path.startsWith('project/new'))).toEqual([]);
  });

  it('should write a file into a directory that is itself a link inside the project', () => {
    const { root } = sandbox({ 'real/README.md': 'r\n' });
    symlinkSync(join(root, 'real'), join(root, 'alias'));
    applyPlan(resolveConflicts(planInstall({ root, operations: [write('alias/a.md', 'via link\n')], meta: META }), 'backup-overwrite'), { op: 'setup', now });

    expect(readFileSync(join(root, 'real', 'a.md'), 'utf8')).toBe('via link\n');
  });
});

describe('installer errors after the change', () => {
  it('should refuse to roll back, changing nothing, when a backup is missing', () => {
    const { root } = sandbox({ 'docs/a.md': 'user text\n' });
    const { transactionId } = applyPlan(resolveConflicts(planInstall({ root, operations: [write('docs/a.md', 'managed\n')], meta: META }), 'backup-overwrite'), {
      op: 'setup',
      now,
    });
    unlinkSync(join(root, '.ai-agent-setup', 'backups', transactionId, 'docs', 'a.md'));

    expect(() => restoreJournal(root, readJournal(root, `${transactionId}.json`), true)).toThrow(/backup .* is missing/);
    expect(readFileSync(join(root, 'docs', 'a.md'), 'utf8')).toBe('managed\n');
  });

  it('should refuse to back up a file that is not there', () => {
    const { root } = sandbox({ 'README.md': '# App\n' });

    expect(() => backupFile(root, ID, 'missing.md')).toThrow(/Cannot back up missing.md/);
  });
});

posixOnly('run and gate records written while a directory is swapped for a link out of the project', () => {
  /** Swaps a project directory for a link to a fresh directory outside the project. */
  const swapFor = (dir: string, outside: string) => () => {
    renameSync(dir, `${dir}.parked`);
    symlinkSync(outside, dir);
  };

  it('should not write the records of a run outside', () => {
    const root = projectWithPlan();
    const outside = writeTree({ 'keep.txt': 'not yours\n' }, 'toctou-outside-');
    const { runId } = createRun(root, PLAN_ID);
    const before = snapshotTree(outside);

    hook.armed = { names: 'events.jsonl', run: swapFor(join(root, '.ai-agent-setup', 'runs', runId), outside) };
    attempt(() => approveRun(root, runId, 'user'));

    expect(hook.armed).toBeNull();
    expect(snapshotTree(outside)).toEqual(before);
  });

  it('should not append the gate history outside', async () => {
    const root = projectWithPlan();
    const outside = writeTree({ 'keep.txt': 'not yours\n' }, 'toctou-outside-');
    await runQualityGates({ root, gates: ['gate.build'], profileId: 'profile.starter' });
    const before = snapshotTree(outside);

    hook.armed = { names: 'history.jsonl', run: swapFor(join(root, '.ai-agent-setup', 'gates'), outside) };
    await runQualityGates({ root, gates: ['gate.build'], profileId: 'profile.starter' }).catch((error: unknown) => error);

    expect(hook.armed).toBeNull();
    expect(snapshotTree(outside)).toEqual(before);
  });
});

posixOnly('gate files swapped for a link out of the project after the check', () => {
  it('should not create the report .gitignore outside', () => {
    const { root, outside } = sandbox({ '.ai-agent-setup/reports/old.xml': '<x/>\n' });
    const reports = join(root, '.ai-agent-setup', 'reports');
    const before = snapshotTree(outside);

    hook.armed = {
      names: '.gitignore',
      run: () => {
        renameSync(reports, `${reports}.parked`);
        symlinkSync(outside, reports);
      },
    };
    attempt(() => prepareReportDir(root));

    expect(hook.armed).toBeNull();
    expect(snapshotTree(outside)).toEqual(before);
  });

  it('should not copy a file from outside into the base checkout', () => {
    const { base, root, outside } = sandbox({ 'tests/a.test.js': 'test\n' });
    const checkout = join(base, 'checkout');
    mkdirSync(checkout);
    const source = join(root, 'tests', 'a.test.js');

    hook.armed = {
      names: 'a.test.js',
      run: () => {
        renameSync(source, `${source}.parked`);
        symlinkSync(join(outside, 'keep.txt'), source);
      },
    };
    attempt(() => applyTestFiles(root, checkout, { changed: ['tests/a.test.js'], deleted: [] }));

    expect(hook.armed).toBeNull();
    const copied = join(checkout, 'tests', 'a.test.js');
    expect(existsSync(copied) ? readFileSync(copied, 'utf8') : null).not.toBe('not yours\n');
  });
});
