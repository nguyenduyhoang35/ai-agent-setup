import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as after from '../../../src/core/spec';
import { measure, type ScenarioResult, type SpecApi } from './measure';
import { SCENARIOS } from './scenarios';

/**
 * Before/after benchmark of the eight scenarios. Usage:
 *   npx tsx tests/benchmark/spec-intelligence/run.ts --before <dir holding src/core/spec of the base> [--out file.json]
 * The base is extracted with: git archive 87bfa9b src | tar -x -C <dir> (and node_modules linked there).
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const value = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const beforeDir = value('--before');
  if (!beforeDir) throw new Error('--before <dir> is required');
  const before = (await import(resolve(beforeDir, 'src/core/spec/index.ts'))) as SpecApi;
  const results = SCENARIOS.map((scenario) => ({ before: measure(before, scenario, { v1: true }), after: measure(after as unknown as SpecApi, scenario, { v1: false }) }));
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify({ measuredAt: new Date().toISOString(), node: process.version, results }, null, 2)}\n`);
  const count = (items: Array<{ applied: boolean; detected: boolean }> | undefined) => `${items?.filter((item) => item.detected).length ?? 0}/${items?.filter((item) => item.applied).length ?? 0}`;
  const row = (r: { before: ScenarioResult; after: ScenarioResult }) =>
    `| ${r.after.id} | ${r.before.lockable ? 'yes' : `no (${r.before.errorsOnClean})`} / ${r.after.lockable ? 'yes' : `no (${r.after.errorsOnClean})`} | ${r.after.readiness ? `${r.after.readiness.score} ${r.after.readiness.readiness}` : '-'} | ${count(r.before.defects)} / ${count(r.after.defects)} | ${r.after.change ? `${count(r.before.change?.defects)} / ${count(r.after.change.defects)}` : '-'} | ${r.after.plan.waves ?? '-'} waves, path ${r.after.plan.criticalPath ?? '-'}${r.after.plan.weighted ? ' pts' : ' tasks'}, ${r.after.plan.packages} WP, ${r.after.plan.roles} roles | ${r.after.context ? `${r.after.context.meanPackageBytes}/${r.after.context.specBytes} B (${r.after.context.ratio})` : '-'} | ${r.after.resume ? `${r.after.resume.correct}/${r.after.resume.total}` : '-'} | ${r.before.medianCheckMs} / ${r.after.medianCheckMs} |`;
  console.log('| Scenario | Lockable before / after | Readiness after | Spec seeds caught before / after | Change seeds caught before / after | Plan after | Context per task / spec | Resume correct | Check ms before / after |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const result of results) console.log(row(result));
  for (const result of results) {
    const missed = [...result.after.defects, ...(result.after.change?.defects ?? [])].filter((item) => item.applied && !item.detected).map((item) => item.id);
    const notApplied = [...result.after.defects, ...(result.after.change?.defects ?? [])].filter((item) => !item.applied).map((item) => item.id);
    if (missed.length || notApplied.length) console.log(`${result.after.id}: missed ${missed.join(', ') || 'none'}; seed not applicable ${notApplied.join(', ') || 'none'}`);
  }
}

void main();
