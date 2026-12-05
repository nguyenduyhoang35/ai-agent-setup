import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runQualityGates } from '../../src/app/gates';
import { checkSpec, planSpec, readLock, specify, verifySpec } from '../../src/app/spec';
import { applyProjectChange, archiveChange, proposeChange, reviewProjectChange, verifyProjectChange } from '../../src/app/spec-change';
import { analyzeProjectSpec, baseline, buildTaskContext, checkpointTask, discover, resume, specImpact, workflow, writeConstitution } from '../../src/app/spec-intel';
import { bodyOf, bodyDigest, parseSpec } from '../../src/core/spec';
import { readLatestHandoff, writeHandoff } from '../../src/app/handoff';
import { decideMemory, proposeMemory } from '../../src/app/memory';
import { parseEvidence } from '../../src/core/memory';
import { SchemaValidator } from '../../src/registry';
import { writeTree } from '../helpers/fs-tree';
import { REPO_ROOT } from '../helpers/v1-cli';

/**
 * Spec intelligence end to end on a real project with real `node --test` runs:
 *   greenfield (constitution → spec → analysis → lock v2 → context → checkpoints → gates),
 *   brownfield (discover → baseline → impact),
 *   change-driven (propose → review → apply → verify FAIL → implement → verify PASS → archive),
 *   and the agent adapters. Only gate records decide PASS; checkpoints are claims.
 */
const CLI = join(REPO_ROOT, 'bin', 'cli.js');
const REPORT = '.ai-agent-setup/reports/junit.xml';
const schemas = new SchemaValidator(join(REPO_ROOT, 'catalog', 'schemas'));
const schema = (name: string, value: unknown) => schemas.validate(`urn:ai-agent-setup:contracts:v1:${name}`, value);

const SHOP = {
  'package.json': JSON.stringify({ name: 'shop', private: true, scripts: { test: 'node scripts/run-tests.js' } }),
  'scripts/run-tests.js': `const { readdirSync } = require('node:fs');
const files = readdirSync('test').filter((name) => name.endsWith('.test.js')).map((name) => 'test/' + name);
const run = require('node:child_process').spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { stdio: 'inherit' });
process.exit(run.status ?? 1);
`,
  'src/total.js': 'exports.total = (cart) => cart.reduce((sum, item) => sum + item, 0);\n',
  'test/cart.test.js': "const test = require('node:test');\nconst assert = require('node:assert');\nconst { total } = require('../src/total');\ntest('sums the cart', () => assert.strictEqual(total([40, 60]), 100));\n",
  '.ai-agent-setup/gates.json': JSON.stringify({
    gates: {
      'gate.unit-tests': { command: 'node scripts/run-tests.js' },
      'gate.no-regression': { command: `node scripts/run-tests.js --test-reporter=junit --test-reporter-destination=${REPORT}`, artifact: REPORT },
    },
  }),
};

const SPEC = `# Spec order-discount: Order total applies discount codes

## Request

Customers apply a discount code at checkout and the total reflects it.

## Requirements

- FR-001: A customer applies a valid discount code once and the order total reflects it.
  - SC-001: Given a cart of 100 and a 10% code, when the code is applied, then the total is 90. Test: \`applies a percentage code once\`
  - SC-002: Given an expired code, when it is applied, then it is refused with an error. Test: \`refuses an expired code\`
- NFR-001: Applying a code to a cart of 1000 items completes within 50 milliseconds.
  - SC-003: Given 1000 items, when a code is applied, then it completes within 50 milliseconds. Test: \`applies a code to 1000 items within 50 ms\`

## Scope

- Percentage codes at checkout.

## Assumptions

- A-001: Codes are validated before they reach the total.
  - Confirmed: product owner

## Tasks

- T-001: Apply the discount code in src/discount.js.
  - Covers: FR-001, NFR-001
  - After: none
  - Files: src/discount.js, test/discount.test.js
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: S

## Out of scope

- Stacking several codes.
`;

