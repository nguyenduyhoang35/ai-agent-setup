import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { requiredGates } from '../../../src/app/gates';
import { runGates, type BaselineCache, type GateRecord, type GateRunContext } from '../../../src/quality';
import { SchemaValidator } from '../../../src/registry';
import { writeTree } from '../../helpers/fs-tree';
import { REPO_ROOT } from '../../helpers/v1-cli';

const validator = new SchemaValidator(join(REPO_ROOT, 'catalog', 'schemas'));
const RECORD = 'urn:ai-agent-setup:contracts:v1:gate-record';
const REPORT = '.ai-agent-setup/reports/junit.xml';

/** A tiny test runner: every export of tests/*.case.js is a test; results go to a JUnit report. */
const RUNNER = `const fs = require('fs'), path = require('path');
const dir = path.join(__dirname, 'tests');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
let xml = '<testsuites><testsuite name="cases">', failed = 0;
for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.case.js')).sort()) {
  for (const [name, test] of Object.entries(require(path.join(dir, file)))) {
    let ok = true;
    try { test(); } catch { ok = false; failed++; }
    xml += '<testcase classname="' + esc(file) + '" name="' + esc(name) + '">' + (ok ? '' : '<failure message="failed"/>') + '</testcase>';
  }
}
fs.mkdirSync('.ai-agent-setup/reports', { recursive: true });
fs.writeFileSync('${REPORT}', xml + '</testsuite></testsuites>');
process.exit(failed ? 1 : 0);
`;

/** Coverage "tool": writes an Istanbul summary with the percentage stored in coverage.txt. */
const COVERAGE = `const fs = require('fs'); const pct = Number(fs.readFileSync('coverage.txt', 'utf8'));
fs.mkdirSync('coverage', { recursive: true });
fs.writeFileSync('coverage/coverage-summary.json', JSON.stringify({ total: { statements: { pct }, branches: { pct }, functions: { pct }, lines: { pct } } }));
`;

const CALC = `const { identity } = require('dep');
exports.add = (a, b) => identity(a + b);
exports.mul = (a, b) => a + b; // bug: adds instead of multiplying
`;

const ADD_TEST = `const assert = require('assert'); const calc = require('../src/calc');
exports['adds'] = () => assert.strictEqual(calc.add(2, 3), 5);
exports['adds zero'] = () => assert.strictEqual(calc.add(2, 0), 2);
`;

const CONFIG = { gates: { 'gate.no-regression': { command: 'node run-tests.js', artifact: REPORT }, 'gate.coverage-no-drop': { command: 'node coverage.js' } } };

