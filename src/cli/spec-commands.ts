import { resolve } from 'node:path';
import type { GateStatus } from '../core/contracts';
import { HOST_IDS, type HostId } from '../adapters/common/host-matrix';
import { AGENT_IDS, type DesignRecommendation, type KnowledgeDomain, type RecommendOptions } from '../core/design';
import { renderTrace, type SpecProblem } from '../core/spec';
import { approveBaseline, checkDesign, critiqueDesign, exportAgentInstructions, extractDesign, initDesign, recommend, searchDesign } from '../app/design';
import { checkSpec, clarify, planSpec, specify, specTasks, verifySpec } from '../app/spec';
import { oneOf, single, UsageError, type ParsedArgs } from './args';
import { planOverrides } from './plan-options';
import { commandSpecIntel, SPEC_INTEL_USAGE } from './spec-intel-commands';

interface IO {
  cwd: string;
  write: (text: string) => void;
}

const EXIT: Record<GateStatus, number> = { PASS: 0, FAIL: 1, NOT_VERIFIED: 2 };
/** Free text may contain commas, which the parser splits on; join them back. */
const text = (args: ParsedArgs, name: string) => args.values.get(name)?.join(', ');
const root = (args: ParsedArgs, io: IO) => resolve(io.cwd, single(args, 'project') ?? '.');
const json = (io: IO, value: unknown) => io.write(`${JSON.stringify(value, null, 2)}\n`);

function printProblems(io: IO, problems: SpecProblem[]): void {
  for (const problem of problems) io.write(`${problem.severity === 'error' ? 'error' : 'warning'} ${problem.code} ${problem.at}: ${problem.message}\n`);
}

/** `--answer Q-1=text` (repeatable); the text may contain `=` and commas. */
function answers(args: ParsedArgs): Record<string, string> {
  const raw = args.values.get('answer');
  if (!raw) return {};
  const joined = raw.join(', ').split(/,\s*(?=Q-\d+=)/);
  return Object.fromEntries(
    joined.map((item) => {
      const at = item.indexOf('=');
      if (at < 1) throw new UsageError('--answer needs Q-<n>=<answer>');
      return [item.slice(0, at).trim(), item.slice(at + 1).trim()];
    }),
  );
}

const SPEC_USAGE = 'Usage: spec specify "<request>" --id <id> | clarify <id> [--answer Q-1=…] | check <id> | plan <id> | tasks <id> | verify <id> [--run <run-id>]';

export async function commandSpec(args: ParsedArgs, io: IO): Promise<number> {
  const [action, ...rest] = args.positionals;
  const project = root(args, io);
  switch (action) {
    case 'specify': {
      const id = single(args, 'id');
      if (!id) throw new UsageError('spec specify needs --id <id>');
      const outcome = specify(project, id, rest.join(' '), text(args, 'title'));
      io.write(`Wrote ${outcome.path}.\n`);
      io.write(outcome.questions.length ? `Answer before planning (spec clarify ${id} --answer Q-1=…):\n${outcome.questions.map((question) => `  ${question}\n`).join('')}` : 'No open question found.\n');
      return 0;
    }
    case 'clarify': {
      const outcome = clarify(project, needId(rest), answers(args));
      if (outcome.answered.length) io.write(`Answered ${outcome.answered.join(', ')}.\n`);
      io.write(outcome.open.length ? `Open:\n${outcome.open.map((question) => `  ${question}\n`).join('')}` : 'No open question.\n');
      return outcome.open.length ? 2 : 0;
    }
    case 'check': {
      const outcome = checkSpec(project, needId(rest));
      if (args.switches.has('json')) json(io, outcome);
      else printProblems(io, outcome.problems);
      const errors = outcome.problems.filter((problem) => problem.severity === 'error').length;
      if (!args.switches.has('json')) io.write(errors ? `${errors} error(s): not ready to plan.\n` : `Consistent${outcome.locked ? ' and locked' : outcome.stale ? '; the lock is stale' : '; not locked yet'}.\n`);
      return errors ? 1 : 0;
    }
    case 'plan': {
      const outcome = planSpec(project, needId(rest), { overrides: planOverrides(args) });
      printProblems(io, outcome.problems);
      if (!outcome.lock) {
        io.write('Not locked: fix the errors above.\n');
        return 1;
      }
      io.write(`Locked specs/${outcome.lock.id}/spec.lock.json (${outcome.lock.requirements.length} requirement(s), ${outcome.lock.tasks.length} task(s)).\n`);
      io.write(outcome.savedTo ? `Plan ${outcome.plan!.id} saved (${outcome.savedTo}); final steps verify the spec. Next: run create ${outcome.plan!.id}\n` : 'No plan saved: the project has no ai-agent-setup install (run setup first).\n');
      return 0;
    }
    case 'tasks': {
      const tasks = specTasks(project, needId(rest));
      if (args.switches.has('json')) json(io, tasks);
      else for (const task of tasks) io.write(`${task.id} ${task.text}\n    covers ${task.covers.join(', ')} · after ${task.after.join(', ') || 'none'} · gates ${task.gates.join(', ')}${task.agent ? ` · ${task.agent}` : ''}\n`);
      return 0;
    }
    case 'verify': {
      const runId = single(args, 'run');
      const outcome = await verifySpec(project, needId(rest), runId ? { runId } : {});
      if (args.switches.has('json')) json(io, outcome.trace);
      else io.write(`${renderTrace(outcome.trace)}\nTrace: ${outcome.files.join(', ')}\nGates: ${outcome.gates.reportPath}\n`);
      return EXIT[outcome.trace.status];
    }
    default: {
      const handled = await commandSpecIntel(action, rest, args, io);
      if (handled === null) throw new UsageError(`${SPEC_USAGE} | ${SPEC_INTEL_USAGE}`);
      return handled;
    }
  }
}

