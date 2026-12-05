import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createProject } from '../app/create';
import { impactDependents, runImpact } from '../app/impact';
import { keepApprovalsFrom, PACK_APPROVALS } from '../app/packs';
import { readPlan, runPlan } from '../app/plan';
import { runSetup, type SetupOutcome } from '../app/setup';
import { doctor, MANIFEST_PATH, readManifest, rollback, type ConflictStrategy, type PlannedChange } from '../installer';
import { ADAPTER_IDS, type AdapterId } from '../registry';
import { printable } from '../shared/printable';
import { readProjectFile } from '../shared/project-fs';
import { oneOf, parseArgs, single, UsageError, type ParsedArgs } from './args';
import { runCatalogValidate } from './catalog-validate';
import { commandGates, commandIsolation, commandReport, commandRun } from './run-commands';
import { commandExplore } from './explore-commands';
import { commandRepo } from './repo-commands';
import { commandContext } from './context-commands';
import { commandFoundation } from './foundation-commands';
import { commandTeam } from './team-commands';
import { commandHosts } from './hosts-commands';
import { commandPack } from './pack-commands';
import { commandHandoff, commandMemory } from './memory-commands';
import { commandDesign, commandSpec } from './spec-commands';
import { MODES, planOverrides } from './plan-options';
import { renderImpact, renderPlan } from './plan-output';
import { resolveCreateConfig, type Ask } from './create-config';

const PACKAGE_ROOT = join(__dirname, '..', '..');
const BIN = 'create-ai-agent-setup';
const STRATEGIES: readonly ConflictStrategy[] = ['write-new', 'skip', 'backup-overwrite'];

export interface CliIO {
  cwd: string;
  write: (text: string) => void;
  error: (text: string) => void;
  /** Interactive question; null when stdin is not a terminal. */
  ask: Ask | null;
}

/** Everyday commands: what most users need. */
const HELP = `${BIN} — AI engineering configuration for Claude Code and Codex

Usage:
  ${BIN} [project-name] [options]        Create a new project (V1 compatible)
  ${BIN} create <project-name> [options]
  ${BIN} setup [dir] [options]           Add AI engineering configuration to an existing project
  ${BIN} diff [dir] [options]            Show what setup would change (no writes)
  ${BIN} update [dir] [options]          Update a V2 installation to this version's catalog (keeps adapters and profile)
  ${BIN} doctor [dir]                    Check an install against its manifest
  ${BIN} rollback [dir] [--force]        Undo the latest install transaction
  ${BIN} gates list|run|history [dir]    Quality gates: support status, run with evidence, history

Create options (V1):
  -t, --type <type>        backend, frontend, fullstack, mobile
  -f, --framework <fw>     backend: express, nestjs · frontend: nextjs, vite · mobile: expo, cli
  -u, --ui <library>       frontend only: shadcn, antd, chakra, semantic
  -T, --tier <tier>        starter, standard, strict (selects the profile)
  -d, --db <database>      postgresql, mysql, sqlite, none
  -c, --codegraph          Run the third-party CodeGraph setup (network)
  -H, --honesty            Include the honesty rule
  -y, --yes                Use defaults; do not prompt

Setup / diff options:
  -a, --adapter <ids>      claude-code, codex (comma separated; default: detected, else claude-code)
      --profile <id>       Profile id (default profile.standard)
      --strategy <s>       Conflicts: write-new (default), skip, backup-overwrite
      --enable-tool <id>   Opt in to a tool entry, e.g. tool.mcp-github (repeatable)
      --dry-run            Plan only
  -y, --yes                Apply without asking

Gate options:
      --gate <ids>         Gates to run in addition to the required ones
                           (regression gates: gate.no-regression, gate.regression-proof, gate.coverage-no-drop)
      --skip <ids>         Skip gates (a skipped required gate is NOT_VERIFIED, never PASS)
      --run <run-id>       Attach the results to an existing run
  Exit codes: 0 PASS, 1 FAIL, 2 NOT_VERIFIED.

Advanced commands: plan, explain, impact, run, report, isolation, catalog.
  See them with: ${BIN} --help --all   (or ${BIN} <command> --help)

  -h, --help               Show this help
  -v, --version            Show the version
`;

