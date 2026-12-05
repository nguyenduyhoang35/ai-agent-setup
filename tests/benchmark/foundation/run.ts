import { writeFileSync } from 'node:fs';
import { platform, release } from 'node:os';
import { ARMS, measureArm, NOT_MEASURED } from './measure';
import { SCENARIOS } from './scenarios';

/**
 * Foundation benchmark: ten scenarios, four arms, deterministic (no model call). Usage:
 *   npx tsx tests/benchmark/foundation/run.ts [--out file.json]
 * Every number comes from this run on this machine; one run of a deterministic retrieval, not a
 * measurement of how well an agent then builds the feature.
 */
async function run(): Promise<void> {
  const args = process.argv.slice(2);
  const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : undefined;
  const results = [];
  for (const arm of ARMS) results.push(await measureArm(arm));
  const report = { schemaVersion: 'foundation-benchmark/v1', node: process.version, platform: `${platform()} ${release()}`, scenarios: SCENARIOS.length, arms: results, notMeasured: NOT_MEASURED.map((item) => ({ item, status: 'NOT_VERIFIED' })) };
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (out) writeFileSync(out, text);
  else process.stdout.write(text);
  for (const result of results) console.error(`${result.arm.padEnd(10)} impl P=${result.implementations.precision ?? '-'} R=${result.implementations.recall ?? '-'} reuse=${result.reuseRate} stdRecall=${result.standardsRecall} wrongStack=${result.wrongStack} falseReuse=${result.falseReuse} license!=${result.licenseNotAllowed} medianTokens=${result.medianTokens}`);
}

void run();
