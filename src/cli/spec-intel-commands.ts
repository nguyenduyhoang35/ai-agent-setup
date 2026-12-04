import { resolve } from 'node:path';
import type { GateStatus } from '../core/contracts';
import type { SpecProblem } from '../core/spec';
import { HOST_IDS, isHostId } from '../adapters/common/host-matrix';
import { applyProjectChange, archiveChange, proposeChange, reviewProjectChange, verifyProjectChange } from '../app/spec-change';
import { analyzeProjectSpec, baseline, buildTaskContext, checkpointTask, discover, installAgents, resume, specImpact, workflow, writeConstitution, type WorkflowMode } from '../app/spec-intel';
import { single, UsageError, type ParsedArgs } from './args';

interface IO {
  cwd: string;
  write: (text: string) => void;
}

const EXIT: Record<GateStatus, number> = { PASS: 0, FAIL: 1, NOT_VERIFIED: 2 };
const READINESS_EXIT = { ready: 0, 'needs-work': 2, 'not-ready': 1 } as const;
const list = (args: ParsedArgs, name: string) => args.values.get(name)?.flatMap((value) => value.split(',')).map((value) => value.trim()).filter(Boolean) ?? [];
const json = (io: IO, value: unknown) => io.write(`${JSON.stringify(value, null, 2)}\n`);
const errors = (problems: SpecProblem[]) => problems.filter((problem) => problem.severity === 'error').length;

function printProblems(io: IO, problems: SpecProblem[]): void {
  for (const problem of problems) io.write(`${problem.severity === 'error' ? 'error' : 'warning'} ${problem.code} ${problem.at}: ${problem.message}\n`);
}

export const SPEC_INTEL_USAGE = [
  'constitution | analyze <id> | roles <id> | discover | baseline [--gate ids] | impact [--files p] [--since ref]',
  'context <id> <task> [--budget bytes] | checkpoint <id> <task> <pending|in-progress|done|blocked|deferred> [--reason "…"] | resume <id>',
  'workflow <greenfield|brownfield|change> [id] | agents [--host <host>,...] [--force]   default claude-code,codex,cursor,windsurf; see hosts list',
  'change propose <spec> --id <change> "<why>" [--files p] [--since ref] | change review|apply|verify|archive <spec> <change>',
].join(' | ');

function need(values: Array<string | undefined>, count: number): string[] {
  if (values.length < count || values.slice(0, count).some((value) => !value)) throw new UsageError(`Usage: spec ${SPEC_INTEL_USAGE}`);
  return values as string[];
}