/** Planning, execution runs, reports and isolation: shown with --help --all or <command> --help. */
const ADVANCED_HELP = `
Advanced commands:
  ${BIN} plan "<task>" [options]         Propose a plan: domains, agents, skills, gates, cost (preview)
  ${BIN} explain <plan-id>               Show the explanation of a saved plan
  ${BIN} impact [files...] [--since ref] What changed files touch: areas, risk, tests, owners
  ${BIN} run <action> …                  Execution runs (preview): create <plan-id>, approve, deliver,
                                         event, verify, approve-step, cancel, status <run-id>
  ${BIN} report [dir] [--since d] [--json]  Execution report across runs and gate history
  ${BIN} report [dir] --kpi [--since d] [--json]  Every KPI, measured or NOT_VERIFIED
  ${BIN} isolation check                 What runtime isolation this platform can enforce
  ${BIN} catalog validate [catalog-dir]  Validate a catalog
  ${BIN} spec <action> …                 Spec Core (preview): specify "<request>" --id <id>, clarify <id>
                                         [--answer Q-1=…], check, plan, tasks, verify <id> [--run <run-id>]
                                         constitution, analyze|roles <id>, discover, baseline, impact,
                                         context <id> <task>, checkpoint <id> <task> <state>, resume <id>,
                                         workflow <greenfield|brownfield|change>, agents,
                                         change propose|review|apply|verify|archive <spec> <change>
  ${BIN} design <action> …               Design Core (preview): recommend "<brief>", search "<words>",
                                         extract, init "<brief>" [--product id] [--stack s] [--locale vi]
                                         [--from-existing], check, critique, baseline, export [--agent …]
  ${BIN} memory <action> …               Project memory (preview): list, show, relevant --files, check,
                                         propose --kind --title --statement --scope --evidence, revise,
                                         approve|reject|retire <id> --by "<name>", rollback <id> --to <v>
  ${BIN} handoff write|show              Where work stands for the next session (--message "…")
  ${BIN} hosts list|show <host>|check    What each coding agent host supports, how it is known, and the
                                         fallback when it is not (read-only; --json)
  ${BIN} pack add|update|approve|remove|list|verify|search   Catalog packs from a directory, git or a
                                         registry (preview): checked, pinned by digest, approved by a person
                                         on each machine
  ${BIN} explore [words] | show <id> | profile <id>   Search the catalog and installed packs (read-only)
  ${BIN} repo index|status|map|related <file…>   Import graph of the project (preview): architecture
                                         map, module cycles, files related to a change (--depth, --mermaid)
  ${BIN} context status|index|impact|symbols|pack|run|search|show|list|purge|note|journal   Context
                                         Intelligence (preview): impact with tests and decisions, a context
                                         pack within a byte budget, large command output kept out of the
                                         conversation (context run -- <cmd>). See context --help
  ${BIN} foundation list|search|show|validate|facts|select|verify|adopt|check|apply|status   Engineering
                                         foundation (preview): Base Code standards, verified Base Source Code
                                         with license and provenance, chosen for a task with reasons
  ${BIN} team list|show|modes|plan          Engineering roles over the catalog agents and delivery modes
                                         (greenfield, brownfield, feature, change, bugfix, refactor, perf,
                                         security); plan --mode <m> --task "…" adds the foundation per role

Plan options:
      --project <dir>      Project to plan for (default: current directory)
      --mode <m>           hybrid (default: propose), automatic, manual
      --domain, --agent, --skill, --workflow <ids>      Select (comma separated)
      --exclude-agent <ids>  Exclude agents (never re-added silently)
      --allow-tools <intents>  Narrow tools, e.g. fs.read,cmd
      --budget <bytes>     Context budget
      --approve-at <points>  plan, each-step, gates
      --files <paths>      Changed files to take into account (comma separated)
      --changed            Use uncommitted git changes as the changed files
      --since <ref>        Use git changes since a ref
      --json               Print the plan as JSON

Run options:
      --host <id>          deliver: claude-code or codex (needs the CLI on PATH; --dry-run prints it)
      --timeout <seconds>  deliver: stop the host after this long (default 3600); Ctrl-C cancels
      --event-command <c>  deliver: how the agent reports events (default: npx create-ai-agent-setup run event <run-id>)
      --isolation <p>      deliver: none (default), restricted (OS sandbox), isolated (separate OS user); refused if not enforceable
      --network <m>        deliver: allow (default) or deny, with --isolation
      --pass-env <names>   deliver: extra environment variable names the isolated agent may see (comma-separated)
      --type, --step, --reason, --message, --evidence   event: what the agent reports
      --decline            approve-step: decline instead of approve
`;