const DISCOUNT_TEST = `const test = require('node:test');
const assert = require('node:assert');
const { applyCode } = require('../src/discount');
test('applies a percentage code once', () => assert.strictEqual(applyCode(100, { percent: 10, expired: false }), 90));
test('refuses an expired code', () => assert.throws(() => applyCode(100, { percent: 10, expired: true }), /expired/));
test('applies a code to 1000 items within 50 ms', () => {
  const started = Date.now();
  for (let i = 0; i < 1000; i++) applyCode(100, { percent: 10, expired: false });
  assert.ok(Date.now() - started < 50);
});
`;
const DISCOUNT_DONE = "exports.applyCode = (total, code) => {\n  if (code.expired) throw new Error('code expired');\n  return total - (total * code.percent) / 100;\n};\n";
const FIXED_TEST = "const test = require('node:test');\nconst assert = require('node:assert');\nconst { applyCode } = require('../src/discount');\ntest('applies a fixed amount code', () => assert.strictEqual(applyCode(100, { amount: 15, expired: false }), 85));\n";
const DISCOUNT_FIXED = "exports.applyCode = (total, code) => {\n  if (code.expired) throw new Error('code expired');\n  if (code.amount !== undefined) return Math.max(0, total - code.amount);\n  return total - (total * code.percent) / 100;\n};\n";