/** The spec intelligence actions; null when the action is not one of them. */
export async function commandSpecIntel(action: string | undefined, rest: string[], args: ParsedArgs, io: IO): Promise<number | null> {
  const project = resolve(io.cwd, single(args, 'project') ?? '.');
  const asJson = args.switches.has('json');
  switch (action) {
    case 'constitution': {
      const outcome = writeConstitution(project);
      io.write(`Wrote ${outcome.path} (${outcome.principles} principles). Edit it; specs locked from now on record its digest.\n`);
      return 0;
    }
    case 'analyze':
    case 'roles': {
      const [id] = need(rest, 1);
      const outcome = analyzeProjectSpec(project, id!);
      if (asJson) json(io, action === 'roles' ? { complexity: outcome.analysis.complexity, roles: outcome.analysis.roles } : outcome);
      else if (action === 'roles') {
        io.write(`Complexity: ${outcome.analysis.complexity}\n`);
        for (const role of outcome.analysis.roles) io.write(`${role.id} (${role.agent}): ${role.reasons.join('; ')}\n`);
      } else {
        const { analysis, work } = outcome;
        printProblems(io, [...outcome.problems, ...analysis.findings]);
        for (const check of analysis.checks) io.write(`${check.ok === null ? '·' : check.ok ? '✓' : '✗'} ${check.label} (${check.weight}): ${check.detail}\n`);
        io.write(`Readiness: ${analysis.readiness}, score ${analysis.score}/100. Complexity ${analysis.complexity}. Roles: ${analysis.roles.map((role) => role.id).join(', ') || 'none'}.\n`);
        if (analysis.questions.length) io.write(`Questions that change the outcome:\n${analysis.questions.map((question) => `  ${question}\n`).join('')}`);
        io.write(`Waves: ${work.waves.map((wave) => wave.join(' ')).join(' → ') || 'none'}. Critical path: ${work.criticalPath.tasks.join(' → ') || 'none'} (${work.criticalPath.length} ${work.criticalPath.weighted ? 'effort points' : 'tasks'}).\n`);
      }
      return READINESS_EXIT[outcome.analysis.readiness];
    }
    case 'discover': {
      const { discovery, path } = discover(project);
      if (asJson) json(io, discovery);
      else io.write(`Languages: ${discovery.languages.join(', ') || 'none'} · frameworks: ${discovery.frameworks.join(', ') || 'none'} · tests: ${discovery.testRunners.join(', ') || 'none'}\nFiles: ${discovery.files}${discovery.truncated ? ' (scan truncated)' : ''} · modules: ${discovery.modules.length} · specs: ${discovery.specs.join(', ') || 'none'} · constitution: ${discovery.constitution ? 'yes' : 'no'}\nSaved ${path} (commit ${discovery.commit ?? 'none'}${discovery.dirty ? ', uncommitted changes' : ''}).\n`);
      return 0;
    }
    case 'baseline': {
      const outcome = await baseline(project, { gates: list(args, 'gate') });
      if (asJson) json(io, outcome.baseline);
      else for (const [gate, result] of Object.entries(outcome.baseline.gates)) io.write(`${gate}: ${result.status}${result.reason ? ` — ${result.reason}` : ''}\n`);
      io.write(`Baseline saved: ${outcome.path}. Report: ${outcome.reportPath}\n`);
      return 0;
    }
    case 'impact': {
      const since = single(args, 'since');
      const impact = specImpact(project, { files: [...list(args, 'files'), ...rest], ...(since ? { since } : {}) });
      if (asJson) json(io, impact);
      else io.write(`Files: ${impact.files.length} · modules: ${impact.modules.join(', ') || 'none'} · risk ${impact.risk}${impact.riskReasons.length ? ` (${impact.riskReasons.join('; ')})` : ''}\nRelated tests: ${impact.relatedTests.join(', ') || 'none'}\nUnmapped: ${impact.unmappedFiles.join(', ') || 'none'}\n`);
      return 0;
    }
    case 'context': {
      const [id, task] = need(rest, 2);
      const budget = single(args, 'budget');
      const { context, path } = buildTaskContext(project, id!, task!, budget ? { budgetBytes: Number(budget) } : {});
      if (asJson) json(io, context);
      else {
        for (const item of context.items) io.write(`[${item.kind}] ${item.id}: ${item.text}\n`);
        io.write(`${context.bytes}/${context.budgetBytes} bytes${context.dropped.length ? `; left out: ${context.dropped.map((item) => item.id).join(', ')}` : ''}. Agent: ${context.agent ?? 'any'}. Saved ${path}.\n`);
      }
      return 0;
    }
    case 'checkpoint': {
      const [id, task, state] = need(rest, 3);
      const next = checkpointTask(project, id!, task!, state!, args.values.get('reason')?.join(', '));
      io.write(`${task} ${next.tasks[task!]!.state}. This records progress only; spec verify decides PASS.\n`);
      return 0;
    }
    case 'resume': {
      const [id] = need(rest, 1);
      const outcome = resume(project, id!);
      if (asJson) json(io, outcome);
      else {
        if (outcome.staleLock) io.write('spec.md changed after it was locked: run spec plan first.\n');
        io.write(`Next: ${outcome.next.join(', ') || 'none'} · in progress: ${outcome.inProgress.join(', ') || 'none'} · done: ${outcome.done.length}\n`);
        for (const item of [...outcome.blocked, ...outcome.deferred]) io.write(`Held: ${item.task}: ${item.note ?? ''}\n`);
        if (outcome.waiting.length) io.write(`Waiting on held tasks: ${outcome.waiting.join(', ')}\n`);
        if (outcome.staleContexts.length) io.write(`Stale context, rebuild with spec context: ${outcome.staleContexts.join(', ')}\n`);
      }
      return 0;
    }
    case 'workflow': {
      const [mode] = need(rest, 1);
      if (!['greenfield', 'brownfield', 'change'].includes(mode!)) throw new UsageError('Usage: spec workflow <greenfield|brownfield|change> [id]');
      const steps = workflow(project, mode as WorkflowMode, rest[1]);
      if (asJson) json(io, steps);
      else steps.forEach((step, index) => io.write(`${index + 1}. [${step.done === null ? ' ' : step.done ? 'x' : ' '}] ${step.step}: ${step.command}\n`));
      return 0;
    }
    case 'agents': {
      const hosts = list(args, 'host');
      const unknown = hosts.filter((host) => !isHostId(host));
      if (unknown.length) throw new UsageError(`Unknown host(s): ${unknown.join(', ')} (${HOST_IDS.join(', ')})`);
      const results = installAgents(project, { hosts: hosts.filter(isHostId), force: args.switches.has('force') });
      for (const item of results) io.write(`${item.action === 'unsupported' ? `UNSUPPORTED ${item.host}` : `${item.action} ${item.path}`}${item.reason ? ` (${item.reason})` : ''}\n`);
      return results.some((item) => item.action === 'skipped' || item.action === 'unsupported') ? 2 : 0;
    }
    case 'change':
      return commandChange(rest, args, io, project);
    default:
      return null;
  }
}

