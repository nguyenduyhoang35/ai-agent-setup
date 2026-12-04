import { describe, expect, it } from 'vitest';
import { clarifyingQuestions, draftSpec, lockSpec, MAX_QUESTIONS, orderTasks, parseSpec, renderTrace, specDigest, testMatcher, traceSpec, type LockContext, type SpecLock } from '../../src/core/spec';

const CONTEXT: LockContext = { gates: new Set(['gate.unit-tests', 'gate.build']), agents: new Set(['agent.developer', 'agent.reviewer']) };
const NOW = new Date('2026-12-04T10:00:00Z');

const SPEC = `# Spec order-total: Order total applies discount codes

## Request

Customers apply a discount code at checkout; the total must reflect it.

## Questions

- Q-1: What happens with an expired code?
  Answer: It is refused with a message and the total is unchanged.

## Requirements

- FR-001: The order total applies a valid discount code once.
  - SC-001: Given a cart of 100 and a 10% code, when the code is applied, then the total is 90. Test: \`applies a percentage code once\`
  - SC-002: Given an expired code, when it is applied, then it is refused and the total stays 100. Test: \`refuses an expired code\`

## Tasks

- T-001: Apply the discount in the total calculation.
  - Covers: FR-001
  - After: none
  - Files: src/total.js
  - Gates: gate.unit-tests
  - Agent: agent.developer
- T-002: Review the change.
  - Covers: SC-002
  - After: T-001
  - Files: none
  - Gates: gate.build

## Out of scope

- Stacking several codes.
`;

const locked = (text = SPEC): SpecLock => {
  const { lock, problems } = lockSpec(parseSpec(text).spec, text, CONTEXT, NOW);
  expect(problems.filter((problem) => problem.severity === 'error')).toEqual([]);
  return lock!;
};
const codes = (text: string) => lockSpec(parseSpec(text).spec, text, CONTEXT, NOW).problems.map((problem) => problem.code);
const passed = { pass: 1, fail: 0, skip: 0 };

describe('Spec Core: parse', () => {
  it('should read requirements, scenarios with their tests, answered questions, tasks and out of scope', () => {
    const { spec, problems } = parseSpec(SPEC);

    expect(problems).toEqual([]);
    expect(spec).toMatchObject({ id: 'order-total', title: 'Order total applies discount codes', outOfScope: ['Stacking several codes.'] });
    expect(spec.requirements[0]!.scenarios.map((scenario) => [scenario.id, scenario.test])).toEqual([
      ['SC-001', 'applies a percentage code once'],
      ['SC-002', 'refuses an expired code'],
    ]);
    expect(spec.questions).toEqual([{ id: 'Q-1', text: 'What happens with an expired code?', answer: 'It is refused with a message and the total is unchanged.' }]);
    expect(spec.tasks[1]).toEqual({ id: 'T-002', text: 'Review the change.', covers: ['SC-002'], after: ['T-001'], files: [], gates: ['gate.build'], agent: null });
  });

  it('should report a line it does not understand instead of dropping it', () => {
    const { problems } = parseSpec(SPEC.replace('- FR-001: The order', '* FR-001 The order'));
    expect(problems[0]).toMatchObject({ code: 'E_SPEC_LINE', severity: 'error' });
  });

  it('should skip the guidance comments and (none) of a fresh draft', () => {
    const { spec, problems } = parseSpec(draftSpec('csv-export', 'CSV export', 'Admins export only the orders of one month to CSV; refuse an empty range'));
    expect(problems).toEqual([]);
    expect(spec).toMatchObject({ id: 'csv-export', requirements: [], tasks: [] });
  });
});

