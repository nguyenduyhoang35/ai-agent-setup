import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectFacts, runQualityGates } from '../../../src/app/gates';
import { detectProject } from '../../../src/core/project-detection';
import { GATES, resolveCommand } from '../../../src/quality';
import { writeTree } from '../../helpers/fs-tree';

/** The gates must use the package manager the lockfile names, and the one project detection names. */
const PACKAGE = JSON.stringify({ name: 'app', scripts: { test: 'run-tests', build: 'run-build' } });
const unitTests = GATES.find((gate) => gate.id === 'gate.unit-tests')!;
const LOCKFILES = [
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
] as const;

describe('package manager of the gates', () => {
  it.each(LOCKFILES)('should read %s as %s and run its test script', (lockfile, manager) => {
    const root = writeTree({ 'package.json': PACKAGE, [lockfile]: '' });

    const facts = projectFacts(root);

    expect(facts).toMatchObject({ nodePackageManager: manager, lockfiles: [lockfile] });
    expect(resolveCommand(unitTests, facts, {}).command).toMatch(new RegExp(`^${manager} `));
    // Detection (used for generated content) and the gates agree.
    expect(detectProject(root).packageManagers).toEqual([manager]);
  });

  it.skipIf(process.platform === 'win32')('should run the tests of a bun.lock project with bun', async () => {
    const bin = writeTree({ bun: '#!/bin/sh\necho "$@" >> "$(dirname "$0")/bun-calls.txt"\n' });
    writeFileSync(join(bin, 'npm'), '#!/bin/sh\necho "$@" >> "$(dirname "$0")/npm-calls.txt"\n');
    for (const name of ['bun', 'npm']) chmodSync(join(bin, name), 0o755);
    const root = writeTree({ 'package.json': PACKAGE, 'bun.lock': '' });
    spawnSync('git', ['-C', root, 'init', '-q']);
    const path = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${path}`;
    try {
      await runQualityGates({ root, gates: ['gate.unit-tests'], profileId: 'profile.starter' });
    } finally {
      process.env.PATH = path;
    }

    expect(readFileSync(join(bin, 'bun-calls.txt'), 'utf8')).toContain('run test');
    expect(() => readFileSync(join(bin, 'npm-calls.txt'), 'utf8')).toThrow(/ENOENT/);
  });
});