async function commandChange(rest: string[], args: ParsedArgs, io: IO, project: string): Promise<number> {
  const [step, spec, ...more] = rest;
  switch (step) {
    case 'propose': {
      const id = single(args, 'id');
      if (!spec || !id) throw new UsageError('Usage: spec change propose <spec> --id <change> "<why>" [--files p] [--since ref]');
      const since = single(args, 'since');
      const title = args.values.get('title')?.join(', ');
      const outcome = proposeChange(project, spec, id, more.join(' '), { files: list(args, 'files'), ...(since ? { since } : {}), ...(title ? { title } : {}) });
      io.write(`Wrote ${outcome.path}${outcome.impact ? ` with the impact of ${outcome.impact.files.length} file(s), risk ${outcome.impact.risk}` : ''}. Fill the deltas, then: spec change review ${spec} ${id}\n`);
      return 0;
    }
    case 'review': {
      const [id] = need(more, 1);
      const problems = reviewProjectChange(project, spec!, id!);
      if (args.switches.has('json')) json(io, problems);
      else printProblems(io, problems);
      io.write(errors(problems) ? `${errors(problems)} error(s): not ready to apply.\n` : `Ready to apply: spec change apply ${spec} ${id}\n`);
      return errors(problems) ? 1 : 0;
    }
    case 'apply': {
      const [id] = need(more, 1);
      const outcome = applyProjectChange(project, spec!, id!);
      printProblems(io, outcome.problems);
      if (!outcome.lock) {
        io.write('Not applied: fix the errors above.\n');
        return 1;
      }
      io.write(`Locked ${spec}/changes/${id} (${outcome.lock.requirements.length} requirement(s), ${outcome.lock.tasks.length} task(s)). Implement, then: spec change verify ${spec} ${id}\n`);
      return 0;
    }
    case 'verify': {
      const [id] = need(more, 1);
      const runId = single(args, 'run');
      const outcome = await verifyProjectChange(project, spec!, id!, runId ? { runId } : {});
      if (args.switches.has('json')) json(io, { status: outcome.status, change: outcome.change, unchanged: outcome.unchanged, tasks: outcome.tasks });
      else {
        for (const gap of [...outcome.change.gaps, ...(outcome.unchanged?.gaps ?? []), ...outcome.tasks.gaps]) io.write(`- ${gap.type} ${gap.at}: ${gap.detail}\n`);
        io.write(`Change ${spec}/${id}: ${outcome.status}. Gates: ${outcome.gates.reportPath}${outcome.recorded ? `. Archive with: spec change archive ${spec} ${id}` : ''}\n`);
      }
      return EXIT[outcome.status];
    }
    case 'archive': {
      const [id] = need(more, 1);
      const outcome = archiveChange(project, spec!, id!);
      io.write(`Archived to ${outcome.archivedTo}; specs/${spec}/spec.md updated and ${outcome.plan.lock ? 're-locked' : 'NOT re-locked (run spec plan)'}.\n`);
      return outcome.plan.lock ? 0 : 1;
    }
    default:
      throw new UsageError('Usage: spec change propose|review|apply|verify|archive <spec> …');
  }
}
