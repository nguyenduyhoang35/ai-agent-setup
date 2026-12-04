import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runQualityGates } from '../../src/app/gates';
import { runPlan } from '../../src/app/plan';
import { approveRun, createRun } from '../../src/app/runs';
import { runSetup } from '../../src/app/setup';
import { applyPlan, planInstall, rollback, type ManifestMeta } from '../../src/installer';
import { atomicWrite, backupFile, ensureParentDirs, newTransactionId, saveJournal, type Journal } from '../../src/installer/transaction';
import { applyTestFiles } from '../../src/quality/base-tree';
import { prepareReportDir } from '../../src/quality/report-files';
import type { FileOperation } from '../../src/shared/file-operations';
import { snapshotTree, writeTree } from '../helpers/fs-tree';
import { PLAN_ID, projectWithPlan } from '../helpers/run-project';
import { REPO_ROOT } from '../helpers/v1-cli';

/**
 * Nothing the toolkit does in a project may touch a file outside it. Every case compares the whole
 * sandbox before and after: a refusal that comes after a side effect is a failure.
 */
const CLI = join(REPO_ROOT, 'bin', 'cli.js');
const DIST = join(REPO_ROOT, 'dist');
const ID = 'txn-20261204T090000Z';
const META: ManifestMeta = {
  toolkitVersion: '2.1.2',
  catalogDigest: `sha256:${'a'.repeat(64)}`,
  adapters: { 'claude-code': { version: '0.1.0', hostCompat: 'unverified' } },
  profile: 'profile.standard',
};
const now = () => new Date('2026-12-04T09:00:00Z');
const write = (path: string, content = 'managed'): FileOperation => ({ kind: 'write', path, content, source: 'skill.x@1.0.0' });
const posixOnly = describe.skipIf(process.platform === 'win32');

/** A sandbox with the project and, next to it, files that belong to somebody else. */
function sandbox(project: Record<string, string> = {}): { base: string; root: string; outside: string } {
  const files: Record<string, string> = {
    'outside/keep.txt': 'not yours',
    'outside/bin/tool.sh': '#!/bin/sh\necho original\n',
    'outside/secret.txt': 'private notes',
    'project/README.md': '# App\n',
  };
  for (const [path, content] of Object.entries(project)) files[`project/${path}`] = content;
  const base = writeTree(files, 'boundary-');
  mkdirSync(join(base, 'outside', 'empty'));
  return { base, root: join(base, 'project'), outside: join(base, 'outside') };
}

/** Runs `action`, expects it to be refused, and expects the whole sandbox to be exactly as it was. */
async function expectRefusedWithoutSideEffect(base: string, action: () => unknown, message: RegExp = /outside the project|not a valid transaction|Refusing/): Promise<void> {
  const before = snapshotTree(base);
  let error: unknown = null;
  try {
    await action();
  } catch (caught) {
    error = caught;
  }
  expect(snapshotTree(base)).toEqual(before);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toMatch(message);
}

