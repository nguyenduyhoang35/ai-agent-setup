import { describe, expect, it } from 'vitest';
import { isTestFile } from '../../../src/quality';
import { compareTestRuns, idMatcher, mergeTestResults, parseTestResults, provingTests, type TestResults } from '../../../src/quality/test-results';

const results = (tests: Record<string, [pass: number, fail: number, skip: number]>): TestResults => ({
  format: 'test',
  tests: Object.fromEntries(Object.entries(tests).map(([id, [pass, fail, skip]]) => [id, { pass, fail, skip }])),
});

describe('parseTestResults', () => {
  it('should read JUnit XML, with > inside attributes and every outcome', () => {
    const xml = `<?xml version="1.0"?><testsuites><testsuite name="s">
      <testcase classname="tests/a.test.ts" name="math &gt; adds" time="0.1"/>
      <testcase classname="tests/a.test.ts" name="math > subtracts"><failure message="1 != 2">trace</failure></testcase>
      <testcase classname="tests/a.test.ts" name="crashes"><error message="boom"/></testcase>
      <testcase classname="tests/a.test.ts" name="later"><skipped/></testcase>
      <testcase name="no class"></testcase>
    </testsuite></testsuites>`;

    expect(parseTestResults(xml)).toEqual({
      format: 'JUnit XML',
      tests: {
        'tests/a.test.ts::math > adds': { pass: 1, fail: 0, skip: 0 },
        'tests/a.test.ts::math > subtracts': { pass: 0, fail: 1, skip: 0 },
        'tests/a.test.ts::crashes': { pass: 0, fail: 1, skip: 0 },
        'tests/a.test.ts::later': { pass: 0, fail: 0, skip: 1 },
        'no class': { pass: 1, fail: 0, skip: 0 },
      },
    });
    expect(parseTestResults('<testsuites></testsuites>')).toEqual({ format: 'JUnit XML', tests: {} });
  });

  it('should read TRX, Jest/Vitest JSON and RSpec JSON', () => {
    const trx = '<TestRun><Results><UnitTestResult testName="Calc.Adds" outcome="Passed"/><UnitTestResult testName="Calc.Divides" outcome="Failed"></UnitTestResult><UnitTestResult testName="Calc.Later" outcome="NotExecuted"/></Results></TestRun>';
    expect(parseTestResults(trx)?.tests).toEqual({ 'Calc.Adds': { pass: 1, fail: 0, skip: 0 }, 'Calc.Divides': { pass: 0, fail: 1, skip: 0 }, 'Calc.Later': { pass: 0, fail: 0, skip: 1 } });

    const jest = JSON.stringify({ testResults: [{ name: '/work/app/tests/a.test.ts', assertionResults: [{ fullName: 'a adds', status: 'passed' }, { fullName: 'a todo', status: 'todo' }, { fullName: 'a breaks', status: 'failed' }] }] });
    expect(parseTestResults(jest, ['/work/app'])).toEqual({
      format: 'Jest/Vitest JSON',
      tests: { 'tests/a.test.ts::a adds': { pass: 1, fail: 0, skip: 0 }, 'tests/a.test.ts::a todo': { pass: 0, fail: 0, skip: 1 }, 'tests/a.test.ts::a breaks': { pass: 0, fail: 1, skip: 0 } },
    });

    const rspec = JSON.stringify({ version: '3.13', examples: [{ file_path: './spec/a_spec.rb', full_description: 'A adds', status: 'passed' }, { file_path: './spec/a_spec.rb', full_description: 'A waits', status: 'pending' }] });
    expect(parseTestResults(rspec)?.tests).toEqual({ './spec/a_spec.rb::A adds': { pass: 1, fail: 0, skip: 0 }, './spec/a_spec.rb::A waits': { pass: 0, fail: 0, skip: 1 } });
  });

  it('should read go test -json, cargo test output and Dart JSON', () => {
    const go = [
      '{"Action":"run","Package":"example.com/calc","Test":"TestAdd"}',
      '{"Action":"pass","Package":"example.com/calc","Test":"TestAdd"}',
      '{"Action":"fail","Package":"example.com/calc","Test":"TestDiv/by_zero"}',
      '{"Action":"skip","Package":"example.com/calc","Test":"TestSlow"}',
      '{"Action":"fail","Package":"example.com/calc"}',
    ].join('\n');
    expect(parseTestResults(go)?.tests).toEqual({ 'example.com/calc::TestAdd': { pass: 1, fail: 0, skip: 0 }, 'example.com/calc::TestDiv/by_zero': { pass: 0, fail: 1, skip: 0 }, 'example.com/calc::TestSlow': { pass: 0, fail: 0, skip: 1 } });

    const cargo = ['     Running unittests src/lib.rs (target/debug/deps/calc-1)', 'running 2 tests', 'test tests::adds ... ok', 'test tests::divides ... FAILED', '     Running tests/api.rs (target/debug/deps/api-2)', 'test adds ... ok', 'test slow ... ignored, needs network', '   Doc-tests calc', 'test src/lib.rs - add (line 3) ... ok'].join('\n');
    expect(parseTestResults(cargo)?.tests).toEqual({
      'src/lib.rs::tests::adds': { pass: 1, fail: 0, skip: 0 },
      'src/lib.rs::tests::divides': { pass: 0, fail: 1, skip: 0 },
      'tests/api.rs::adds': { pass: 1, fail: 0, skip: 0 },
      'tests/api.rs::slow': { pass: 0, fail: 0, skip: 1 },
      'calc::src/lib.rs - add (line 3)': { pass: 1, fail: 0, skip: 0 },
    });

    const dart = [
      '{"protocolVersion":"0.1.1","type":"start"}',
      '{"suite":{"id":0,"path":"test/calc_test.dart"},"type":"suite"}',
      '{"test":{"id":1,"name":"loading test/calc_test.dart","suiteID":0},"type":"testStart"}',
      '{"testID":1,"result":"success","skipped":false,"hidden":true,"type":"testDone"}',
      '{"test":{"id":2,"name":"adds","suiteID":0},"type":"testStart"}',
      '{"testID":2,"result":"success","skipped":false,"hidden":false,"type":"testDone"}',
      '{"test":{"id":3,"name":"divides","suiteID":0},"type":"testStart"}',
      '{"testID":3,"result":"failure","skipped":false,"hidden":false,"type":"testDone"}',
    ].join('\n');
    expect(parseTestResults(dart)?.tests).toEqual({ 'test/calc_test.dart::adds': { pass: 1, fail: 0, skip: 0 }, 'test/calc_test.dart::divides': { pass: 0, fail: 1, skip: 0 } });
  });

  it('should return null for text in no known format', () => {
    expect(parseTestResults('all good')).toBeNull();
    expect(parseTestResults('{"total":{"lines":{"pct":90}}}')).toBeNull();
    expect(parseTestResults('<coverage line-rate="0.9"/>')).toBeNull();
  });

  it('should merge reports by adding counts', () => {
    expect(mergeTestResults([results({ a: [1, 0, 0] }), results({ a: [0, 1, 0], b: [1, 0, 0] })]).tests).toEqual({ a: { pass: 1, fail: 1, skip: 0 }, b: { pass: 1, fail: 0, skip: 0 } });
  });
});

