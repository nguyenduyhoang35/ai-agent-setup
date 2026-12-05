import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { platform, release } from 'node:os';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { monorepo, selfProject, smallProject } from './fixtures';
import { callers, contradictionDetection, engineMemory, decisionRetrieval, dependencies, impactAndTests, incremental, largeOutput, prepare, resume, seedDecisions, staleness } from './measure';

/**
 * Context-intelligence benchmark: ten scenarios on three projects, four arms (baseline, code graph,
 * context runtime, full). Usage:
 *   npx tsx tests/benchmark/context-intelligence/run.ts [--out file.json] [--commit <ref of this repo>]
 * Every number is measured on this machine; nothing is taken from another project's published results.
 * Run npm run build first: the memory probe loads the built package in a separate process.
 */
const args = process.argv.slice(2);
const value = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

let peakRss = 0;
const sample = () => (peakRss = Math.max(peakRss, process.memoryUsage().rss));
const timed = async <T>(label: string, work: () => T | Promise<T>): Promise<T> => {
  const started = performance.now();
  const result = await work();
  sample();
  console.error(`${label}: ${Math.round(performance.now() - started)} ms`);
  return result;
};

/** The subject of the n-th commit `git log` prints, so the needle is known to be in the output. */
function logSubject(repo: string, commit: string, nth: number): string {
  const subject = spawnSync('git', ['log', '--format=%s', '-n', String(nth), commit], { cwd: repo, encoding: 'utf8' }).stdout.trim().split('\n')[nth - 1]?.trim();
  if (!subject) throw new Error(`the history of ${commit} has fewer than ${nth} commits`);
  return subject;
}

async function main(): Promise<void> {
  const repo = resolve(__dirname, '../../..');
  const commit = value('--commit') ?? spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
  const projects = {
    small: await timed('prepare small', () => prepare('small', smallProject())),
    monorepo: await timed('prepare monorepo', () => prepare('monorepo', monorepo())),
    self: await timed('prepare self', () => prepare(`self@${commit.slice(0, 12)}`, selfProject(repo, commit))),
  };
  const code: Record<string, unknown> = {};
  for (const [key, project] of Object.entries(projects)) {
    code[key] = {
      project: project.name,
      files: project.files.length,
      oracleMs: project.oracleMs,
      s1Dependencies: await timed(`${key} s1`, () => dependencies(project)),
      s2Callers: await timed(`${key} s2`, () => callers(project)),
      s3s4ImpactAndTests: await timed(`${key} s3/s4`, () => impactAndTests(project)),
      s10Incremental: await timed(`${key} s10`, () => incremental(project.root)),
      engineMemory: engineMemory(repo, project.root, project.files.find((file) => (project.oracle.importedBy.get(file)?.size ?? 0) > 0) ?? project.files[0]!),
    };
  }
  const small = projects.small.root;
  const ids = seedDecisions(small);
  const s5 = await timed('s5', () => decisionRetrieval(small, ids));
  const s6 = await timed('s6', () => resume(small));
  const noisy = `node -e "for (let i = 0; i < 20000; i += 1) { console.log('ok test ' + i + ' passed in ' + (i % 97) + 'ms'); if (i === 13579) console.log('FAIL refunds are rounded twice'); }"`;
  const s7 = await timed('s7', () =>
    largeOutput(small, [
      { label: 'synthetic test log, 20,000 lines, one failure', command: noisy, needle: 'FAIL refunds are rounded twice', intent: 'fail' },
      { label: 'git log --stat -n 300 of this repository', command: `git -C "${repo}" log --stat -n 300 ${commit}`, needle: logSubject(repo, commit, 150), intent: 'test' },
    ]),
  );
  const s8 = await timed('s8', () => staleness(small));
  const s9 = await timed('s9', () => contradictionDetection(small));
  const result = {
    measuredAt: new Date().toISOString(),
    environment: { node: process.version, platform: platform(), release: release(), arch: process.arch },
    repositoryCommit: commit,
    tokenNote: 'tokens are estimated as bytes / 4, for comparison between arms only',
    arms: {
      baseline: 'what an agent does without the engine: grep, read the file, git status, every decision, the raw output',
      codeGraph: 'the built-in Code Graph Provider only (imports, symbols, impact)',
      contextRuntime: 'the built-in Context Runtime only (stored outputs, search, journal, handoff session)',
      full: 'the context pack: graph, runtime, memory and session together, within a byte budget',
    },
    codeIntelligence: code,
    s5DecisionRetrieval: s5,
    s6Resume: s6,
    s7LargeOutput: s7,
    s8Staleness: s8,
    s9Contradictions: s9,
    benchmarkProcessPeakRssMb: Math.round(peakRss / 1024 / 1024),
    memoryNote: "benchmarkProcessPeakRssMb includes the TypeScript oracle; engineMemory per project is the engine alone in a fresh process",
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
}

void main();