describe('rollback of a journal the toolkit did not write', () => {
  const PAYLOAD = '.ai-agent-setup/backups/payload';

  function withJournal(journal: unknown, project: Record<string, string> = {}, fileName = `${ID}.json`) {
    return sandbox({
      'notes/mine.md': 'my notes',
      [PAYLOAD]: 'planted content',
      [`.ai-agent-setup/backups/${ID}/README.md`]: '# Older\n',
      ...project,
      [`.ai-agent-setup/transactions/${fileName}`]: typeof journal === 'string' ? journal : JSON.stringify(journal),
    });
  }
  const journal = (parts: Partial<Record<keyof Journal, unknown>>) => ({ id: ID, op: 'setup', status: 'committed', startedAt: now().toISOString(), created: [], modified: [], createdDirs: [], ...parts });
  /** A well-formed entry listed first: it must not be acted on either when a later entry is refused. */
  const valid = { path: 'README.md', sha256: '0'.repeat(64), backup: `backups/${ID}/README.md` };
  const modified = (path: string, backup = 'backups/payload') => journal({ modified: [valid, { path, sha256: '0'.repeat(64), backup }] });
  const created = (path: string) => journal({ created: [{ path: 'notes/mine.md', sha256: '0'.repeat(64) }, { path, sha256: '0'.repeat(64) }] });

  const FORGED: Array<[name: string, build: (outside: string) => unknown]> = [
    ['writes a file through ../', () => modified('../outside/planted.txt')],
    ['overwrites a file through ../', () => modified('../outside/bin/tool.sh')],
    ['overwrites a file through a nested ../', () => modified('notes/../../outside/bin/tool.sh')],
    ['overwrites a file by absolute path', (outside) => modified(join(outside, 'bin', 'tool.sh'))],
    ['overwrites a file with a matching backup name', () => modified('../outside/bin/tool.sh', `backups/${ID}/../outside/bin/tool.sh`)],
    ['deletes a file through ../', () => created('../outside/keep.txt')],
    ['deletes a file by absolute path', (outside) => created(join(outside, 'keep.txt'))],
    ['deletes a directory through ../', () => journal({ createdDirs: ['notes', '../outside/empty'] })],
    ['copies a file from outside into the project', () => journal({ modified: [{ path: 'README.md', sha256: '0'.repeat(64), backup: '../../outside/secret.txt' }] })],
    ['takes a backup that belongs to another path', () => modified('notes/mine.md')],
    ['writes a git hook', () => modified('.git/hooks/pre-commit')],
    ['uses Windows separators', () => created('..\\outside\\keep.txt')],
    ['uses a Windows drive', () => created('C:\\Windows\\win.ini')],
    ['uses a segment Windows reads as ..', () => created('.. /outside/keep.txt')],
    ['writes into .git by another spelling', () => created('.GIT/config')],
    ['writes into .git by its Windows short name', () => created('git~1/config')],
    ['writes into .git by a spelling with a character HFS+ ignores', () => created('.g\u200cit/config')],
    ['writes into .git by a spelling with a leading character HFS+ ignores', () => created('\ufeff.git/hooks/pre-commit')],
    ['uses a NUL byte', () => created('notes/mine.md\0')],
    ['names itself outside the transactions directory', () => journal({ id: '../../../outside/planted' })],
    ['has an id that differs from its file name', () => journal({ id: 'txn-20261204T090000Z-7' })],
    ['has an entry without a backup', () => journal({ modified: [{ path: 'README.md', sha256: '0'.repeat(64) }] })],
    ['has entries that are not lists', () => journal({ created: { path: '../outside/keep.txt' } })],
    ['has a path that is not text', () => journal({ createdDirs: [['..', 'outside', 'empty']] })],
    ['is not an object', () => '[]'],
    ['is not JSON', () => '{ broken'],
  ];

  it.each(FORGED)('should refuse, before any side effect, a journal that %s', async (_name, build) => {
    const { base, root, outside } = withJournal('{}');
    const content = build(outside);
    writeFileSync(join(root, '.ai-agent-setup', 'transactions', `${ID}.json`), typeof content === 'string' ? content : JSON.stringify(content));

    for (const force of [true, false]) await expectRefusedWithoutSideEffect(base, () => rollback(root, { force }));
  });

  it('should exit 1 from the command line without touching anything', () => {
    const { base, root } = withJournal(created('../outside/keep.txt'));
    const before = snapshotTree(base);

    const result = spawnSync(process.execPath, [CLI, 'rollback', root, '--force'], { cwd: base, encoding: 'utf8' });

    expect(snapshotTree(base)).toEqual(before);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/outside the project/);
  });

  posixOnly('through a symlink', () => {
    it('should refuse to write or delete through a linked directory inside the project', async () => {
      for (const content of [journal({ modified: [{ path: 'linked/bin/tool.sh', sha256: '0'.repeat(64), backup: `backups/${ID}/linked/bin/tool.sh` }] }), created('linked/keep.txt'), journal({ createdDirs: ['linked/empty'] })]) {
        const { base, root, outside } = withJournal(content, { [`.ai-agent-setup/backups/${ID}/linked/bin/tool.sh`]: 'planted content' });
        symlinkSync(outside, join(root, 'linked'));

        await expectRefusedWithoutSideEffect(base, () => rollback(root, { force: true }));
      }
    });

    it('should refuse to restore over a file that is a link to the outside', async () => {
      const { base, root, outside } = withJournal(journal({ modified: [{ path: 'notes/link.md', sha256: '0'.repeat(64), backup: `backups/${ID}/notes/link.md` }] }), {
        [`.ai-agent-setup/backups/${ID}/notes/link.md`]: 'planted content',
      });
      symlinkSync(join(outside, 'keep.txt'), join(root, 'notes', 'link.md'));

      await expectRefusedWithoutSideEffect(base, () => rollback(root, { force: true }));
    });

    it('should refuse a backup that is a link to the outside', async () => {
      const { base, root, outside } = withJournal(journal({ modified: [valid] }));
      rmSync(join(root, '.ai-agent-setup', 'backups', ID, 'README.md'));
      symlinkSync(join(outside, 'secret.txt'), join(root, '.ai-agent-setup', 'backups', ID, 'README.md'));

      await expectRefusedWithoutSideEffect(base, () => rollback(root, { force: true }));
    });

    it('should refuse when the link to the outside appeared after the install', async () => {
      const { base, root, outside } = sandbox();
      applyPlan(planInstall({ root, operations: [write('docs/keep.txt')], meta: META }), { op: 'setup', now });
      rmSync(join(root, 'docs'), { recursive: true });
      symlinkSync(outside, join(root, 'docs'));

      await expectRefusedWithoutSideEffect(base, () => rollback(root, { force: true }));
    });
  });

  it('should still roll back a journal the installer wrote', () => {
    const { base, root } = sandbox({ 'docs/a.md': 'mine' });
    const before = snapshotTree(base);
    const operations: FileOperation[] = [{ kind: 'section', path: 'docs/a.md', marker: 't0', style: 'html', content: 'managed', source: null }, write('.claude/rules/r.md')];
    applyPlan(planInstall({ root, operations, meta: META }), { op: 'setup', now });

    rollback(root);

    const after = Object.fromEntries(Object.entries(snapshotTree(base)).filter(([path]) => !path.startsWith('project/.ai-agent-setup')));
    expect(after).toEqual(before);
  });
});