describe('Spec Core: clarify', () => {
  it(`should ask at most ${MAX_QUESTIONS} questions, the most important first`, () => {
    const questions = clarifyingQuestions('Make the dashboard faster and nicer');
    expect(questions).toHaveLength(MAX_QUESTIONS);
    expect(questions[0]!.text).toMatch(/Who uses this/);
    expect(questions.map((question) => question.id)).toEqual(['Q-1', 'Q-2', 'Q-3']);
  });

  it('should ask how to reproduce a bug report before anything else', () => {
    expect(clarifyingQuestions('The order total is wrong for customers')[0]!.text).toMatch(/reproduced/);
    expect(clarifyingQuestions('Tổng tiền đơn hàng bị sai')[0]!.text).toMatch(/reproduced/);
    // Asking for error handling is not a bug report.
    expect(clarifyingQuestions('Admins export orders; show an error when the range is invalid').map((question) => question.text).join()).not.toMatch(/reproduced/);
  });

  it('should ask nothing about what the request already gives', () => {
    const request = 'Admins only export at most 1000 rows of last month to CSV; if the range is invalid, show an error. Steps: open Orders, click Export; expected a file.';
    expect(clarifyingQuestions(request)).toEqual([]);
  });

  it('should understand Vietnamese requests', () => {
    const questions = clarifyingQuestions('Cán bộ chỉ xem danh sách đơn của tòa mình, tối đa 1000 dòng, báo lỗi khi không hợp lệ');
    expect(questions).toEqual([]);
  });
});

describe('Spec Core: lock', () => {
  it('should lock a consistent spec with tasks in dependency order and the digest of its text', () => {
    const lock = locked();
    expect(lock).toMatchObject({ schemaVersion: 'spec-lock/v2', id: 'order-total', specSha256: specDigest(SPEC), lockedAt: NOW.toISOString(), planId: null });
    expect(lock.tasks.map((task) => task.id)).toEqual(['T-001', 'T-002']);
  });

  it.each([
    ['an open question', SPEC.replace(/\n {2}Answer: .*/, ''), 'E_SPEC_OPEN_QUESTION'],
    ['a requirement without a scenario', SPEC.replace(/ {2}- SC-00[12].*\n/g, ''), 'E_SPEC_NO_SCENARIO'],
    ['a scenario that is not given/when/then', SPEC.replace('Given a cart of 100 and a 10% code, when the code is applied, then', 'A cart of 100 with a 10% code gives'), 'E_SPEC_SCENARIO_FORM'],
    ['a task covering an unknown requirement', SPEC.replace('Covers: SC-002', 'Covers: FR-009'), 'E_SPEC_UNKNOWN_REF'],
    ['a task after an unknown task', SPEC.replace('After: T-001', 'After: T-007'), 'E_SPEC_UNKNOWN_REF'],
    ['a dependency cycle', SPEC.replace('  - After: none', '  - After: T-002'), 'E_SPEC_CYCLE'],
    ['a task without a gate', SPEC.replace('Gates: gate.build', 'Gates: none'), 'E_SPEC_TASK_GATES'],
    ['a gate not in the registry', SPEC.replace('Gates: gate.build', 'Gates: gate.looks-fine'), 'E_SPEC_UNKNOWN_GATE'],
    ['an agent not in the catalog (roles are checked)', SPEC.replace('Agent: agent.developer', 'Agent: agent.anyone'), 'E_SPEC_UNKNOWN_AGENT'],
    ['a duplicated id', SPEC.replace('SC-002: Given an expired', 'SC-001: Given an expired'), 'E_SPEC_DUPLICATE'],
    ['a scenario no task covers', SPEC.replace('Covers: FR-001', 'Covers: SC-002'), 'E_SPEC_UNCOVERED'],
    ['more than three questions', SPEC.replace('## Requirements', '- Q-2: a\n  Answer: a\n- Q-3: b\n  Answer: b\n- Q-4: c\n  Answer: c\n\n## Requirements'), 'E_SPEC_TOO_MANY_QUESTIONS'],
  ])('should refuse to lock %s', (_what, text, code) => {
    expect(codes(text)).toContain(code);
    expect(lockSpec(parseSpec(text).spec, text, CONTEXT, NOW).lock).toBeNull();
  });

  it('should lock a scenario without a test but warn that it cannot pass', () => {
    const text = SPEC.replace(' Test: `refuses an expired code`', '');
    expect(lockSpec(parseSpec(text).spec, text, CONTEXT, NOW).problems).toEqual([expect.objectContaining({ severity: 'warning', code: 'W_SPEC_NO_TEST', at: 'SC-002' })]);
  });

  it('should order tasks stably and name the tasks of a cycle', () => {
    const task = (id: string, after: string[]) => ({ id, text: id, covers: [], after, files: [], gates: [], agent: null });
    expect(orderTasks([task('T-003', ['T-001']), task('T-001', []), task('T-002', [])]).ordered.map((item) => item.id)).toEqual(['T-001', 'T-002', 'T-003']);
    expect(orderTasks([task('T-001', ['T-002']), task('T-002', ['T-001'])]).cycle).toEqual(['T-001', 'T-002']);
  });
});

