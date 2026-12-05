import { describe, expect, it } from 'vitest';
import { monorepo, smallProject } from './context-intelligence/fixtures';
import { contradictionDetection, decisionRetrieval, dependencies, impactAndTests, incremental, largeOutput, prepare, resume, seedDecisions, staleness } from './context-intelligence/measure';

/**
 * Regression guard for the context-intelligence benchmark on its small fixtures (the full run, on
 * this repository too, is context-intelligence/run.ts). Known misses are listed, not hidden.
 */
describe('context-intelligence benchmark (small fixtures)', () => {
  it('should match the compiler on dependencies and impact of the small project', async () => {
    const project = prepare('small', smallProject());
    expect(dependencies(project)).toMatchObject({ graph: { fp: 0, fn: 0 } });
    const impact = await impactAndTests(project);
    expect(impact.impact.graph).toMatchObject({ fp: 0, fn: 0 });
    expect(impact.tests.graphImports).toMatchObject({ fp: 0, fn: 0 });
  });

  it('should reach the end of a deep import chain in a monorepo with tsconfig paths', async () => {
    const project = prepare('monorepo', monorepo(3, 15));
    expect((await impactAndTests(project, 10)).impact.graph).toMatchObject({ fp: 0, fn: 0 });
    expect(incremental(project.root, 1).consistent).toBe(true);
  });

  it('should retrieve decisions, resume a session and keep large output out of the conversation', async () => {
    const root = smallProject();
    const ids = seedDecisions(root);
    const retrieval = decisionRetrieval(root, ids);
    expect(retrieval.graph.precision).toBe(1);
    expect(retrieval.full.recall).toBe(1);
    const recovered = await resume(root);
    expect(recovered.full.recovered).toBe(recovered.facts);
    expect(recovered.graph.recovered).toBeLessThan(recovered.facts);
    const [log] = await largeOutput(root, [{ label: 'log', command: `node -e "for (let i = 0; i < 5000; i += 1) console.log('ok ' + i); console.log('FAIL needle here')"`, needle: 'FAIL needle here', intent: 'fail' }]);
    expect(log).toMatchObject({ needleInSummary: true, needleFoundBySearch: true, needleRank: 1 });
    expect(log!.summaryBytes).toBeLessThan(log!.rawBytes / 20);
  });

  it('should find stale context without false alarms, and the contradictions it can see', () => {
    const root = smallProject();
    expect(staleness(root)).toMatchObject({ falsePositive: 0, falseNegative: 0 });
    // Known miss: two decisions on one subject under different titles are not found (detection is by subject).
    expect(contradictionDetection(root)).toMatchObject({ truePositive: 1, falsePositive: 0, falseNegative: 1 });
  });
});