describe('compareTestRuns', () => {
  it('should flag tests that passed on the base and now fail, are skipped or no longer run', () => {
    const base = results({ kept: [1, 0, 0], broken: [1, 0, 0], skipped: [1, 0, 0], removed: [1, 0, 0], repeated: [2, 0, 0], failingBefore: [0, 1, 0] });
    const current = results({ kept: [1, 0, 0], broken: [0, 1, 0], skipped: [0, 0, 1], repeated: [1, 0, 0], failingBefore: [0, 1, 0], added: [1, 0, 0] });

    expect(compareTestRuns(base, current)).toEqual({ broken: ['broken'], skipped: ['skipped'], removed: ['removed', 'repeated'], added: ['added'], basePassed: 6, currentPassed: 3 });
    expect(compareTestRuns(base, current, idMatcher(['remov*', 'repeated'])).removed).toEqual([]);
  });

  it('should find the tests that fail before the fix and pass after it', () => {
    const before = results({ proof: [0, 1, 0], stillBroken: [0, 1, 0], alwaysPassed: [1, 0, 0], flaky: [0, 1, 0] });
    const after = results({ proof: [1, 0, 0], stillBroken: [0, 1, 0], alwaysPassed: [1, 0, 0], flaky: [1, 1, 0], brandNew: [1, 0, 0] });

    expect(provingTests(before, after)).toEqual(['proof']);
  });
});

describe('isTestFile', () => {
  it('should recognise the test file conventions of each stack', () => {
    for (const path of ['tests/a.case.js', 'src/__tests__/a.ts', 'src/a.test.ts', 'web/a.spec.tsx', 'calc_test.go', 'test_calc.py', 'pkg/calc_test.py', 'spec/calc_spec.rb', 'src/test/java/CalcTest.java', 'CalcTests.cs', 'test/calc_test.dart', 'CalcSpec.scala']) {
      expect(isTestFile(path), path).toBe(true);
    }
    for (const path of ['src/calc.ts', 'src/contest.ts', 'lib/testing-helpers-not-in-dir.rb', 'src/lib.rs', 'README.md']) {
      expect(isTestFile(path), path).toBe(false);
    }
  });
});