function needId(rest: string[]): string {
  if (!rest[0]) throw new UsageError(SPEC_USAGE);
  return rest[0];
}

function recommendOptions(args: ParsedArgs): RecommendOptions {
  const stack = single(args, 'stack');
  const product = single(args, 'product');
  const locale = single(args, 'locale');
  return { ...(stack ? { stack } : {}), ...(product ? { product } : {}), ...(locale ? { locale } : {}) };
}

function renderRecommendation(recommendation: DesignRecommendation): string {
  const { product, pairing } = recommendation;
  const lines = [`Product: ${product ? product.name : 'none (abstained)'} · confidence ${recommendation.confidence ?? 'none'} · locale ${recommendation.locale}`];
  if (product && pairing) {
    const p = product.palette;
    lines.push(`Palette: primary ${p.primary} on ${p.onPrimary}, accent ${p.accent}, text ${p.foreground} on ${p.background}`, `Type: ${pairing.heading} / ${pairing.body}`);
  }
  lines.push('Why:', ...recommendation.reasons.map((reason) => `  - ${reason}`));
  lines.push(`Rules (${recommendation.rules.length}):`, ...recommendation.rules.map((rule) => `  - ${rule.id} [${rule.check}]: ${rule.require}`));
  return `${lines.join('\n')}\n`;
}

const DESIGN_USAGE = [
  'Usage: design <action>',
  '  recommend "<brief>" [--product id] [--stack s] [--locale vi] [--json]',
  '  search "<words>" [--domain product|style|typography|ux|app|chart|landing|motion|stack|platform|domain|antipattern] [--tag t] [--limit n] [--json]',
  '  extract                         read the styles the project already has into design/extracted.md',
  '  init "<brief>" [--product id] [--stack s] [--locale vi] [--from-existing]',
  '  check [--run <run-id>]          gate.design-system, gate.design-slop, gate.design-render',
  '  critique [--run <run-id>]       scores from what the gates measured; any P0–P2 finding fails',
  '  baseline                        a person approves the current screenshots as the render baseline',
  '  export [--agent all|<host>,...]  all = claude-code,codex,cursor,windsurf; also copilot, opencode, cline (hosts list)',
].join('\n');

const KNOWLEDGE_DOMAINS: readonly KnowledgeDomain[] = ['product', 'style', 'typography', 'ux', 'app', 'chart', 'landing', 'motion', 'stack', 'platform', 'domain', 'antipattern'];

function designAgents(args: ParsedArgs): HostId[] {
  const raw = args.values.get('agent') ?? ['all'];
  if (raw.includes('all')) return [...AGENT_IDS];
  return raw.map((agent) => oneOf('agent', agent, HOST_IDS)!);
}

function limit(args: ParsedArgs): number | undefined {
  const raw = single(args, 'limit');
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 100) throw new UsageError('Option --limit takes a whole number from 1 to 100');
  return value;
}