const ADVANCED_COMMANDS = ['plan', 'explain', 'impact', 'run', 'report', 'isolation', 'catalog', 'spec', 'design', 'memory', 'handoff', 'hosts', 'pack', 'explore', 'repo', 'context', 'foundation', 'team'];

/** Everyday help, plus the advanced commands with --all or when asking about one of them. */
function helpText(args: ParsedArgs): string {
  const topic = args.positionals[0];
  return args.switches.has('all') || (topic !== undefined && ADVANCED_COMMANDS.includes(topic)) ? HELP + ADVANCED_HELP : HELP;
}

function packageVersion(): string {
  return (JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { version: string }).version;
}

function adaptersOf(args: ParsedArgs): AdapterId[] | undefined {
  return args.values.get('adapter')?.map((id) => oneOf('adapter', id, ADAPTER_IDS)!);
}

function changeNote(change: PlannedChange): string {
  if (change.target !== change.path) return `  ← conflict: ${change.reason}`;
  if (change.action === 'skip') return `  (${change.reason})`;
  return '';
}

function printPlan(outcome: SetupOutcome, io: CliIO, withDiffs: boolean): number {
  const pending = outcome.plan.changes.filter((change) => change.action !== 'unchanged');
  io.write(`Project: ${outcome.project.languages.join(', ') || 'unknown stack'}${outcome.project.frameworks.length ? ` (${outcome.project.frameworks.join(', ')})` : ''}\n`);
  io.write(`Adapters: ${outcome.adapters.join(', ')} · profile ${outcome.plan.meta.profile}\n`);
  for (const change of pending) {
    const note = changeNote(change);
    io.write(`  ${change.action.padEnd(9)} ${change.target}${note}\n`);
    if (withDiffs && change.diff) io.write(`${change.diff}\n`);
  }
  const unchanged = outcome.plan.changes.length - pending.length;
  io.write(`${pending.length} change(s), ${unchanged} unchanged.\n`);
  for (const diagnostic of outcome.diagnostics) io.write(`warning ${diagnostic.code}: ${diagnostic.message}\n`);
  return pending.length;
}

async function commandSetup(args: ParsedArgs, io: CliIO, diffOnly: boolean, defaults: { adapters?: AdapterId[]; profileId?: string } = {}): Promise<number> {
  const root = resolve(io.cwd, args.positionals[0] ?? '.');
  const adapters = adaptersOf(args) ?? defaults.adapters;
  const profileId = single(args, 'profile') ?? defaults.profileId;
  const options = {
    root,
    ...(adapters ? { adapters } : {}),
    ...(profileId ? { profileId } : {}),
    enabledTools: args.values.get('enable-tool') ?? [],
    conflictStrategy: oneOf('strategy', single(args, 'strategy'), STRATEGIES) ?? 'write-new',
  };
  const preview = runSetup({ ...options, dryRun: true });
  const pending = printPlan(preview, io, diffOnly);
  if (diffOnly || args.switches.has('dry-run') || pending === 0) {
    if (pending === 0) io.write('Already up to date.\n');
    return 0;
  }
  if (!args.switches.has('yes')) {
    if (!io.ask) {
      io.error('Not applied: re-run with --yes to apply, or use --dry-run / diff to review.\n');
      return 1;
    }
    if (!/^y(es)?$/i.test((await io.ask(`Apply ${pending} change(s)? (y/N): `)).trim())) {
      io.write('Cancelled. Nothing was written.\n');
      return 1;
    }
  }
  const applied = runSetup(options).applied;
  io.write(applied ? `Applied transaction ${applied.transactionId}. Undo with: ${BIN} rollback\n` : 'Already up to date.\n');
  return 0;
}

