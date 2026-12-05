import { describe, expect, it } from 'vitest';
import { measureArm } from './foundation/measure';

/**
 * Regression guard for the foundation benchmark (full run: foundation/run.ts). Known misses are listed,
 * not hidden: selection ranks by relevance relative to the best hit, so a task nothing fits (S09) still
 * gets the closest implementations; only the role narrowing removes another area's code.
 */
describe('foundation benchmark', () => {
  it('should hand every expected implementation over, for the right stack only, in the role pack', async () => {
    const pack = await measureArm('role-pack');
    expect(pack.implementations.recall).toBe(1);
    expect(pack.reuseRate).toBe(1);
    expect(pack.standardsRecall).toBe(1);
    expect(pack.wrongStack).toBe(0);
    expect(pack.licenseNotAllowed).toBe(0);
    // Known miss: S09 has no fitting implementation, yet two are handed over.
    expect(pack.falseReuse).toBe(2);
    expect(pack.scenarios.find((row) => row.id === 'S10-no-go-impl')!.implementations).toEqual([]);
  }, 60_000);

  it('should keep selection free of other-stack code that keyword search hands over', async () => {
    const [keyword, select] = await Promise.all([measureArm('keyword'), measureArm('select')]);
    expect(keyword.wrongStack).toBeGreaterThan(0);
    expect(select.wrongStack).toBe(0);
    expect(select.implementations.recall).toBe(1);
  }, 60_000);
});
