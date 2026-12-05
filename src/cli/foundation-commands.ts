import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  adoptStandards,
  appliedDrift,
  applyFoundation,
  checkStandards,
  evidencePath,
  evidenceState,
  foundationRegistry,
  planApply,
  projectFacts,
  projectUpgrades,
  readFoundationsLock,
  selectForTask,
  verifyImplementation,
} from '../app/foundation';
import { FOUNDATION_KINDS, type Candidate, type FoundationEntry, type FoundationKind } from '../core/foundation';
import { single, UsageError, type ParsedArgs } from './args';

interface IO {
  cwd: string;
  write: (text: string) => void;
}

export const FOUNDATION_USAGE =
  'foundation list|search <words>|show <id>|validate|facts|select --task "…"|verify [id…] [--record]|adopt <std…>|check [std…]|apply <impl> [--to dir] [--dry-run]|status   (--json, --project dir, --kind k, --allow-unverified, --force)';

const json = (io: IO, value: unknown) => io.write(`${JSON.stringify(value, null, 2)}\n`);

function kindOf(args: ParsedArgs): FoundationKind | undefined {
  const kind = single(args, 'kind');
  if (kind === undefined) return undefined;
  const match = FOUNDATION_KINDS.find((candidate) => candidate.toLowerCase() === kind.toLowerCase());
  if (!match) throw new UsageError(`--kind must be one of ${FOUNDATION_KINDS.join(', ')}`);
  return match;
}

const describe = (entry: FoundationEntry) => `${entry.id.padEnd(44)} ${entry.kind.padEnd(14)} ${entry.version.padEnd(7)} ${entry.lifecycle.padEnd(12)} ${entry.name}`;

function printCandidate(io: IO, candidate: Candidate, rejected = false): void {
  io.write(`  ${candidate.id} ${candidate.version} (${candidate.kind.toLowerCase()}) ${rejected ? 'not usable' : `score ${candidate.score.toFixed(2)}`}\n`);
  for (const reason of rejected ? candidate.rejections : candidate.reasons) io.write(`      ${rejected ? '✗' : '✓'} ${reason}\n`);
  for (const caution of candidate.cautions) io.write(`      ! ${caution}\n`);
}

function show(io: IO, id: string, asJson: boolean): number {
  const loaded = foundationRegistry();
  const entry = loaded.registry.get(id);
  if (!entry) throw new UsageError(`No foundation entry ${id}. Run foundation list.`);
  const relations = loaded.registry.relations(id);
  const evidence = evidenceState(loaded, id);
  if (asJson) return (json(io, { entry, relations, evidence }), 0);
  io.write(`${entry.id} ${entry.version} — ${entry.name} (${entry.kind}, ${entry.lifecycle})\n${entry.description}\n`);
  io.write(`License ${entry.license}; provenance ${entry.provenance.origin} from ${entry.provenance.source} (confidence ${entry.provenance.confidence}); security ${entry.security.status}; evidence ${evidence}\n`);
  const applies = entry.appliesTo;
  io.write(`Applies to: languages ${applies.languages.join(', ') || 'any'}; frameworks ${applies.frameworks.map((framework) => `${framework.name} ${framework.versions}`).join(', ') || 'any'}; architectures ${applies.architectures.join(', ') || 'any'}\n`);
  if (entry.kind === 'Standard') {
    io.write(`Builds on rules ${entry.rules.join(', ') || '—'}; extends ${entry.extends.join(', ') || '—'}; precedence ${entry.precedence}\n`);
    for (const check of entry.checks) io.write(`  check ${check.id} (${check.type}${check.severity === 'warning' ? ', warning' : ''}): ${check.title}\n`);
  }
  if (entry.kind === 'Implementation') io.write(`Files: ${entry.files.join(', ')} → ${entry.target}\nTest (${entry.test.toolchain}): ${entry.test.command}\nRuntime dependencies: ${entry.dependencies.runtime.map((dependency) => `${dependency.name} ${dependency.version} (${dependency.license})`).join(', ') || 'none'}\n`);
  if (entry.kind === 'Template') io.write(`Template ${entry.path}: create -t ${entry.create.type}${entry.create.framework ? ` -f ${entry.create.framework}` : ''}\n`);
  const related = Object.entries(relations).filter(([, value]) => (Array.isArray(value) ? value.length : value));
  for (const [name, value] of related) io.write(`${name}: ${Array.isArray(value) ? value.join(', ') : value}\n`);
  return 0;
}

