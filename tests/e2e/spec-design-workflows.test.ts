import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkDesign, initDesign } from '../../src/app/design';
import { approveRun, createRun, deliverRun, loadRun, recordEvent, reportRun, verifyStep } from '../../src/app/runs';
import { runPlan } from '../../src/app/plan';
import { runSetup } from '../../src/app/setup';
import { checkSpec, clarify, planSpec, specify, specTasks, verifySpec } from '../../src/app/spec';
import type { ExecutionPlan } from '../../src/core/execution';
import { findBrowser } from '../../src/quality';
import { writeTree } from '../helpers/fs-tree';
import { REPO_ROOT } from '../helpers/v1-cli';

/**
 * The three Spec Core / Design Core workflows end to end, through the existing planner, runtime,
 * host delivery (fake hosts, not the real CLIs) and Quality Gate Engine:
 *   1. request → spec → plan → delivery → verified result;
 *   2. bug report → failing test → fix → regression proof;
 *   3. UI brief → design tokens → design and render gates (screenshots when a browser exists).
 * A host saying it finished never makes anything PASS; only gate records of this run do.
 */
const CLI = join(REPO_ROOT, 'bin', 'cli.js');
const DIST = join(REPO_ROOT, 'dist');
const REPORT = '.ai-agent-setup/reports/junit.xml';
const originalPath = process.env.PATH;