posixOnly('install through a symlink', () => {
  const LINKS: Array<[path: string, target: string]> = [
    ['.claude', ''],
    ['.claude/rules', ''],
    ['.claude/rules/r.md', 'keep.txt'],
    ['.claude/rules/r.md', 'does-not-exist.md'],
    ['.claude', 'does-not-exist'],
    ['.ai-agent-setup', ''],
    ['.ai-agent-setup/transactions', ''],
    ['.ai-agent-setup/backups', ''],
    ['.ai-agent-setup/manifest.json', 'does-not-exist.json'],
    ['.ai-agent-setup/.gitignore', 'does-not-exist'],
  ];

  it.each(LINKS)('should refuse, before any side effect, when %s is a link to outside/%s', async (path, target) => {
    const { base, root, outside } = sandbox();
    mkdirSync(join(root, path, '..'), { recursive: true });
    symlinkSync(join(outside, target), join(root, path));

    await expectRefusedWithoutSideEffect(base, () => applyPlan(planInstall({ root, operations: [write('.claude/rules/r.md')], meta: META }), { op: 'setup', now }));
  });

  it('should refuse a link made after the plan', async () => {
    const { base, root, outside } = sandbox();
    const plan = planInstall({ root, operations: [write('.claude/rules/r.md')], meta: META });
    symlinkSync(outside, join(root, '.claude'));

    await expectRefusedWithoutSideEffect(base, () => applyPlan(plan, { op: 'setup', now }));
  });

  it('should refuse a chain of links that leaves the project', async () => {
    const { base, root, outside } = sandbox();
    symlinkSync(outside, join(root, 'hop'));
    symlinkSync('hop', join(root, '.claude'));

    await expectRefusedWithoutSideEffect(base, () => applyPlan(planInstall({ root, operations: [write('.claude/rules/r.md')], meta: META }), { op: 'setup', now }));
  });

  it('should refuse a link into .git', async () => {
    const { base, root } = sandbox({ '.git/hooks/sample': 'x' });
    symlinkSync(join('.git', 'hooks'), join(root, '.claude'));

    await expectRefusedWithoutSideEffect(base, () => applyPlan(planInstall({ root, operations: [write('.claude/pre-commit')], meta: META }), { op: 'setup', now }));
  });

  it('should not write through a link planted at the temporary file name', () => {
    const { root, outside } = sandbox();
    const before = snapshotTree(outside);
    symlinkSync(join(outside, 'keep.txt'), join(root, `CLAUDE.md.ai-agent-setup.tmp-${ID}`));

    applyPlan(planInstall({ root, operations: [write('CLAUDE.md')], meta: META }), { op: 'setup', now });

    expect(snapshotTree(outside)).toEqual(before);
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toBe('managed');
  });

  it('should not follow a link planted as the backup of a file', async () => {
    const { base, root, outside } = sandbox({ 'CLAUDE.md': 'mine' });
    mkdirSync(join(root, '.ai-agent-setup', 'backups', ID), { recursive: true });
    symlinkSync(join(outside, 'keep.txt'), join(root, '.ai-agent-setup', 'backups', ID, 'CLAUDE.md'));
    const plan = planInstall({ root, operations: [{ kind: 'section', path: 'CLAUDE.md', marker: 't0', style: 'html', content: 'managed', source: null }], meta: META });

    await expectRefusedWithoutSideEffect(base, () => applyPlan(plan, { op: 'setup', now }));
  });

  it.each(['setup', 'update'])('should exit 1 from the %s command without touching anything', (command) => {
    const { base, root, outside } = sandbox();
    if (command === 'update') {
      runSetup({ root, adapters: ['claude-code'], distDir: DIST, now });
      // An older install: the update has something to write.
      rmSync(join(root, '.claude'), { recursive: true });
    }
    symlinkSync(outside, join(root, '.claude'));
    const before = snapshotTree(base);

    const result = spawnSync(process.execPath, [CLI, command, root, '--adapter', 'claude-code', '--yes'], { cwd: base, encoding: 'utf8' });

    expect(snapshotTree(base)).toEqual(before);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/outside the project/);
  });

  it('should accept a link that stays inside the project', () => {
    const { root } = sandbox({ 'config/claude/notes.md': 'mine' });
    symlinkSync(join('config', 'claude'), join(root, '.claude'));

    applyPlan(planInstall({ root, operations: [write('.claude/rules/r.md')], meta: META }), { op: 'setup', now });

    expect(readFileSync(join(root, 'config', 'claude', 'rules', 'r.md'), 'utf8')).toBe('managed');
    rollback(root);
    expect(existsSync(join(root, 'config', 'claude', 'rules'))).toBe(false);
    expect(readFileSync(join(root, 'config', 'claude', 'notes.md'), 'utf8')).toBe('mine');
  });

  it('should accept a project that is itself reached through a link', () => {
    const { base, root } = sandbox();
    symlinkSync(root, join(base, 'shortcut'));

    applyPlan(planInstall({ root: join(base, 'shortcut'), operations: [write('.claude/rules/r.md')], meta: META }), { op: 'setup', now });

    expect(readFileSync(join(root, '.claude', 'rules', 'r.md'), 'utf8')).toBe('managed');
  });

  it('should guard every installer primitive on its own', async () => {
    const { base, root, outside } = sandbox();
    symlinkSync(outside, join(root, 'linked'));
    for (const path of ['linked/new/file.md', '../outside/new/file.md', join(outside, 'new', 'file.md')]) {
      await expectRefusedWithoutSideEffect(base, () => ensureParentDirs(root, path));
      await expectRefusedWithoutSideEffect(base, () => atomicWrite(root, path.replace('new/', ''), 'x', ID));
    }
    await expectRefusedWithoutSideEffect(base, () => backupFile(root, ID, 'linked/secret.txt'));
    await expectRefusedWithoutSideEffect(base, () => saveJournal(root, { id: '../../../outside/planted', op: 'setup', status: 'committed', startedAt: '', created: [], modified: [], createdDirs: [] }));
    symlinkSync(outside, join(root, '.ai-agent-setup'));
    await expectRefusedWithoutSideEffect(base, () => newTransactionId(root, now()));
  });
});

