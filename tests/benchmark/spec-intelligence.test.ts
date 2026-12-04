import { describe, expect, it } from 'vitest';
import * as spec from '../../src/core/spec';
import { measure, projectToV1, type SpecApi } from './spec-intelligence/measure';
import { SCENARIOS } from './spec-intelligence/scenarios';

/**
 * Regression guard for the spec-intelligence benchmark (the before/after numbers come from
 * spec-intelligence/run.ts against the base commit). Misses are listed, not hidden.
 */
const KNOWN_MISSES = ['s5-complex:api-no-contract'];

describe('spec-intelligence benchmark (after)', () => {
  const results = SCENARIOS.map((scenario) => measure(spec as unknown as SpecApi, scenario, { v1: false, runs: 1 }));

  it('should lock every scenario fixture and rate it ready', () => {
    expect(results.map((result) => [result.id, result.lockable, result.readiness?.readiness])).toEqual(SCENARIOS.map((scenario) => [scenario.id, true, 'ready']));
  });

  it('should apply every seeded defect and catch all of them but the known misses', () => {
    const seeds = results.flatMap((result) => [...result.defects, ...(result.change?.defects ?? [])].map((item) => ({ ...item, key: `${result.id}:${item.id}` })));
    expect(seeds.filter((item) => !item.applied).map((item) => item.key)).toEqual([]);
    expect(seeds.filter((item) => !item.detected).map((item) => item.key)).toEqual(KNOWN_MISSES);
  });

  it('should review the clean change proposals without errors and resume the long task correctly', () => {
    expect(results.filter((result) => result.change).map((result) => result.change!.cleanErrors)).toEqual([0, 0]);
    expect(results.find((result) => result.id === 's7-long-task')!.resume).toEqual({ correct: 5, total: 5 });
  });

  it('should project a v2 spec to the v1 format the base release can read', () => {
    const projected = projectToV1(SCENARIOS[0]!.spec);

    expect(projected).not.toMatch(/^## (Assumptions|Risks|Contracts)/m);
    expect(projected).toContain('- FR-901:');
  });
});