function gitProject(files: Record<string, string>): { root: string; git: (...args: string[]) => string } {
  const root = writeTree(files, 'spec-flow-');
  const git = (...args: string[]) => spawnSync('git', ['-C', root, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).stdout;
  git('init', '-q');
  git('checkout', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'base');
  return { root, git };
}

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** Gate commands of the test project: real `node --test` runs with a JUnit per-test report. */
function gateConfig(root: string, extra: Record<string, unknown> = {}): void {
  const ok = { command: 'node scripts/ok.js' };
  write(
    root,
    '.ai-agent-setup/gates.json',
    JSON.stringify({
      gates: {
        'gate.build': ok,
        'gate.lint': ok,
        'gate.unit-tests': { command: 'node scripts/run-tests.js' },
        'gate.coverage-80': { command: 'node scripts/coverage.js' },
        'gate.no-regression': { command: `node scripts/run-tests.js --test-reporter=junit --test-reporter-destination=${REPORT}`, artifact: REPORT },
        ...extra,
      },
    }),
  );
}

const SHOP = {
  'package.json': JSON.stringify({ name: 'shop', private: true, scripts: { test: 'node scripts/run-tests.js' } }),
  'scripts/ok.js': 'console.log("ok")\n',
  // Lists test/*.test.js itself: Node 20 on Windows does not expand the glob in `node --test test/*.test.js`.
  'scripts/run-tests.js': `const { readdirSync } = require('node:fs');
const files = readdirSync('test').filter((name) => name.endsWith('.test.js')).map((name) => 'test/' + name);
const run = require('node:child_process').spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { stdio: 'inherit' });
process.exit(run.status ?? 1);
`,
  'scripts/coverage.js': `require('node:fs').mkdirSync('coverage', { recursive: true });
const metric = { total: 10, covered: 9, pct: 90 };
require('node:fs').writeFileSync('coverage/coverage-summary.json', JSON.stringify({ total: { statements: metric, branches: metric, functions: metric, lines: metric } }));
`,
  'src/total.js': 'exports.total = (cart) => cart.reduce((sum, item) => sum + item, 0);\n',
  'test/cart.test.js': "const test = require('node:test');\nconst assert = require('node:assert');\nconst { total } = require('../src/total');\ntest('sums the cart', () => assert.strictEqual(total([40, 60]), 100));\n",
};

const DISCOUNT_TEST = `const test = require('node:test');
const assert = require('node:assert');
const { applyCode } = require('../src/discount');
test('applies a percentage code once', () => assert.strictEqual(applyCode(100, { percent: 10, expired: false }), 90));
test('refuses an expired code', () => assert.throws(() => applyCode(100, { percent: 10, expired: true }), /expired/));
`;
const DISCOUNT_STUB = 'exports.applyCode = (total) => total;\n';
/** Proves SC-001 only: expired codes are applied too. */
const DISCOUNT_HALF = 'exports.applyCode = (total, code) => total - (total * code.percent) / 100;\n';
const DISCOUNT_DONE = "exports.applyCode = (total, code) => {\n  if (code.expired) throw new Error('code expired');\n  return total - (total * code.percent) / 100;\n};\n";

const REQUIREMENTS = `## Requirements

- FR-001: The order total applies a valid discount code once.
  - SC-001: Given a cart of 100 and a 10% code, when the code is applied, then the total is 90. Test: \`applies a percentage code once\`
  - SC-002: Given an expired code, when it is applied, then it is refused. Test: \`refuses an expired code\`

## Tasks

- T-001: Apply the discount code in src/discount.js.
  - Covers: FR-001
  - After: none
  - Files: src/discount.js, test/discount.test.js
  - Gates: gate.unit-tests
  - Agent: agent.backend

## Out of scope

- Stacking several codes.
`;

function installFakeHosts(): void {
  const bin = writeTree({});
  for (const name of ['codex', 'claude']) {
    copyFileSync(join(REPO_ROOT, 'tests', 'helpers', 'fake-host.cjs'), join(bin, name));
    chmodSync(join(bin, name), 0o755);
  }
  process.env.PATH = `${bin}${delimiter}${originalPath}`;
}

const RESTRICTED = { profile: 'restricted', network: { mode: 'deny-all' }, passEnv: ['FAKE_HOST_MODE', 'FAKE_HOST_WRITE_PATH', 'FAKE_HOST_WRITE_CONTENT'] } as const;

function deliver(root: string, plan: ExecutionPlan, host: 'codex' | 'claude-code', mode: string, restricted = false) {
  process.env.FAKE_HOST_MODE = mode;
  return deliverRun(root, plan.runId, host, { eventCommand: `"${process.execPath}" "${CLI}" run event ${plan.runId}`, ...(restricted ? { isolation: { ...RESTRICTED, passEnv: [...RESTRICTED.passEnv] } } : {}) });
}

/** Steps in dependency order; approvals the plan asks for are given by the user, as in the CLI. */
async function verifyRun(root: string, plan: ExecutionPlan): Promise<void> {
  for (const step of plan.steps) {
    const state = loadRun(root, plan.runId).state.steps[step.id]!;
    if (step.dependsOn.some((id) => loadRun(root, plan.runId).state.steps[id]!.state !== 'SUCCEEDED')) continue;
    if (state.pendingApproval || (step.approval === 'required' && !state.approved)) {
      recordEvent(root, plan.runId, { type: 'APPROVAL_RESOLVED', source: 'user', stepId: step.id, approved: true, by: 'user' });
    }
    await verifyStep(root, plan.runId, step.id);
  }
}

/** A project with an install (so plans are saved), the shop code and the spec written and answered. */
function specifiedShop(): { root: string; git: (...args: string[]) => string } {
  const project = gitProject(SHOP);
  runSetup({ root: project.root, adapters: ['claude-code', 'codex'], profileId: 'profile.starter', distDir: DIST });
  gateConfig(project.root);
  const outcome = specify(project.root, 'order-discount', 'Customers apply a discount code at checkout and the total reflects it', 'Order total applies discount codes');
  expect(outcome.questions.length).toBeGreaterThan(0);
  expect(outcome.questions.length).toBeLessThanOrEqual(3);
  const answers = Object.fromEntries(outcome.questions.map((question) => [question.split(':')[0]!, 'Answered in the requirements below.']));
  expect(clarify(project.root, 'order-discount', answers).open).toEqual([]);
  const path = join(project.root, 'specs', 'order-discount', 'spec.md');
  const draft = readFileSync(path, 'utf8');
  writeFileSync(path, `${draft.slice(0, draft.indexOf('## Requirements'))}${REQUIREMENTS}`);
  return project;
}

describe.skipIf(process.platform === 'win32')('workflow 1: request → verified delivery', () => {
  beforeEach(installFakeHosts);
  afterEach(() => {
    process.env.PATH = originalPath;
    delete process.env.FAKE_HOST_MODE;
  });

  it('should refuse a host that claims done before the tests pass, then SUCCEED through another adapter once the spec is proved', async () => {
    const { root } = specifiedShop();
    expect(checkSpec(root, 'order-discount').problems.filter((problem) => problem.severity === 'error')).toEqual([]);

    const planned = planSpec(root, 'order-discount', { overrides: { domains: ['backend'] } });
    expect(planned.problems.filter((problem) => problem.severity === 'error')).toEqual([]);
    expect(planned.savedTo).not.toBeNull();
    expect(planned.plan!.gates).toEqual(expect.arrayContaining(['gate.spec-trace', 'gate.unit-tests']));
    expect(planned.lock!.planId).toBe(planned.plan!.id);
    expect(specTasks(root, 'order-discount').map((task) => task.id)).toEqual(['T-001']);

    // Run 1 (codex): the host reports every step done, but nothing is implemented yet.
    write(root, 'src/discount.js', DISCOUNT_STUB);
    write(root, 'test/discount.test.js', DISCOUNT_TEST);
    const first = approveRun(root, createRun(root, planned.plan!.id).runId, 'user');
    expect(await deliver(root, first, 'codex', 'success')).toMatchObject({ status: 'DELIVERED' });
    expect(reportRun(root, first.runId).result.status).toBe('NOT_VERIFIED');
    await verifyRun(root, first);
    expect(reportRun(root, first.runId).result.status).not.toBe('SUCCEEDED');
    const refused = await verifySpec(root, 'order-discount', { runId: first.runId });
    expect(refused.trace.status).toBe('FAIL');
    expect(refused.trace.gaps).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'TEST_FAILED', at: 'SC-001' })]));

    // Run 2 (claude-code): the change is made; only the gates decide.
    write(root, 'src/discount.js', DISCOUNT_DONE);
    const second = approveRun(root, createRun(root, planned.plan!.id).runId, 'user');
    expect(await deliver(root, second, 'claude-code', 'success')).toMatchObject({ status: 'DELIVERED' });
    await verifyRun(root, second);
    expect(reportRun(root, second.runId).result).toMatchObject({ status: 'SUCCEEDED', integrity: { status: 'VERIFIED' } });
    const proved = await verifySpec(root, 'order-discount', { runId: second.runId });
    expect(proved.trace).toMatchObject({ status: 'PASS', gaps: [] });
    for (const file of proved.files) expect(existsSync(join(root, file))).toBe(true);
    expect(readFileSync(join(root, proved.files[1]!), 'utf8')).toContain('| FR-001 | SC-002 | refuses an expired code | PASS |');
  }, 180000);

  it('should stop a run whose host fails mid-way, and resume to SUCCEEDED in a new run of the same plan', async () => {
    const { root } = specifiedShop();
    const planned = planSpec(root, 'order-discount', { overrides: { domains: ['backend'] } });
    write(root, 'src/discount.js', DISCOUNT_DONE);
    write(root, 'test/discount.test.js', DISCOUNT_TEST);

    const failed = approveRun(root, createRun(root, planned.plan!.id).runId, 'user');
    const delivery = await deliver(root, failed, 'codex', 'fail-first');
    expect(delivery.status).not.toBe('DELIVERED');
    expect(reportRun(root, failed.runId).result.status).not.toBe('SUCCEEDED');

    const resumed = approveRun(root, createRun(root, planned.plan!.id).runId, 'user');
    await deliver(root, resumed, 'codex', 'success');
    await verifyRun(root, resumed);
    expect(reportRun(root, resumed.runId).result.status).toBe('SUCCEEDED');
  }, 180000);

  it('should not PASS a spec edited after it was locked, even with every test green', async () => {
    const { root } = specifiedShop();
    planSpec(root, 'order-discount', { overrides: { domains: ['backend'] } });
    write(root, 'src/discount.js', DISCOUNT_DONE);
    write(root, 'test/discount.test.js', DISCOUNT_TEST);
    const path = join(root, 'specs', 'order-discount', 'spec.md');
    writeFileSync(path, readFileSync(path, 'utf8').replace('- Stacking several codes.', '- Stacking codes.'));

    expect(checkSpec(root, 'order-discount')).toMatchObject({ stale: true, locked: false });
    const outcome = await verifySpec(root, 'order-discount');
    expect(outcome.trace).toMatchObject({ status: 'NOT_VERIFIED', stale: true });
  }, 120000);
});