posixOnly('run and gate artifacts through a symlink', () => {
  function link(root: string, path: string, target: string): void {
    mkdirSync(join(root, path, '..'), { recursive: true });
    rmSync(join(root, path), { recursive: true, force: true });
    symlinkSync(target, join(root, path));
  }

  it.each([
    ['.ai-agent-setup', ''],
    ['.ai-agent-setup/runs', ''],
    ['.ai-agent-setup/runs/.gitignore', 'does-not-exist'],
    ['.ai-agent-setup/gates', ''],
    ['.ai-agent-setup/gates/history.jsonl', 'keep.txt'],
    ['.ai-agent-setup/gates/.gitignore', 'does-not-exist'],
  ])('should not write gate results when %s is a link to outside/%s', async (path, target) => {
    const { base, root, outside } = sandbox();
    link(root, path, join(outside, target));
    const before = snapshotTree(outside);

    await expect(runQualityGates({ root, gates: ['gate.security-scan'], profileId: 'profile.starter' })).rejects.toThrow(/outside the project/);

    expect(snapshotTree(outside)).toEqual(before);
    expect(existsSync(join(base, 'outside', 'does-not-exist'))).toBe(false);
  });

  it.each(['evidence', 'gates', 'gates/g2'])('should not write into an existing run whose %s is a link to the outside', async (path) => {
    const { root, outside } = sandbox();
    const runId = 'run-20261204T090000Z-abcdef';
    link(root, `.ai-agent-setup/runs/${runId}/${path}`, path === 'gates/g2' ? join(outside, 'does-not-exist') : outside);
    const before = snapshotTree(outside);

    await expect(runQualityGates({ root, runId, gates: ['gate.security-scan'], profileId: 'profile.starter' })).rejects.toThrow(/outside the project/);

    expect(snapshotTree(outside)).toEqual(before);
  });

  it('should not write the report directory through a link', () => {
    for (const path of ['.ai-agent-setup/reports', '.ai-agent-setup/reports/.gitignore']) {
      const { root, outside } = sandbox();
      link(root, path, path.endsWith('reports') ? outside : join(outside, 'does-not-exist'));
      const before = snapshotTree(outside);

      expect(() => prepareReportDir(root)).toThrow(/outside the project/);
      expect(snapshotTree(outside)).toEqual(before);
    }
  });

  it('should not write or delete through links of the base checkout', async () => {
    const changed = (path: string) => ({ changed: ['tests/plain.test.js', path], deleted: [] });
    const CASES: Array<[link: string, target: string, changes: Parameters<typeof applyTestFiles>[2]]> = [
      ['tests/lib', '', changed('tests/lib/new.test.js')],
      ['tests/a.test.js', 'keep.txt', changed('tests/a.test.js')],
      ['tests/lib', '', { changed: ['tests/plain.test.js'], deleted: ['tests/lib/keep.test.js'] }],
    ];
    for (const [path, target, changes] of CASES) {
      const { base, root, outside } = sandbox({ 'tests/plain.test.js': 'plain', 'tests/lib/new.test.js': 'new', 'tests/a.test.js': 'changed' });
      writeFileSync(join(outside, 'keep.test.js'), 'not yours');
      const checkout = join(base, 'checkout');
      mkdirSync(checkout);
      link(checkout, path, join(outside, target));

      await expectRefusedWithoutSideEffect(base, () => applyTestFiles(root, checkout, changes));
    }
  });

  it('should not save a plan through a link', () => {
    const { root, outside } = sandbox();
    runSetup({ root, adapters: ['claude-code'], distDir: DIST, now });
    link(root, '.ai-agent-setup/runs', outside);
    const before = snapshotTree(outside);

    expect(() => runPlan({ root, task: 'Add an orders endpoint' })).toThrow(/outside the project/);
    expect(snapshotTree(outside)).toEqual(before);
  });

  it.each(['execution-plan.json', 'execution-plan.md', 'execution-state.json', 'events.jsonl', 'integrity.json', 'integrity.jsonl'])('should not write %s of a run through a link', (file) => {
    const root = projectWithPlan();
    const outside = writeTree({ 'keep.txt': 'not yours' });
    const { runId } = createRun(root, PLAN_ID);
    const path = join('.ai-agent-setup', 'runs', runId, file);
    const target = join(outside, 'target.json');
    if (file === 'execution-plan.json') writeFileSync(target, readFileSync(join(root, path)));
    link(root, path, target);
    const before = snapshotTree(outside);

    expect(() => approveRun(root, runId, 'user')).toThrow(/outside the project/);
    expect(snapshotTree(outside)).toEqual(before);
  });
});