describe('Spec Core: trace and converge', () => {
  const tests = { '/p/total.test.js::total applies a percentage code once': passed, '/p/total.test.js::total refuses an expired code': passed };
  const gates = { 'gate.unit-tests': 'PASS', 'gate.build': 'PASS' } as const;

  it('should PASS only when every scenario is proved by a passing named test and every task gate passed', () => {
    const trace = traceSpec(locked(), SPEC, tests, gates);
    expect(trace).toMatchObject({ status: 'PASS', stale: false, gaps: [] });
    expect(trace.requirements[0]!.scenarios[0]!.matched).toEqual(['/p/total.test.js::total applies a percentage code once']);
    expect(renderTrace(trace)).toContain('| FR-001 | SC-001 | applies a percentage code once | PASS |');
  });

  it('should FAIL when a named test fails, even if the agent reported the task done', () => {
    const trace = traceSpec(locked(), SPEC, { ...tests, '/p/total.test.js::total refuses an expired code': { pass: 0, fail: 1, skip: 0 } }, gates);
    expect(trace.status).toBe('FAIL');
    expect(trace.gaps).toEqual([expect.objectContaining({ type: 'TEST_FAILED', at: 'SC-002' })]);
  });

  it.each([
    ['no test report', null, 'NO_TEST_REPORT'],
    ['the named test is not in the report', { '/p/x.test.js::something else': passed }, 'TEST_NOT_FOUND'],
    ['the named test was only skipped', { '/p/t.js::applies a percentage code once': { pass: 0, fail: 0, skip: 1 }, '/p/t.js::refuses an expired code': passed }, 'TEST_SKIPPED'],
  ] as const)('should be NOT_VERIFIED, never PASS, when %s', (_what, report, gap) => {
    const trace = traceSpec(locked(), SPEC, report, gates);
    expect(trace.status).toBe('NOT_VERIFIED');
    expect(trace.gaps.map((item) => item.type)).toContain(gap);
  });

  it('should not PASS when spec.md changed after locking, or is missing', () => {
    const lock = locked();
    expect(traceSpec(lock, `${SPEC}\n- FR-002: extra`, tests, gates)).toMatchObject({ status: 'NOT_VERIFIED', stale: true, gaps: [expect.objectContaining({ type: 'STALE_LOCK' })] });
    expect(traceSpec(lock, null, tests, gates).gaps[0]).toMatchObject({ type: 'STALE_LOCK', detail: 'spec.md is missing' });
  });

  it('should not PASS a task whose gate did not run or failed', () => {
    expect(traceSpec(locked(), SPEC, tests, { 'gate.unit-tests': 'PASS' })).toMatchObject({ status: 'NOT_VERIFIED', gaps: [expect.objectContaining({ type: 'GATE_NOT_VERIFIED', detail: 'gate.build not run' })] });
    expect(traceSpec(locked(), SPEC, tests, { ...gates, 'gate.build': 'FAIL' }).status).toBe('FAIL');
  });

  it('should match a test name as a suffix of the test id, with * as a wildcard', () => {
    expect(testMatcher('code once')('/p/a.test.js::applies a code once')).toBe(true);
    expect(testMatcher('code once')('/p/a.test.js::applies a code once more')).toBe(false);
    expect(testMatcher('total * once')('/p/a::total applies a code once')).toBe(true);
    expect(testMatcher('a.b')('/p::axb')).toBe(false);
  });
});