/**
 * `update` (docs/v2/07 §4.4, Path D): setup again with the adapters and profile recorded in the
 * manifest, after showing whether the bundled catalog changed. Only for projects installed by V2.
 */
async function commandUpdate(args: ParsedArgs, io: CliIO): Promise<number> {
  const root = resolve(io.cwd, args.positionals[0] ?? '.');
  const manifest = readManifest(root);
  if (!manifest) {
    io.error(`No V2 installation in ${root} (${MANIFEST_PATH} is missing); run ${BIN} setup first.\n`);
    return 1;
  }
  const installed = { adapters: Object.keys(manifest.adapters) as AdapterId[], profileId: manifest.profile };
  const next = runSetup({ root, ...installed, dryRun: true }).plan.meta.catalogDigest;
  const short = (digest: string) => digest.replace(/^sha256:/, '').slice(0, 12);
  io.write(next === manifest.catalogDigest ? `Catalog unchanged (${short(next)}).\n` : `Catalog ${short(manifest.catalogDigest)} → ${short(next)}.\n`);
  return commandSetup(args, io, false, installed);
}

async function commandCreate(args: ParsedArgs, io: CliIO): Promise<number> {
  const ask: Ask = io.ask ?? (() => Promise.resolve(''));
  const config = await resolveCreateConfig(args, ask);
  io.write(`Creating ${config.projectName} (${[config.type, config.framework, config.ui].filter(Boolean).join('/')}, ${config.tier}, adapters: ${config.adapters.join(', ')})…\n`);
  const outcome = createProject({ cwd: io.cwd, ...config });
  io.write(`Created ${outcome.projectDir} from template ${outcome.template}; ${outcome.setup.applied?.created.length ?? 0} AI configuration file(s) installed.\n`);
  for (const warning of [...outcome.warnings, ...outcome.setup.diagnostics.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`)]) {
    io.write(`warning ${warning}\n`);
  }
  io.write(`\nNext steps:\n  cd ${config.projectName}\n  npm install\n  cp .env.example .env\n`);
  return 0;
}

function commandPlan(args: ParsedArgs, io: CliIO): number {
  const task = args.positionals.join(' ').trim();
  if (!task) throw new UsageError('Usage: plan "<task description>"');
  const files = args.values.get('files');
  const since = single(args, 'since');
  const { plan, savedTo } = runPlan({
    root: resolve(io.cwd, single(args, 'project') ?? '.'),
    task,
    mode: oneOf('mode', single(args, 'mode'), MODES) ?? 'hybrid',
    overrides: planOverrides(args),
    ...(files ? { files } : {}),
    ...(since ? { since } : {}),
    changed: args.switches.has('changed'),
  });
  io.write(args.switches.has('json') ? `${JSON.stringify(plan, null, 2)}\n` : renderPlan(plan));
  if (!args.switches.has('json')) {
    io.write(savedTo ? `Saved: ${savedTo}. Show it again with: ${BIN} explain ${plan.id}\n` : 'Not saved: the project has no ai-agent-setup install (run setup first).\n');
  }
  return plan.status === 'invalid' ? 1 : 0;
}

function commandImpact(args: ParsedArgs, io: CliIO): number {
  const since = single(args, 'since');
  const root = resolve(io.cwd, single(args, 'project') ?? '.');
  const outcome = runImpact({ root, files: args.positionals, ...(since ? { since } : {}) });
  io.write(args.switches.has('json') ? `${JSON.stringify(outcome.impact, null, 2)}\n` : renderImpact(outcome, impactDependents(root, outcome.impact)));
  return 0;
}

function commandExplain(args: ParsedArgs, io: CliIO): number {
  const id = args.positionals[0];
  if (!id) throw new UsageError('Usage: explain <plan-id>');
  const plan = readPlan(resolve(io.cwd, single(args, 'project') ?? '.'), id);
  io.write(args.switches.has('json') ? `${JSON.stringify(plan.explain, null, 2)}\n` : renderPlan(plan));
  return 0;
}

function commandDoctor(args: ParsedArgs, io: CliIO): number {
  const report = doctor(resolve(io.cwd, args.positionals[0] ?? '.'));
  if (report.healthy) io.write(`Healthy: ${report.manifest!.files.length} managed file(s), ${report.manifest!.sections.length} managed section(s).\n`);
  for (const issue of report.issues) io.write(`${issue.code}${issue.path ? ` ${issue.path}` : ''}: ${issue.message}\n`);
  return report.healthy ? 0 : 1;
}

function commandRollback(args: ParsedArgs, io: CliIO): number {
  const root = resolve(io.cwd, args.positionals[0] ?? '.');
  const approvals = readProjectFile(root, PACK_APPROVALS)?.toString('utf8') ?? null;
  const result = rollback(root, { force: args.switches.has('force') });
  // A pack approval is a person's decision: rollback may withdraw one, never restore one.
  const withdrawn = keepApprovalsFrom(root, approvals);
  io.write(`Rolled back ${result.transactionId}: restored ${result.restored.length} file(s), removed ${result.removed.length} file(s).\n`);
  if (withdrawn.length) io.write(`Pack approval(s) not restored: ${withdrawn.join(', ')}. Read the pack, then run pack approve.\n`);
  return 0;
}

export async function main(argv: readonly string[], terminal: CliIO): Promise<number> {
  // Output can quote text from outside the toolkit (packs, registries, diffs): no control character
  // other than tab and newline reaches the terminal, whichever command prints it.
  const io: CliIO = { ...terminal, write: (text) => terminal.write(printable(text)), error: (text) => terminal.error(printable(text)) };
  try {
    const args = parseArgs(argv);
    switch (args.command) {
      case 'help':
        io.write(helpText(args));
        return 0;
      case 'version':
        io.write(`${BIN} ${packageVersion()}\n`);
        return 0;
      case 'create':
        return await commandCreate(args, io);
      case 'setup':
        return await commandSetup(args, io, false);
      case 'diff':
        return await commandSetup(args, io, true);
      case 'update':
        return await commandUpdate(args, io);
      case 'doctor':
        return commandDoctor(args, io);
      case 'rollback':
        return commandRollback(args, io);
      case 'plan':
        return commandPlan(args, io);
      case 'explain':
        return commandExplain(args, io);
      case 'impact':
        return commandImpact(args, io);
      case 'gates':
        return await commandGates(args, io);
      case 'run':
        return await commandRun(args, io);
      case 'isolation':
        return commandIsolation(args, io);
      case 'report':
        return commandReport(args, io);
      case 'spec':
        return await commandSpec(args, io);
      case 'design':
        return await commandDesign(args, io);
      case 'memory':
        return await commandMemory(args, io);
      case 'handoff':
        return commandHandoff(args, io);
      case 'hosts':
        return commandHosts(args, io);
      case 'pack':
        return await commandPack(args, io);
      case 'explore':
        return commandExplore(args, io);
      case 'repo':
        return commandRepo(args, io);
      case 'context':
        return await commandContext(args, io);
      case 'foundation':
        return await commandFoundation(args, io);
      case 'team':
        return commandTeam(args, io);
      case 'catalog':
        if (args.positionals[0] !== 'validate') throw new UsageError('Usage: catalog validate [catalog-dir]');
        return runCatalogValidate(resolve(io.cwd, args.positionals[1] ?? join(PACKAGE_ROOT, 'catalog')), (line) => io.write(`${line}\n`));
    }
  } catch (error) {
    io.error(`Error: ${(error as Error).message}\n`);
    if (error instanceof UsageError) io.error(`Run ${BIN} --help for usage.\n`);
    return 1;
  }
}

function terminalAsk(): Ask {
  return (question) =>
    new Promise((resolveAnswer) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      rl.question(question, (answer) => {
        rl.close();
        resolveAnswer(answer);
      });
    });
}

/** Entry point used by bin/cli.js. */
export function run(argv: readonly string[]): void {
  // A reader that stops early (`| head`) closes the pipe; that is not an error of the command.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(process.exitCode ?? 0);
    throw error;
  });
  const io: CliIO = {
    cwd: process.cwd(),
    write: (text) => process.stdout.write(text),
    error: (text) => process.stderr.write(text),
    ask: process.stdin.isTTY ? terminalAsk() : null,
  };
  void main(argv, io).then((code) => {
    process.exitCode = code;
  });
}
