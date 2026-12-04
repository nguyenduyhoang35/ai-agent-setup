import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runQualityGates } from '../../src/app/gates';
import { runSetup } from '../../src/app/setup';
import { rollback } from '../../src/installer';
import { scanFilesForSecrets } from '../../src/quality';
import type { AdapterId } from '../../src/registry';
import { snapshotTree, writeTree } from '../helpers/fs-tree';
import { REPO_ROOT } from '../helpers/v1-cli';

/** A fresh install must pass the toolkit's own default gates: it may not fail on files it wrote itself. */
const CLI = join(REPO_ROOT, 'bin', 'cli.js');
const DIST = join(REPO_ROOT, 'dist');
const PROFILES = ['profile.starter', 'profile.standard', 'profile.strict'];
const ADAPTERS: AdapterId[][] = [['claude-code'], ['codex'], ['claude-code', 'codex']];
const CASES = PROFILES.flatMap((profileId) => ADAPTERS.map((adapters) => [profileId, adapters] as const));

function gitProject(files: Record<string, string> = {}): string {
  const root = writeTree(files, 'fresh-');
  const git = (...args: string[]) => spawnSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  return root;
}

describe('fresh install', () => {
  it.each(CASES)('should install nothing the secret scan reports (%s, %s)', (profileId, adapters) => {
    const root = writeTree({});
    const { applied } = runSetup({ root, adapters, profileId, distDir: DIST });
    const files = applied!.created.map((path) => ({ path, content: readFileSync(join(root, path), 'utf8') }));

    const scan = scanFilesForSecrets(files);

    expect(files.length).toBeGreaterThan(20);
    expect(scan.findings).toEqual([]);
    // Clean because nothing matches, not because lines are marked as allowed.
    expect(scan.allowed).toEqual([]);
  });

  it.each(CASES)('should pass its own security-scan gate (%s, %s)', async (profileId, adapters) => {
    const root = gitProject();
    runSetup({ root, adapters, profileId, distDir: DIST });

    const { report } = await runQualityGates({ root, gates: ['gate.security-scan'] });

    expect(report.records.filter((record) => record.status === 'FAIL').map((record) => [record.gate, record.reason])).toEqual([]);
    expect(report.records.find((record) => record.gate === 'gate.security-scan')).toMatchObject({ status: 'PASS' });
  });

  it('should not FAIL `setup` then `gates run` from the command line', () => {
    const root = gitProject();
    const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: 'utf8' });
    expect(cli('setup', '--yes').status).toBe(0);

    const gates = cli('gates', 'run');

    // NOT_VERIFIED (2) is right for an empty project: it has nothing to build or test.
    expect(gates.status, gates.stdout).toBe(2);
    expect(gates.stdout).toContain('FAIL 0');
  });

  it.each(ADAPTERS.map((adapters) => [adapters]))('should roll back to an empty project (%s)', (adapters) => {
    const root = writeTree({});
    runSetup({ root, adapters, distDir: DIST });

    rollback(root);

    // Only the machine-local history of the transaction stays.
    const left = Object.keys(snapshotTree(root)).filter((path) => !/^\.ai-agent-setup(\/(transactions|backups)(\/.*)?)?$/.test(path));
    expect(left).toEqual([]);
  });

  it('should still report a real secret next to the installed files', async () => {
    const root = gitProject();
    runSetup({ root, adapters: ['claude-code'], distDir: DIST });
    appendFileSync(join(root, '.claude', 'rules', 'security.md'), "\nconst apiToken = 'Zq7Zq7Zq7Zq7';\n"); // secret-scan:allow synthetic fixture

    const { report } = await runQualityGates({ root, gates: ['gate.security-scan'] });

    expect(report.records.find((record) => record.gate === 'gate.security-scan')).toMatchObject({ status: 'FAIL' });
  });
});