/** A committed project on `main`; node_modules is installed but ignored, like a real one. */
function repository() {
  const root = writeTree({
    'run-tests.js': RUNNER,
    'coverage.js': COVERAGE,
    'coverage.txt': '90',
    'src/calc.js': CALC,
    'tests/add.case.js': ADD_TEST,
    '.gitignore': 'node_modules/\ncoverage/\n',
    'node_modules/dep/index.js': 'exports.identity = (value) => value;',
  }, 'base-gates-');
  const git = (...args: string[]) => spawnSync('git', ['-C', root, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  git('init', '-q');
  git('checkout', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'base');
  return { root, git, write: (path: string, content: string) => writeFileSync(join(root, path), content) };
}

function context(root: string, cache?: BaselineCache): GateRunContext {
  const evidenceDir = mkdtempSync(join(tmpdir(), 'base-gates-evidence-'));
  return {
    runId: 'run-20261130T100000Z-abcdef',
    root,
    project: { name: 'demo', commit: null },
    environment: { platform: process.platform, arch: process.arch, node: process.version, ci: false },
    facts: { ecosystems: [], nodePackageManager: null, scripts: {}, lockfiles: [] },
    config: CONFIG,
    evidence: {
      write: (gate, name, content) => {
        writeFileSync(join(evidenceDir, `${gate}.${name}`), content);
        return { path: `evidence/${gate}.${name}`, checksum: `sha256:${'0'.repeat(64)}` };
      },
    },
    validate: (record) => validator.validate(RECORD, record),
    ...(cache ? { cache } : {}),
  };
}

async function gate(root: string, id: string, cache?: BaselineCache): Promise<GateRecord> {
  const report = await runGates({ gates: [], required: [id] }, context(root, cache));
  return report.records[0]!;
}

function expectGate(record: GateRecord, status: GateRecord['status'], reason: string | RegExp): void {
  expect(record.status, record.reason ?? '').toBe(status);
  if (typeof reason === 'string') expect(record.reason).toContain(reason);
  else expect(record.reason).toMatch(reason);
}

const memoryCache = (): BaselineCache & { store: Map<string, string> } => {
  const store = new Map<string, string>();
  return { store, read: (key) => store.get(key) ?? null, write: (key, value) => void store.set(key, value) };
};

describe('gate.no-regression', () => {
  it('should PASS when nothing changed, and when every base test still passes', async () => {
    const { root, write } = repository();

    expectGate(await gate(root, 'gate.no-regression'), 'PASS', 'nothing can regress');

    write('tests/mul.case.js', "const assert = require('assert'); exports['multiplies'] = () => assert.ok(true);\n");
    const record = await gate(root, 'gate.no-regression');
    expectGate(record, 'PASS', /2 passing test run\(s\) on main \([0-9a-f]{12}\) still pass; 1 new test/);
    expect(record.evidence.some((item) => item.summary?.checkout === 'base')).toBe(true);
  });

  it('should FAIL when a test that passed on the base now fails, and name it', async () => {
    const { root, write } = repository();
    write('src/calc.js', CALC.replace('identity(a + b)', 'identity(a - b)'));

    const record = await gate(root, 'gate.no-regression');
    expect(record.status).toBe('FAIL');
    expect(record.reason).toContain('1 now fail: add.case.js::adds');
    expect(record.reason).not.toContain('adds zero');
  });

  it('should FAIL when a passing test is deleted, unless the configuration allows it', async () => {
    const { root } = repository();
    rmSync(join(root, 'tests/add.case.js'));
    writeFileSync(join(root, 'tests/other.case.js'), 'exports.other = () => {};\n');

    const record = await gate(root, 'gate.no-regression');
    expect(record.status).toBe('FAIL');
    expect(record.reason).toContain('2 no longer run: add.case.js::adds; add.case.js::adds zero');
    expect(record.reason).toContain('gates["gate.no-regression"].allow');

    const ctx = context(root);
    ctx.config = { gates: { 'gate.no-regression': { ...CONFIG.gates['gate.no-regression'], allow: ['add.case.js::*'] } } };
    expect((await runGates({ gates: [], required: ['gate.no-regression'] }, ctx)).records[0]).toMatchObject({ status: 'PASS' });
  });

  it('should compare committed work on a branch with its merge base, and reuse a cached baseline', async () => {
    const { root, git, write } = repository();
    git('checkout', '-q', '-b', 'feature');
    write('src/calc.js', CALC.replace('identity(a + b)', 'identity(a + b + 1)'));
    git('commit', '-qam', 'break add');
    const cache = memoryCache();

    expect((await gate(root, 'gate.no-regression', cache)).reason).toContain('tests that passed on main');
    expect(cache.store.size).toBe(1);
    const again = await gate(root, 'gate.no-regression', cache);
    expect(again.status).toBe('FAIL');
    expect(again.evidence.some((item) => item.summary?.baseline === 'cached')).toBe(true);
    expect(again.evidence.some((item) => item.summary?.checkout === 'base')).toBe(false);
  });

  it('should be NOT_VERIFIED without a base branch, and leave no temporary checkout behind', async () => {
    const { root, git, write } = repository();
    git('branch', '-m', 'main', 'trunk');
    write('tests/x.case.js', 'exports.x = () => {};\n');

    expectGate(await gate(root, 'gate.no-regression'), 'NOT_VERIFIED', 'no base branch found');
    git('branch', '-m', 'trunk', 'main');
    await gate(root, 'gate.no-regression');
    expect(git('worktree', 'list').stdout.trim().split('\n')).toHaveLength(1);
  });
});

describe('gate.regression-proof', () => {
  const MUL_TEST = "const assert = require('assert'); const calc = require('../src/calc');\nexports['multiplies'] = () => assert.strictEqual(calc.mul(2, 3), 6);\n";

  it('should PASS when the new test fails on the code before the fix and passes after it', async () => {
    const { root, write } = repository();
    write('src/calc.js', CALC.replace('a + b; // bug: adds instead of multiplying', 'a * b;'));
    write('tests/mul.case.js', MUL_TEST);

    expectGate(await gate(root, 'gate.regression-proof'), 'PASS', '1 test(s) fail on main');
  });

  it('should FAIL a fix whose test also passes before the fix, and a fix without a test', async () => {
    const { root, write } = repository();
    write('src/calc.js', CALC.replace('a + b; // bug: adds instead of multiplying', 'a * b;'));

    expectGate(await gate(root, 'gate.regression-proof'), 'FAIL', 'no test file changed since main');

    write('tests/mul.case.js', "exports['always'] = () => {};\n");
    const record = await gate(root, 'gate.regression-proof');
    expect(record.status).toBe('FAIL');
    expect(record.reason).toContain('also pass on the code before the fix');
  });

  it('should FAIL when the new test still fails after the fix', async () => {
    const { root, write } = repository();
    write('tests/mul.case.js', MUL_TEST);

    const record = await gate(root, 'gate.regression-proof');
    expect(record.status).toBe('FAIL');
    expect(record.reason).toContain('fail before and after the fix: mul.case.js::multiplies');
  });

  it('should not count a test that fails on the base checkout for another reason as proof, and say so', async () => {
    const { root, git, write } = repository();
    // Passes in the project only: generated.txt is ignored by git, so the base checkout does not have it.
    write('tests/env.case.js', "const fs = require('fs'); exports.generated = () => { if (!fs.existsSync('generated.txt')) throw new Error('missing'); };\n");
    write('.gitignore', 'node_modules/\ncoverage/\ngenerated.txt\n');
    git('add', '.');
    git('commit', '-qm', 'env test');
    write('generated.txt', 'built');
    write('tests/mul.case.js', "exports['always'] = () => {};\n");

    const proof = await gate(root, 'gate.regression-proof');
    expect(proof.status).toBe('FAIL');
    expect(proof.reason).toContain('1 test(s) that also fail on the unmodified base were not counted: env.case.js::generated');
    expectGate(await gate(root, 'gate.no-regression'), 'PASS', '1 test(s) failed on the base checkout and were not compared');
  });

  it('should be NOT_VERIFIED when the new test cannot run on the code before the fix', async () => {
    const { root, write } = repository();
    write('src/sub.js', 'exports.sub = (a, b) => a - b;\n');
    write('tests/sub.case.js', "const assert = require('assert'); const { sub } = require('../src/sub');\nexports.subtracts = () => assert.strictEqual(sub(3, 1), 2);\n");

    const record = await gate(root, 'gate.regression-proof');
    expect(record.status).toBe('NOT_VERIFIED');
    expect(record.reason).toContain('could not measure main');
    expect(record.reason).toContain('with the changed test files');
  });
});

describe('gate.coverage-no-drop', () => {
  it('should PASS a drop within 0.5 points and FAIL a larger one', async () => {
    const { root, write } = repository();
    write('coverage.txt', '89.6');
    expectGate(await gate(root, 'gate.coverage-no-drop'), 'PASS', 'lines 90% → 89.6% (-0.4)');

    write('coverage.txt', '85');
    const record = await gate(root, 'gate.coverage-no-drop');
    expect(record.status).toBe('FAIL');
    expect(record.reason).toContain('lines 90% → 85% (-5)');
  });
});

describe('profiles', () => {
  it('should require the regression gates in the strict profile only', () => {
    const root = writeTree({ 'README.md': 'demo' });
    const regression = ['gate.no-regression', 'gate.regression-proof', 'gate.coverage-no-drop'];

    expect(requiredGates(root, 'profile.strict', {}).gates).toEqual(expect.arrayContaining(regression));
    for (const profile of ['profile.starter', 'profile.standard']) {
      expect(requiredGates(root, profile, {}).gates.filter((id) => regression.includes(id)), profile).toEqual([]);
    }
  });
});