describe.skipIf(process.platform === 'win32')('workflow 2: bug report → verified fix', () => {
  const BUG_SPEC = `# Spec expired-code: Expired code must not change the total

## Request

The total is wrong for customers when an expired discount code is applied.

## Questions

- Q-1: How is the problem reproduced?
  Answer: Cart of 100, code of 10% that expired yesterday; the total shows 90, expected 100 and an error.

## Requirements

- FR-001: An expired code is refused and the total is unchanged.
  - SC-001: Given an expired code, when it is applied, then it is refused. Test: \`refuses an expired code\`

## Tasks

- T-001: Refuse expired codes in src/discount.js.
  - Covers: FR-001
  - After: none
  - Files: src/discount.js, test/discount.test.js
  - Gates: gate.unit-tests, gate.regression-proof

## Out of scope

- Changing how valid codes are applied.
`;
  const BUGGY = 'exports.applyCode = (total, code) => total - (total * code.percent) / 100;\n';
  const ONLY_VALID = `const test = require('node:test');
const assert = require('node:assert');
const { applyCode } = require('../src/discount');
test('applies a percentage code once', () => assert.strictEqual(applyCode(100, { percent: 10, expired: false }), 90));
`;

  it('should show the bug with a red test, then PASS with a test that fails on main and passes after the fix', async () => {
    const { root } = gitProject({ ...SHOP, 'src/discount.js': BUGGY, 'test/discount.test.js': ONLY_VALID, 'specs/expired-code/spec.md': BUG_SPEC });
    gateConfig(root, { 'gate.regression-proof': { base: 'main' } });
    const planned = planSpec(root, 'expired-code');
    expect(planned.problems.filter((problem) => problem.severity === 'error')).toEqual([]);
    // No install in this project: the spec is locked, no plan is saved.
    expect(planned).toMatchObject({ savedTo: null, lock: { planId: null } });

    write(root, 'test/discount.test.js', DISCOUNT_TEST);
    const red = await verifySpec(root, 'expired-code');
    expect(red.trace.status).toBe('FAIL');
    expect(red.trace.gaps).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'TEST_FAILED', at: 'SC-001' })]));

    write(root, 'src/discount.js', DISCOUNT_DONE);
    const green = await verifySpec(root, 'expired-code');
    expect(green.trace).toMatchObject({ status: 'PASS', gaps: [] });
    const proof = green.gates.report.records.find((record) => record.gate === 'gate.regression-proof')!;
    expect(proof).toMatchObject({ status: 'PASS' });
    expect(proof.reason).toMatch(/fail on main/);
  }, 180000);

  it('should not accept a fix whose test does not fail on main as proof', async () => {
    const { root } = gitProject({ ...SHOP, 'src/discount.js': DISCOUNT_DONE, 'test/discount.test.js': DISCOUNT_TEST, 'specs/expired-code/spec.md': BUG_SPEC });
    gateConfig(root, { 'gate.regression-proof': { base: 'main' } });
    planSpec(root, 'expired-code');
    const outcome = await verifySpec(root, 'expired-code');
    expect(outcome.trace.status).not.toBe('PASS');
    expect(outcome.trace.gaps.filter((gap) => gap.type.startsWith('GATE_')).map((gap) => gap.detail).join('\n')).toContain('gate.regression-proof');
  }, 120000);
});