async function verify(io: IO, args: ParsedArgs, ids: string[]): Promise<number> {
  const loaded = foundationRegistry();
  const targets = ids.length ? ids : loaded.registry.list('Implementation').map((entry) => entry.id);
  const record = args.switches.has('record');
  const results = [];
  for (const id of targets) {
    const evidence = await verifyImplementation(loaded, id);
    results.push(evidence);
    if (record) {
      const path = evidencePath(loaded, id);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(evidence, null, 2)}\n`);
    }
    if (!args.switches.has('json')) io.write(`${evidence.status.padEnd(13)} ${id} (${evidence.environment.toolchain}, ${evidence.durationMs} ms)${evidence.reason ? `: ${evidence.reason}` : ''}\n`);
  }
  if (args.switches.has('json')) json(io, results);
  else if (!record) io.write('Not recorded. Add --record to store the evidence in the registry.\n');
  return results.some((evidence) => evidence.status === 'FAIL') ? 1 : 0;
}

/** `foundation`: the Base Code / Base Source Code registry, selection for a task, and what a project uses. */
export async function commandFoundation(args: ParsedArgs, io: IO): Promise<number> {
  const root = resolve(io.cwd, single(args, 'project') ?? '.');
  const asJson = args.switches.has('json');
  const [action, ...rest] = args.positionals;
  switch (action) {
    case 'list': {
      const entries = foundationRegistry().registry.list(kindOf(args));
      if (asJson) return (json(io, entries.map(({ id, kind, name, version, lifecycle, category }) => ({ id, kind, name, version, lifecycle, category }))), 0);
      for (const entry of entries) io.write(`${describe(entry)}\n`);
      io.write(`${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}\n`);
      return 0;
    }
    case 'search': {
      const query = single(args, 'query') ?? rest.join(' ');
      if (!query.trim()) throw new UsageError('Usage: foundation search <words>');
      const { registry } = foundationRegistry();
      const hits = registry.search(query, { ...(kindOf(args) ? { kind: kindOf(args)! } : {}), limit: 10 });
      if (asJson) return (json(io, hits), 0);
      for (const hit of hits) io.write(`${hit.score.toFixed(2).padStart(6)}  ${describe(registry.get(hit.id)!)}\n`);
      if (!hits.length) io.write('No match.\n');
      return 0;
    }
    case 'show':
      if (!rest[0]) throw new UsageError('Usage: foundation show <id>');
      return show(io, rest[0], asJson);
    case 'validate': {
      const { registry, diagnostics } = foundationRegistry();
      if (asJson) return (json(io, { entries: registry.list().length, diagnostics }), diagnostics.some((item) => item.severity === 'error') ? 1 : 0);
      for (const item of diagnostics) io.write(`${item.severity.toUpperCase()} ${item.code} ${item.file}${item.id ? ` (${item.id})` : ''}: ${item.message}\n`);
      const errors = diagnostics.filter((item) => item.severity === 'error').length;
      io.write(`${registry.list().length} entries, ${errors} error(s), ${diagnostics.length - errors} warning(s)\n`);
      return errors ? 1 : 0;
    }
    case 'facts': {
      const facts = projectFacts(root);
      if (asJson) return (json(io, facts), 0);
      io.write(`Languages: ${facts.languages.join(', ') || 'none detected'}\nFrameworks: ${facts.frameworks.map((name) => `${name}${facts.versions[name] ? ` ${facts.versions[name]}` : ''}`).join(', ') || 'none detected'}\nLicense: ${facts.license ?? 'not declared'}\n`);
      io.write(`Architecture (heuristic): ${facts.architectures.map((style) => `${style.style} ${Math.round(style.confidence * 100)}% (${style.evidence.join('; ')})`).join(', ') || 'unknown'}\n`);
      return 0;
    }
    case 'select': {
      const task = single(args, 'task') ?? rest.join(' ');
      if (!task.trim()) throw new UsageError('Usage: foundation select --task "what to build" [--project dir]');
      const selection = selectForTask(root, task, { allowUnverified: args.switches.has('allow-unverified') });
      if (asJson) return (json(io, selection), 0);
      io.write(`Task: ${task}\nProject: ${selection.facts.languages.join(', ') || 'no language detected'}${selection.facts.frameworks.length ? ` · ${selection.facts.frameworks.join(', ')}` : ''}\n`);
      io.write(`\nRecommended (${selection.recommended.length}):\n`);
      for (const candidate of selection.recommended) printCandidate(io, candidate);
      if (!selection.recommended.length) io.write('  none: no verified implementation fits; build it, following the standards below\n');
      io.write(`\nStandards to follow (${selection.standards.length}):\n`);
      for (const candidate of selection.standards) io.write(`  ${candidate.id} — ${candidate.name}\n`);
      if (selection.rejected.length) {
        io.write(`\nNot usable (${selection.rejected.length}):\n`);
        for (const candidate of selection.rejected) printCandidate(io, candidate, true);
      }
      return 0;
    }
    case 'verify':
      return await verify(io, args, rest);
    case 'adopt': {
      if (!rest.length) throw new UsageError('Usage: foundation adopt <standard-id…>');
      const result = adoptStandards(root, rest);
      if (asJson) return (json(io, result), 0);
      io.write(`Adopted ${result.adopted.join(', ') || 'nothing new'}${result.already.length ? `; already adopted ${result.already.join(', ')}` : ''}\n`);
      return 0;
    }
    case 'check': {
      const report = checkStandards(root, rest);
      if (asJson) return (json(io, report), report.status === 'FAIL' ? 1 : 0);
      if (!report.standards.length) {
        io.write('No standard to check: name some, or adopt them with foundation adopt.\n');
        return 0;
      }
      for (const result of report.results) {
        io.write(`${result.status.padEnd(13)} ${result.standard} ${result.check}${result.severity === 'warning' ? ' (warning)' : ''}: ${result.reason}\n`);
        for (const finding of result.findings.slice(0, 10)) io.write(`      ${finding.file}${finding.line ? `:${finding.line}` : ''} ${finding.message}\n`);
      }
      io.write(`${report.status}: ${report.counts.PASS} pass, ${report.counts.FAIL} fail, ${report.counts.NOT_VERIFIED} not verified\n`);
      return report.status === 'FAIL' ? 1 : 0;
    }
    case 'apply': {
      if (!rest[0]) throw new UsageError('Usage: foundation apply <implementation-id> [--to dir] [--dry-run]');
      const target = single(args, 'to');
      const plan = planApply(root, rest[0], { ...(target ? { target } : {}), allowUnverified: args.switches.has('allow-unverified'), force: args.switches.has('force') });
      if (asJson && args.switches.has('dry-run')) return (json(io, plan), plan.refusals.length || plan.conflicts.length ? 1 : 0);
      for (const write of plan.writes) io.write(`  ${write.action === 'create' ? 'create' : 'same  '} ${write.path}  ← ${write.from}\n`);
      for (const path of plan.conflicts) io.write(`  conflict ${path}: exists with other content; move it or apply --to another directory\n`);
      for (const refusal of plan.refusals) io.write(`  refused: ${refusal}\n`);
      for (const caution of plan.cautions) io.write(`  caution: ${caution}\n`);
      if (plan.refusals.length || plan.conflicts.length) return 1;
      if (args.switches.has('dry-run')) {
        io.write('Dry run: nothing written.\n');
        return 0;
      }
      const result = applyFoundation(root, plan);
      if (asJson) return (json(io, result), 0);
      io.write(`Applied ${plan.order.join(', ')} (${result.transactionId}). Undo with rollback. Run the project's tests next.\n`);
      return 0;
    }
    case 'status': {
      const lock = readFoundationsLock(root);
      const drift = appliedDrift(root);
      const upgrades = projectUpgrades(root);
      if (asJson) return (json(io, { lock, drift, upgrades }), 0);
      io.write(`Standards adopted (${lock.standards.length}): ${lock.standards.map((item) => item.id).join(', ') || 'none'}\n`);
      io.write(`Implementations applied (${lock.implementations.length}):\n`);
      for (const item of lock.implementations) io.write(`  ${item.id} ${item.version} (${item.license}) in ${item.target}, ${item.files.length} file(s)\n`);
      for (const item of drift) io.write(`  ${item.state} since apply: ${item.path} (${item.id})\n`);
      for (const advice of upgrades.filter((item) => item.action !== 'none')) io.write(`  ${advice.action} ${advice.id} ${advice.installed}${advice.available ? ` → ${advice.available}` : ''}: ${advice.reason}\n`);
      return 0;
    }
    default:
      throw new UsageError(`Usage: ${FOUNDATION_USAGE}`);
  }
}
