import { describe, expect, it } from 'vitest';
import { measureArm } from './foundation/measure';
import { TUNING_SCENARIOS } from './foundation/tuning-scenarios';

/**
 * Regression guard for the foundation benchmark (full run: foundation/run.ts). The ten benchmark
 * scenarios are held out; selection thresholds are tuned on the tuning set only. Known misses are
 * listed, not hidden.
 */
describe('foundation benchmark', () => {
  it('should hand every expected implementation over, for the right stack only, in the role pack', async () => {
    const pack = await measureArm('role-pack');
    expect(pack.implementations.recall).toBe(1);
    expect(pack.implementations.precision).toBeGreaterThanOrEqual(0.7);
    expect(pack.reuseRate).toBe(1);
    expect(pack.standardsRecall).toBe(1);
    expect(pack.wrongStack).toBe(0);
    expect(pack.falseReuse).toBe(0);
    expect(pack.licenseNotAllowed).toBe(0);
  }, 60_000);

  it('should keep selection free of other-stack code that keyword search hands over', async () => {
    const [keyword, select] = await Promise.all([measureArm('keyword'), measureArm('select')]);
    expect(keyword.wrongStack).toBeGreaterThan(0);
    expect(select.wrongStack).toBe(0);
    expect(select.falseReuse).toBe(0);
    expect(select.implementations.recall).toBe(1);
  }, 60_000);

  it('should offer no code for the tuning tasks that nothing fits', async () => {
    const pack = await measureArm('role-pack', TUNING_SCENARIOS);
    expect(pack.falseReuse).toBe(0);
    expect(pack.wrongStack).toBe(0);
    // Known miss: T01 says "owner" and "admins"; the RBAC entry says "own" and "roles". Lexical matching does not link them.
    expect(pack.scenarios.find((row) => row.id === 'T01-owner-delete')!.implementations).toEqual([]);
    expect(pack.implementations.recall).toBe(0.875);
  }, 60_000);
});