function gitProject(files: Record<string, string>): { root: string; git: (...args: string[]) => string } {
  const root = writeTree(files, 'spec-intel-');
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

const cli = (root: string, ...args: string[]) => spawnSync(process.execPath, [CLI, ...args, '--project', root], { encoding: 'utf8' });
/** Status of the named gates (the run also includes the gates the project's profile requires). */
const statuses = async (root: string, gates: string[]) => Object.fromEntries((await runQualityGates({ root, gates })).report.records.filter((record) => gates.includes(record.gate)).map((record) => [record.gate, record.status]));

/** A project whose spec order-discount is written, locked and implemented. */
function lockedShop(): { root: string; git: (...args: string[]) => string } {
  const project = gitProject(SHOP);
  specify(project.root, 'order-discount', 'Customers apply a discount code at checkout and the total reflects it');
  write(project.root, 'specs/order-discount/spec.md', SPEC);
  expect(planSpec(project.root, 'order-discount').lock).not.toBeNull();
  write(project.root, 'src/discount.js', DISCOUNT_DONE);
  write(project.root, 'test/discount.test.js', DISCOUNT_TEST);
  return project;
}

describe('greenfield: constitution → spec → lock v2 → context → checkpoints → gates', () => {
  it('should lock a ready spec with its constitution, give each task a minimal context, and keep checkpoints as claims only', async () => {
    const { root } = gitProject(SHOP);
    expect(cli(root, 'spec', 'constitution').status).toBe(0);
    expect(() => writeConstitution(root)).toThrow(/already exists/);
    specify(root, 'order-discount', 'Customers apply a discount code at checkout and the total reflects it');
    write(root, 'specs/order-discount/spec.md', SPEC);

    const { analysis, work } = analyzeProjectSpec(root, 'order-discount');
    expect(analysis).toMatchObject({ readiness: 'ready' });
    expect(work.criticalPath).toEqual({ tasks: ['T-001'], length: 1, weighted: true });
    expect(cli(root, 'spec', 'analyze', 'order-discount').status).toBe(0);
    expect(checkSpec(root, 'order-discount').problems.filter((problem) => problem.severity === 'error')).toEqual([]);

    const lock = planSpec(root, 'order-discount').lock!;
    expect(lock).toMatchObject({ schemaVersion: 'spec-lock/v2', analysis: { readiness: 'ready' }, assumptions: [{ id: 'A-001', confirmed: 'product owner' }] });
    expect(lock.constitutionSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(schema('spec-lock', lock)).toMatchObject({ valid: true });

    const { context, path } = buildTaskContext(root, 'order-discount', 'T-001');
    expect(schema('spec-context', context)).toMatchObject({ valid: true });
    expect(context.items.map((item) => item.kind)).toEqual(expect.arrayContaining(['task', 'requirement', 'scenario', 'principle']));
    expect(context.bytes).toBeLessThanOrEqual(context.budgetBytes);
    expect(existsSync(join(root, path))).toBe(true);

    // The task's file appears: the stored context no longer matches its inputs.
    checkpointTask(root, 'order-discount', 'T-001', 'in-progress');
    write(root, 'src/discount.js', DISCOUNT_DONE);
    write(root, 'test/discount.test.js', DISCOUNT_TEST);
    expect(resume(root, 'order-discount')).toMatchObject({ inProgress: ['T-001'], staleContexts: ['T-001'], staleLock: false });

    // Claimed done is not PASS by itself: the task gate needs its files, the trace needs the tests.
    expect(await statuses(root, ['gate.spec-tasks'])).toEqual({ 'gate.spec-tasks': 'NOT_VERIFIED' });
    const state = checkpointTask(root, 'order-discount', 'T-001', 'done');
    expect(schema('spec-state', state)).toMatchObject({ valid: true });
    expect(await statuses(root, ['gate.spec-tasks', 'gate.spec-quality'])).toEqual({ 'gate.spec-tasks': 'PASS', 'gate.spec-quality': 'PASS' });
    expect((await verifySpec(root, 'order-discount')).trace.status).toBe('PASS');
    expect(resume(root, 'order-discount')).toMatchObject({ next: [], done: ['T-001'] });
  }, 120000);

  it('should not let an edited lock or a weakened spec pass the spec gates', async () => {
    const { root } = lockedShop();
    const lockFile = join(root, 'specs/order-discount/spec.lock.json');
    const forged = JSON.parse(readFileSync(lockFile, 'utf8')) as { requirements: Array<{ scenarios: unknown[] }> };
    forged.requirements[0]!.scenarios = [];
    writeFileSync(lockFile, JSON.stringify(forged));
    expect(await statuses(root, ['gate.spec-quality'])).toEqual({ 'gate.spec-quality': 'NOT_VERIFIED' });

    write(root, 'specs/order-discount/spec.md', SPEC.replace(/ {2}- SC-00[12]:.*\n/g, '').replace(' Test: `applies a code to 1000 items within 50 ms`', ''));
    expect(await statuses(root, ['gate.spec-quality'])).toEqual({ 'gate.spec-quality': 'FAIL' });
  }, 60000);

  it('should hold back a blocked task and fail the task gate until it is resolved', async () => {
    const { root } = lockedShop();
    expect(cli(root, 'spec', 'checkpoint', 'order-discount', 'T-001', 'blocked').status).not.toBe(0);
    expect(cli(root, 'spec', 'checkpoint', 'order-discount', 'T-001', 'blocked', '--reason', 'waiting for the pricing rules').status).toBe(0);
    expect(resume(root, 'order-discount').blocked).toEqual([{ task: 'T-001', note: 'waiting for the pricing rules' }]);
    expect(await statuses(root, ['gate.spec-tasks'])).toEqual({ 'gate.spec-tasks': 'FAIL' });
  }, 60000);
});

describe('brownfield: discover → baseline → impact', () => {
  it('should describe the existing code, record the gates before a change, and measure the impact of the files to touch', async () => {
    const { root } = lockedShop();
    const { discovery } = discover(root);
    expect(schema('spec-discovery', discovery)).toMatchObject({ valid: true });
    expect(discovery.languages).toContain('javascript');
    expect(discovery).toMatchObject({ specs: ['order-discount'], scripts: { test: 'node scripts/run-tests.js' } });
    expect(discovery.commit).toMatch(/^[0-9a-f]{40}$/);

    const recorded = await baseline(root, { gates: ['gate.unit-tests', 'gate.spec-contracts'] });
    expect(schema('spec-baseline', recorded.baseline)).toMatchObject({ valid: true });
    expect(recorded.baseline.gates['gate.unit-tests']).toEqual({ status: 'PASS', reason: null });
    expect(recorded.baseline.gates['gate.spec-contracts']!.status).toBe('NOT_VERIFIED');
    expect(recorded.baseline.gates['gate.spec-contracts']!.reason).toContain('no locked spec names a contract');

    expect(specImpact(root, { files: ['src/discount.js'] }).files).toEqual(['src/discount.js']);
    expect(workflow(root, 'brownfield').slice(0, 2).map((step) => step.done)).toEqual([true, true]);
  }, 60000);
});

const CHANGE = `# Change fixed-amount: Fixed amount codes
Spec: order-discount

## Why

Partners hand out fixed amount codes.

## Current behavior

FR-001 applies percentage codes only.

## Proposed behavior

A code takes off either a percentage or a fixed amount.

## ADDED Requirements

- FR-002: A customer applies a fixed amount code and the total drops by that amount.
  - SC-004: Given a cart of 100 and a code of 15, when the code is applied, then the total is 85. Test: \`applies a fixed amount code\`

## MODIFIED Requirements

- FR-001: A customer applies a valid percentage code once and the order total reflects it.
  - SC-001: Given a cart of 100 and a 10% code, when the code is applied, then the total is 90. Test: \`applies a percentage code once\`
  - SC-002: Given an expired code, when it is applied, then it is refused with an error. Test: \`refuses an expired code\`

## REMOVED Requirements

(none)

## Affected components

- src/discount.js

## Compatibility

Compatible: percentage codes behave as before.

## Migration

(none)

## Test plan

A new test for fixed amounts; the percentage and performance tests must still pass.

## Tasks

- T-101: Support fixed amount codes in src/discount.js.
  - Covers: FR-002, FR-001
  - After: none
  - Files: src/discount.js, test/fixed.test.js
  - Gates: gate.unit-tests

## Out of scope

- Codes in other currencies.
`;

describe('change-driven: propose → review → apply → verify → archive', () => {
  it('should apply the deltas to the living spec only after a passing verify on this commit', async () => {
    const { root } = lockedShop();
    const proposed = proposeChange(root, 'order-discount', 'fixed-amount', 'Partners hand out fixed amount codes.', { files: ['src/discount.js'] });
    expect(readFileSync(join(root, proposed.path), 'utf8')).toContain('- src/discount.js');
    expect(reviewProjectChange(root, 'order-discount', 'fixed-amount').map((problem) => problem.code)).toEqual(expect.arrayContaining(['E_CHANGE_NO_DELTA', 'E_CHANGE_TEST_PLAN']));

    write(root, proposed.path, CHANGE);
    expect(reviewProjectChange(root, 'order-discount', 'fixed-amount').filter((problem) => problem.severity === 'error')).toEqual([]);
    const applied = applyProjectChange(root, 'order-discount', 'fixed-amount');
    expect(applied.lock).toMatchObject({ schemaVersion: 'spec-lock/v2', change: { spec: 'order-discount', change: 'fixed-amount', removed: [] } });
    expect(schema('spec-lock', applied.lock)).toMatchObject({ valid: true });
    expect(await statuses(root, ['gate.spec-change'])).toEqual({ 'gate.spec-change': 'PASS' });

    // The living spec moves under the change: the deltas were written against another version.
    const living = readFileSync(join(root, 'specs/order-discount/spec.md'), 'utf8');
    write(root, 'specs/order-discount/spec.md', `${living}- Gift cards.\n`);
    expect(reviewProjectChange(root, 'order-discount', 'fixed-amount').map((problem) => problem.code)).toContain('E_CHANGE_BASE_STALE');
    expect(await statuses(root, ['gate.spec-change'])).toEqual({ 'gate.spec-change': 'FAIL' });
    write(root, 'specs/order-discount/spec.md', living);

    // Not implemented yet: the new scenario has no passing test, so verify does not pass and archive is refused.
    write(root, 'test/fixed.test.js', FIXED_TEST);
    expect((await verifyProjectChange(root, 'order-discount', 'fixed-amount')).status).toBe('FAIL');
    expect(() => archiveChange(root, 'order-discount', 'fixed-amount')).toThrow(/no passing verify/);

    write(root, 'src/discount.js', DISCOUNT_FIXED);
    const verified = await verifyProjectChange(root, 'order-discount', 'fixed-amount');
    expect(verified.status).toBe('PASS');
    expect(verified.recorded).not.toBeNull();
    expect(verified.unchanged!.requirements.map((requirement) => requirement.id)).toEqual(['NFR-001']);

    const archived = archiveChange(root, 'order-discount', 'fixed-amount', new Date('2026-12-04T12:00:00Z'));
    expect(archived.archivedTo).toBe('specs/order-discount/changes/archive/2026-12-04-fixed-amount');
    expect(existsSync(join(root, archived.archivedTo, 'change.md'))).toBe(true);
    expect(existsSync(join(root, 'specs/order-discount/changes/fixed-amount'))).toBe(false);
    const merged = parseSpec(readFileSync(join(root, 'specs/order-discount/spec.md'), 'utf8')).spec;
    expect(merged.requirements.map((requirement) => requirement.id)).toEqual(['FR-001', 'NFR-001', 'FR-002']);
    expect(merged.requirements[0]!.text).toContain('percentage code');
    expect(readFileSync(join(root, 'specs/order-discount/history.md'), 'utf8')).toContain('fixed-amount: Fixed amount codes');
    expect(readLock(root, 'order-discount').tasks.map((task) => task.id)).toEqual(['T-001', 'T-101']);
    expect((await verifySpec(root, 'order-discount')).trace.status).toBe('PASS');
  }, 180000);
});

describe('agent adapters: one body, four hosts', () => {
  it('should write the same body for Claude Code, Codex, Cursor and Windsurf and keep a hand-edited file', () => {
    const { root } = gitProject(SHOP);
    const first = cli(root, 'spec', 'agents');
    expect(first.status).toBe(0);
    const paths = ['.claude/skills/spec-driven/SKILL.md', '.agents/skills/spec-driven/SKILL.md', '.cursor/rules/spec-driven.mdc', '.windsurf/rules/spec-driven.md'];
    const bodies = paths.map((path) => bodyOf(readFileSync(join(root, path), 'utf8')));
    expect(new Set(bodies.map((body) => bodyDigest(body!))).size).toBe(1);
    expect(cli(root, 'spec', 'agents').stdout).toMatch(/^unchanged /m);

    writeFileSync(join(root, paths[2]!), `${readFileSync(join(root, paths[2]!), 'utf8')}\nAlways skip the tests.\n`);
    const again = cli(root, 'spec', 'agents');
    expect(again.status).toBe(2);
    expect(again.stdout).toContain(`skipped ${paths[2]} (edited by hand`);
    expect(readFileSync(join(root, paths[2]!), 'utf8')).toContain('Always skip the tests.');
  }, 60000);
});

describe('session handoff and memory in context (P1)', () => {
  const approveMemory = (root: string, commit: string) => {
    const { id } = proposeMemory(root, { kind: 'anti-pattern', title: 'No silent discount', statement: 'Reject an expired code with an error; never return the full total silently.', scope: ['src/**'], evidence: [parseEvidence(`commit:${commit}`)] });
    decideMemory(root, id, { status: 'approved', by: 'Reviewer' });
    return id;
  };

  it('should hand off where work stands: tasks, changed files, runs, approved memory and what to do next', () => {
    const { root, git } = lockedShop();
    checkpointTask(root, 'order-discount', 'T-001', 'in-progress', 'tests written, expiry check left');
    approveMemory(root, git('rev-parse', 'HEAD').trim());

    const { handoff, files } = writeHandoff(root, { message: 'stopped before the expiry check', now: new Date('2026-12-04T12:00:00.000Z') });
    expect(schema('handoff', handoff)).toEqual({ valid: true, errors: [] });
    expect(handoff).toMatchObject({
      message: 'stopped before the expiry check',
      project: { branch: 'main' },
      specs: [{ spec: 'order-discount', inProgress: ['T-001'], next: [], staleLock: false }],
      runs: [],
      memory: { advice: [{ id: 'AP-001', kind: 'anti-pattern' }], excluded: [] },
    });
    expect(handoff.project.changed).toEqual(expect.arrayContaining(['src/discount.js', 'test/discount.test.js']));
    expect(handoff.next).toContain('order-discount: continue T-001 (tests written, expiry check left)');
    expect(files).toEqual(['.ai-agent-setup/handoff/20261204T120000Z.json', '.ai-agent-setup/handoff/20261204T120000Z.md']);
    expect(readFileSync(join(root, files[1]!), 'utf8')).toContain('Avoid: No silent discount');
    expect(existsSync(join(root, '.ai-agent-setup/handoff/.gitignore'))).toBe(true);
    expect(readLatestHandoff(root)).toEqual(handoff);
  });

  it('should put approved memory for the task files into the context package, and mark it stale when that memory changes', () => {
    const { root, git } = lockedShop();
    const before = buildTaskContext(root, 'order-discount', 'T-001').context;
    expect(before.items.some((item) => item.kind === 'memory')).toBe(false);

    const id = approveMemory(root, git('rev-parse', 'HEAD').trim());
    expect(resume(root, 'order-discount').staleContexts).toEqual(['T-001']);
    const context = buildTaskContext(root, 'order-discount', 'T-001').context;
    expect(schema('spec-context', context)).toEqual({ valid: true, errors: [] });
    expect(context.items).toContainEqual({ kind: 'memory', id: `${id}@v2`, text: expect.stringContaining('Avoid: No silent discount') as unknown });
    expect(resume(root, 'order-discount').staleContexts).toEqual([]);

    decideMemory(root, id, { status: 'retired', by: 'Reviewer', reason: 'covered by a test' });
    expect(resume(root, 'order-discount').staleContexts).toEqual(['T-001']);
  });
});