export async function commandDesign(args: ParsedArgs, io: IO): Promise<number> {
  const [action, ...rest] = args.positionals;
  const brief = rest.join(' ');
  switch (action) {
    case 'recommend': {
      const recommendation = recommend(brief, recommendOptions(args));
      if (args.switches.has('json')) json(io, recommendation);
      else io.write(renderRecommendation(recommendation));
      return recommendation.product ? 0 : 2;
    }
    case 'search': {
      const domain = oneOf('domain', single(args, 'domain'), KNOWLEDGE_DOMAINS);
      const tag = single(args, 'tag');
      const count = limit(args);
      const hits = searchDesign(brief, { ...(domain ? { domain } : {}), ...(tag ? { tag } : {}), ...(count ? { limit: count } : {}) });
      if (args.switches.has('json')) json(io, hits);
      else if (!hits.length) io.write('No match.\n');
      else for (const hit of hits) io.write(`${hit.score.toFixed(2)} [${hit.document.domain}] ${hit.document.title}\n    ${hit.document.text.slice(0, 200)}\n    source: ${hit.document.source.name} ${hit.document.source.ref} (${hit.document.source.license})\n`);
      return hits.length ? 0 : 2;
    }
    case 'extract': {
      const outcome = extractDesign(root(args, io));
      const roles = Object.entries(outcome.extracted.roles);
      io.write(`Read ${outcome.extracted.files} file(s); ${roles.length} colour role(s): ${roles.map(([role, found]) => `${role} ${found.value}`).join(', ') || 'none'}.\nWrote ${outcome.file}. Keep these values with: design init "<brief>" --from-existing\n`);
      return 0;
    }
    case 'init': {
      const outcome = initDesign(root(args, io), brief, { ...recommendOptions(args), fromExisting: args.switches.has('from-existing') });
      io.write(renderRecommendation(outcome.recommendation));
      if (outcome.kept.length) io.write(`Kept from the project:\n${outcome.kept.map((item) => `  - ${item}`).join('\n')}\n`);
      if (outcome.missing.length) io.write(`Not found and not filled: ${outcome.missing.join(', ')}\n`);
      io.write(`Wrote ${outcome.files.join(', ')}. Check with: design check\n`);
      return 0;
    }
    case 'check': {
      const runId = single(args, 'run');
      const outcome = await checkDesign(root(args, io), runId ? { runId } : {});
      for (const record of outcome.gates.report.records.filter((item) => item.gate.startsWith('gate.design-'))) io.write(`${record.gate}: ${record.status}${record.reason ? ` — ${record.reason}` : ''}\n`);
      io.write(`Design: ${outcome.status}. Report: ${outcome.gates.reportPath}\n`);
      return EXIT[outcome.status];
    }
    case 'critique': {
      const runId = single(args, 'run');
      const outcome = await critiqueDesign(root(args, io), runId ? { runId } : {});
      const { result } = outcome;
      io.write(`Design critique: ${result.verdict} · ${result.blocking} blocking · ${result.advisories} advisory\n`);
      for (const area of result.areas) io.write(`  ${area.area}: ${area.score ?? 'not measured'}\n`);
      for (const finding of result.findings) io.write(`${finding.severity} ${finding.area} ${finding.where}: ${finding.detail} → ${finding.fix}\n`);
      io.write(`Wrote ${outcome.files.join(', ')}. Gate report: ${outcome.gates.reportPath}\n`);
      return EXIT[result.verdict];
    }
    case 'baseline': {
      const copied = approveBaseline(root(args, io));
      io.write(`Approved ${copied.length} screenshot(s) as the baseline:\n${copied.map((file) => `  ${file}`).join('\n')}\n`);
      return 0;
    }
    case 'export': {
      const outcome = exportAgentInstructions(root(args, io), designAgents(args));
      if (outcome.written.length) io.write(`Wrote ${outcome.written.join(', ')}\n`);
      if (outcome.unchanged.length) io.write(`Up to date: ${outcome.unchanged.join(', ')}\n`);
      if (outcome.skipped.length) io.write(`Left alone (not written by this tool): ${outcome.skipped.join(', ')}\n`);
      for (const item of outcome.unsupported) io.write(`UNSUPPORTED ${item.host}: no rule format; instead ${item.fallback}\n`);
      io.write(`Same instructions for every agent: body sha256 ${outcome.bodyHash}\n`);
      return outcome.skipped.length || outcome.unsupported.length ? 2 : 0;
    }
    default:
      throw new UsageError(DESIGN_USAGE);
  }
}