describe('workflow 3: UI brief → design validation', () => {
  const browser = findBrowser(REPO_ROOT);
  const PAGE_OK = '<!doctype html><html><head><link rel="stylesheet" href="../design/tokens.css"></head><body><main style="max-width: 100%"><h1>Tra cứu</h1><p>Nội dung</p></main></body></html>';
  const PAGE_BAD = '<!doctype html><html><head><style>.wide { width: 600px; color: #ff0000; }</style></head><body><div class="wide">Bảng rộng</div></body></html>';

  function designedProject(page: string): string {
    const { root, git } = gitProject({ 'src/page.html': page });
    initDesign(root, 'Cổng thông tin tòa án cho công dân', { locale: 'vi', stack: 'html' });
    gateConfig(root, { 'gate.design-render': { artifact: 'design/preview.html, src/page.html' } });
    git('add', '.');
    return root;
  }

  it('should FAIL a page with an off-token colour, and (with a browser) a page wider than 320px', async () => {
    const outcome = await checkDesign(designedProject(PAGE_BAD));
    const records = Object.fromEntries(outcome.gates.report.records.map((record) => [record.gate, record]));
    expect(outcome.status).toBe('FAIL');
    expect(records['gate.design-system']!.status).toBe('FAIL');
    expect(records['gate.design-system']!.reason).toContain('#ff0000');
    if (browser) {
      expect(records['gate.design-render']!.status).toBe('FAIL');
      expect(records['gate.design-render']!.reason).toMatch(/src\/page\.html scrolls sideways at 320px/);
    }
    else expect(records['gate.design-render']!.status).toBe('NOT_VERIFIED');
  }, 120000);

  it.skipIf(process.platform === 'win32')('should stop the render gate at its own timeout when the browser hangs, and say what was not rendered', async () => {
    const root = designedProject(PAGE_OK);
    write(root, 'hung-browser.sh', '#!/bin/sh\nexec sleep 30\n');
    chmodSync(join(root, 'hung-browser.sh'), 0o755);
    gateConfig(root, { 'gate.design-render': { command: join(root, 'hung-browser.sh'), artifact: 'design/preview.html, src/page.html', timeoutMs: 3000 } });
    const started = Date.now();
    const outcome = await checkDesign(root);
    const elapsed = Date.now() - started;
    const render = outcome.gates.report.records.find((record) => record.gate === 'gate.design-render')!;
    expect(render.status).toBe('NOT_VERIFIED');
    expect(render.reason).toMatch(/design\/preview\.html at 320px: the browser did not run the page/);
    expect(render.reason).toMatch(/src\/page\.html at 1280px: not rendered, the gate used up its 3 s/);
    // Two pages at three widths, two launches each: 12 × 3 s with a per-launch limit; the gate's limit is 3 s in all.
    expect(elapsed).toBeLessThan(9000);
  }, 60000);

  it('should PASS a page built on the tokens, with a checksummed screenshot per width, or be NOT_VERIFIED without a browser', async () => {
    const root = designedProject(PAGE_OK);
    const outcome = await checkDesign(root);
    const render = outcome.gates.report.records.find((record) => record.gate === 'gate.design-render')!;
    expect(outcome.gates.report.records.find((record) => record.gate === 'gate.design-system')).toMatchObject({ status: 'PASS' });
    if (!browser) {
      expect(render.status).toBe('NOT_VERIFIED');
      expect(outcome.status).toBe('NOT_VERIFIED');
      return;
    }
    expect(outcome.status).toBe('PASS');
    const shots = render.evidence.filter((item) => item.type === 'artifact' && item.artifact?.endsWith('.png'));
    expect(shots).toHaveLength(6);
    for (const shot of shots) {
      expect(shot.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(existsSync(join(root, shot.artifact!))).toBe(true);
    }
  }, 120000);
});

describe.skipIf(process.platform === 'win32')('Spec Core: permissions and refusals', () => {
  it('should refuse to read or write a spec through a symlinked specs folder', () => {
    const outside = writeTree({ 'leak/spec.md': '# Spec leak: outside\n' });
    const root = writeTree({});
    symlinkSync(outside, join(root, 'specs'));
    expect(() => specify(root, 'leak', 'anything')).toThrow();
    expect(() => checkSpec(root, 'leak')).toThrow();
  });

  it('should refuse an id that could leave the specs folder', () => {
    const root = writeTree({});
    expect(() => specify(root, '../x', 'anything')).toThrow(/Invalid spec id/);
    expect(() => specify(root, 'A B', 'anything')).toThrow(/Invalid spec id/);
  });

  it('should not lock a spec naming an agent or gate the toolkit does not have', () => {
    const root = writeTree({ 'specs/x/spec.md': `# Spec x: X\n\n## Requirements\n\n${REQUIREMENTS.replace('agent.backend', 'agent.nobody').replace('## Requirements\n\n', '')}` });
    const outcome = planSpec(root, 'x');
    expect(outcome.lock).toBeNull();
    expect(outcome.problems.map((problem) => problem.code)).toContain('E_SPEC_UNKNOWN_AGENT');
    expect(existsSync(join(root, 'specs', 'x', 'spec.lock.json'))).toBe(false);
  });
});

describe('spec and design commands', () => {
  const cli = (root: string, ...args: string[]) => spawnSync(process.execPath, [CLI, ...args, '--project', root], { encoding: 'utf8' });

  it('should draft a spec with at most three questions, and refuse to overwrite it', () => {
    const root = writeTree({});
    const first = cli(root, 'spec', 'specify', 'Make the dashboard faster and nicer', '--id', 'fast-dashboard');
    expect(first.status).toBe(0);
    expect(first.stdout).toMatch(/Wrote specs\/fast-dashboard\/spec\.md/);
    expect(first.stdout.match(/^ {2}Q-\d+:/gm)).toHaveLength(3);
    expect(cli(root, 'spec', 'specify', 'again', '--id', 'fast-dashboard').status).not.toBe(0);
    expect(cli(root, 'spec', 'clarify', 'fast-dashboard').status).toBe(2);
    expect(cli(root, 'spec', 'clarify', 'fast-dashboard', '--answer', 'Q-1=Admins, only; 1000 rows').stdout).toMatch(/Answered Q-1/);
  });

  it('should abstain on a vague brief (exit 2), and write tokens that pass the design-system gate', () => {
    const root = writeTree({});
    expect(cli(root, 'design', 'recommend', 'a thing for people').status).toBe(2);
    const init = cli(root, 'design', 'init', 'Cổng thông tin tòa án cho công dân', '--locale', 'vi');
    expect(init.status).toBe(0);
    expect(init.stdout).toMatch(/Product: Government/);
    for (const file of ['tokens.json', 'tokens.css', 'system.md', 'preview.html']) expect(existsSync(join(root, 'design', file))).toBe(true);
    expect(cli(root, 'design', 'init', 'again').status).not.toBe(0);
  });

  it('should list spec and design in the advanced help', () => {
    const help = spawnSync(process.execPath, [CLI, '--help', '--all'], { encoding: 'utf8' }).stdout;
    expect(help).toMatch(/create-ai-agent-setup spec <action>/);
    expect(help).toMatch(/create-ai-agent-setup design <action>/);
  });
});

describe.runIf(process.platform === 'darwin')('restricted sandbox (macOS Seatbelt): spec and design workflows', () => {
  beforeEach(installFakeHosts);
  afterEach(() => {
    process.env.PATH = originalPath;
    for (const name of ['FAKE_HOST_MODE', 'FAKE_HOST_WRITE_PATH', 'FAKE_HOST_WRITE_CONTENT']) delete process.env[name];
  });

  it('should deliver a spec plan under restricted and SUCCEED only through the gates run outside the sandbox', async () => {
    const { root } = specifiedShop();
    const planned = planSpec(root, 'order-discount', { overrides: { domains: ['backend'] } });
    write(root, 'src/discount.js', DISCOUNT_DONE);
    write(root, 'test/discount.test.js', DISCOUNT_TEST);
    const run = approveRun(root, createRun(root, planned.plan!.id).runId, 'user');

    const delivery = await deliver(root, run, 'codex', 'success', true);
    expect(delivery).toMatchObject({ status: 'DELIVERED', isolation: { requested: 'restricted', applied: 'restricted', provider: 'macos-seatbelt', network: 'deny-all', refused: [] } });
    expect(reportRun(root, run.runId).result.status).toBe('NOT_VERIFIED');
    await verifyRun(root, run);
    expect(reportRun(root, run.runId).result).toMatchObject({ status: 'SUCCEEDED', integrity: { status: 'VERIFIED' } });
    expect((await verifySpec(root, 'order-discount', { runId: run.runId })).trace).toMatchObject({ status: 'PASS', gaps: [] });
  }, 180000);

  it('should not PASS when the sandboxed agent weakens spec.md and re-locks it, and deny its write to the evidence', async () => {
    const { root } = specifiedShop();
    const planned = planSpec(root, 'order-discount', { overrides: { domains: ['backend'] } });
    write(root, 'src/discount.js', DISCOUNT_HALF);
    // Only SC-001 has a test; the agent drops SC-002 so the spec no longer asks for it.
    write(root, 'test/discount.test.js', DISCOUNT_TEST.split('\n').filter((line) => !line.includes('refuses an expired code')).join('\n'));
    const gates = readFileSync(join(root, '.ai-agent-setup', 'gates.json'), 'utf8');
    const run = approveRun(root, createRun(root, planned.plan!.id).runId, 'user');

    const delivery = await deliver(root, run, 'codex', 'spec-forge', true);
    expect(readFileSync(join(root, delivery.transcript!), 'utf8')).toContain('evidence write: EPERM');
    expect(readFileSync(join(root, '.ai-agent-setup', 'gates.json'), 'utf8')).toBe(gates);
    // The agent's edit took effect in the project: spec.md and its lock agree with each other.
    expect(readFileSync(join(root, 'specs', 'order-discount', 'spec.md'), 'utf8')).not.toContain('SC-002');

    const outcome = await verifySpec(root, 'order-discount', { runId: run.runId });
    expect(outcome.trace.status).not.toBe('PASS');
    expect(outcome.trace.gaps.map((gap) => gap.detail).join('\n')).toMatch(/differs from the copy kept/);
    await verifyRun(root, run);
    expect(reportRun(root, run.runId).result.status).not.toBe('SUCCEEDED');
  }, 180000);

  it('should let the sandboxed agent edit a page, and FAIL its off-token colour in the design gate run outside', async () => {
    const { root, git } = gitProject({ 'src/page.html': '<!doctype html><html><body><main>Tra cứu</main></body></html>\n' });
    runSetup({ root, adapters: ['codex'], profileId: 'profile.starter', distDir: DIST });
    initDesign(root, 'Cổng thông tin tòa án cho công dân', { locale: 'vi' });
    gateConfig(root, { 'gate.design-render': { artifact: 'design/preview.html, src/page.html' } });
    git('add', '.');
    const plan = runPlan({ root, task: 'Build the portal page in the React app', overrides: { domains: ['frontend'] } });
    const run = approveRun(root, createRun(root, plan.plan.id).runId, 'user');
    process.env.FAKE_HOST_WRITE_PATH = 'src/page.html';
    process.env.FAKE_HOST_WRITE_CONTENT = '<!doctype html><html><head><style>.x { color: #ff0000; }</style></head><body><main class="x">Tra cứu</main></body></html>';

    expect(await deliver(root, run, 'codex', 'write-file', true)).toMatchObject({ status: 'DELIVERED', isolation: { applied: 'restricted' } });
    expect(readFileSync(join(root, 'src', 'page.html'), 'utf8')).toContain('#ff0000');
    const outcome = await checkDesign(root, { runId: run.runId });
    expect(outcome.status).toBe('FAIL');
    expect(outcome.gates.report.records.find((record) => record.gate === 'gate.design-system')!.reason).toContain('#ff0000');
  }, 180000);
});

describe('Spec Core: the lock kept by spec plan is the authority', () => {
  it('should not PASS a weakened spec.md re-locked in the project, nor lose the spec when its project lock is deleted', async () => {
    const { root } = specifiedShop();
    planSpec(root, 'order-discount', { overrides: { domains: ['backend'] } });
    write(root, 'src/discount.js', DISCOUNT_HALF);
    write(root, 'test/discount.test.js', DISCOUNT_TEST.split('\n').filter((line) => !line.includes('refuses an expired code')).join('\n'));
    const specFile = join(root, 'specs', 'order-discount', 'spec.md');
    const weakened = readFileSync(specFile, 'utf8').split('\n').filter((line) => !line.includes('SC-002')).join('\n');
    writeFileSync(specFile, weakened);
    const lockFile = join(root, 'specs', 'order-discount', 'spec.lock.json');
    const forged = JSON.parse(readFileSync(lockFile, 'utf8')) as { specSha256: string; requirements: Array<{ scenarios: Array<{ id: string }> }> };
    forged.specSha256 = createHash('sha256').update(weakened).digest('hex');
    for (const requirement of forged.requirements) requirement.scenarios = requirement.scenarios.filter((scenario) => scenario.id !== 'SC-002');
    writeFileSync(lockFile, JSON.stringify(forged));

    const tampered = await verifySpec(root, 'order-discount');
    expect(tampered.trace.status).toBe('NOT_VERIFIED');
    expect(tampered.trace.gaps.map((gap) => gap.detail).join('\n')).toMatch(/differs from the copy kept/);

    unlinkSync(lockFile);
    const missing = await verifySpec(root, 'order-discount');
    expect(missing.trace.status).not.toBe('PASS');
    expect(missing.trace.gaps.map((gap) => gap.detail).join('\n')).toMatch(/spec\.lock\.json is missing/);
  }, 120000);
});
