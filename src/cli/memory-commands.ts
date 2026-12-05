import { resolve } from 'node:path';
import { readLatestHandoff, renderHandoff, writeHandoff } from '../app/handoff';
import { checkEvidence, decideMemory, loadMemory, memoryForFiles, proposeMemory, reviseMemory, rollbackMemory } from '../app/memory';
import { current, decisionStates, evidenceLabel, MEMORY_KINDS, parseEvidence, type MemoryContent, type MemoryKind } from '../core/memory';
import { oneOf, single, UsageError, type ParsedArgs } from './args';
import type { Ask } from './create-config';
import { confirmByPerson } from './run-commands';

interface IO {
  cwd: string;
  write: (text: string) => void;
  ask?: Ask | null;
}

export const MEMORY_USAGE = [
  'memory list [--status s] | show <id> | relevant --files p | check',
  'memory propose --kind anti-pattern|decision|convention --title "…" --statement "…" --scope globs --evidence run:<id>|commit:<sha>|file:<path>|url:<u>|note:"…" [--alternative "…"]… [--tradeoff "…"]… [--supersedes ids]',
  'memory revise <id> [--title] [--statement] [--scope] [--evidence] [--alternative] [--tradeoff] [--supersedes] [--reason]',
  'memory approve|reject|retire <id> --by "<your name>" [--reason "…"] | rollback <id> --to <version> --by "<your name>" [--reason "…"]',
].join('\n  ');

const project = (args: ParsedArgs, io: IO) => resolve(io.cwd, single(args, 'project') ?? '.');
const json = (io: IO, value: unknown) => io.write(`${JSON.stringify(value, null, 2)}\n`);
/** Free text may contain commas, which the parser splits on; join them back. */
const text = (args: ParsedArgs, name: string) => args.values.get(name)?.join(', ');

/** Evidence values were split on commas: a piece that does not start with a type belongs to the one before. */
/** Decision memory: the options not chosen, what the choice costs, and the entries it replaces. */
function decisionFields(args: ParsedArgs): Pick<MemoryContent, 'alternatives' | 'tradeoffs' | 'supersedes'> {
  const list = (flag: string) => (args.values.get(flag) ?? []).map((item) => item.trim());
  return {
    ...(args.values.has('alternative') ? { alternatives: list('alternative') } : {}),
    ...(args.values.has('tradeoff') ? { tradeoffs: list('tradeoff') } : {}),
    ...(args.values.has('supersedes') ? { supersedes: list('supersedes') } : {}),
  };
}

function evidenceOf(args: ParsedArgs) {
  const pieces = args.values.get('evidence') ?? [];
  const joined: string[] = [];
  for (const piece of pieces) {
    if (/^(run|commit|file|url|note):/.test(piece) || !joined.length) joined.push(piece);
    else joined[joined.length - 1] += `, ${piece}`;
  }
  return joined.map(parseEvidence);
}

function required(args: ParsedArgs, name: string): string {
  const value = text(args, name);
  if (!value?.trim()) throw new UsageError(`memory: --${name} is required\n  ${MEMORY_USAGE}`);
  return value;
}

/** The person's own name, typed by them; never filled in. */
function person(args: ParsedArgs): string {
  const by = text(args, 'by');
  if (!by?.trim()) throw new UsageError('memory: give your name with --by "<name>"; decisions are recorded with the name of the person who made them');
  return by;
}

export async function commandMemory(args: ParsedArgs, io: IO): Promise<number> {
  const [action, id] = args.positionals;
  const root = project(args, io);
  const asJson = args.switches.has('json');
  switch (action) {
    case 'list': {
      const status = single(args, 'status');
      const { records, problems } = loadMemory(root);
      const states = decisionStates(records.map((item) => item.record));
      const rows = records.filter(({ record }) => !status || current(record).status === status).map(({ record, trust, detail }) => {
        const last = current(record);
        const state = states.get(record.id);
        return { id: record.id, version: last.version, kind: last.kind, status: last.status, confidence: last.confidence, trust, detail, title: last.title, decision: state?.state ?? 'proposed', supersededBy: state?.by ?? null };
      });
      if (asJson) json(io, { entries: rows, problems });
      else {
        for (const row of rows) io.write(`${row.id} v${row.version} ${row.kind} ${row.status}${row.confidence ? `, ${row.confidence} confidence` : ''}, ${row.trust}${row.supersededBy ? `, superseded by ${row.supersededBy}` : ''}: ${row.title}\n`);
        if (!rows.length) io.write('No memory entries.\n');
        for (const problem of problems) io.write(`problem: ${problem}\n`);
      }
      return problems.length ? 1 : 0;
    }
    case 'show': {
      if (!id) throw new UsageError(`Usage: ${MEMORY_USAGE}`);
      const loaded = loadMemory(root).records.find((item) => item.record.id === id);
      if (!loaded) throw new Error(`No memory entry ${id}`);
      if (asJson) json(io, loaded);
      else {
        io.write(`${id}: ${loaded.trust} (${loaded.detail})\n`);
        for (const version of loaded.record.versions) {
          io.write(`v${version.version} ${version.at} ${version.status}${version.decidedBy ? ` by ${version.decidedBy}` : ''}${version.confidence ? `, ${version.confidence} confidence` : ''}${version.reason ? ` — ${version.reason}` : ''}\n`);
          io.write(`  ${version.title}: ${version.statement}\n  scope ${version.scope.join(', ')}; evidence ${version.evidence.map(evidenceLabel).join('; ') || 'none'}\n`);
          if (version.alternatives?.length) io.write(`  not chosen: ${version.alternatives.join('; ')}\n`);
          if (version.tradeoffs?.length) io.write(`  trade-offs: ${version.tradeoffs.join('; ')}\n`);
          if (version.supersedes?.length) io.write(`  replaces: ${version.supersedes.join(', ')}\n`);
        }
      }
      return 0;
    }
    case 'relevant': {
      const files = args.values.get('files') ?? [];
      if (!files.length) throw new UsageError('Usage: memory relevant --files <paths>');
      const found = memoryForFiles(root, files);
      if (asJson) json(io, found);
      else {
        for (const item of found.advice) io.write(`${item.id} v${item.version} (${item.confidence ?? 'no'} confidence): ${item.text}\n`);
        if (!found.advice.length) io.write('No approved memory for these files.\n');
        for (const item of found.excluded) io.write(`not used ${item.id}: ${item.trust}, ${item.detail}\n`);
      }
      return 0;
    }
    case 'check': {
      const { records, problems } = loadMemory(root);
      const rows = records
        .filter(({ record }) => current(record).status === 'approved')
        .map(({ record, trust, detail }) => ({ id: record.id, trust, detail, evidence: current(record).evidence.map((item) => checkEvidence(root, item)) }));
      const failing = rows.filter((row) => row.trust === 'violated' || row.evidence.some((check) => check.state === 'broken'));
      if (asJson) json(io, { entries: rows, problems });
      else {
        for (const row of rows) {
          io.write(`${row.id}: ${row.trust}\n`);
          for (const check of row.evidence) io.write(`  ${evidenceLabel(check.evidence)}: ${check.state} (${check.detail})\n`);
        }
        for (const problem of problems) io.write(`problem: ${problem}\n`);
      }
      return failing.length || problems.length ? 1 : 0;
    }
    case 'propose': {
      const content: MemoryContent = {
        kind: oneOf('kind', required(args, 'kind'), MEMORY_KINDS) as MemoryKind,
        title: required(args, 'title'),
        statement: required(args, 'statement'),
        scope: args.values.get('scope') ?? [],
        evidence: evidenceOf(args),
        ...decisionFields(args),
      };
      const created = proposeMemory(root, content);
      io.write(`Proposed ${created.id} (${created.path}). A person approves it with: memory approve ${created.id} --by "<name>"\n`);
      return 0;
    }
    case 'revise': {
      if (!id) throw new UsageError(`Usage: ${MEMORY_USAGE}`);
      const changes = {
        ...(text(args, 'title') ? { title: text(args, 'title')! } : {}),
        ...(text(args, 'statement') ? { statement: text(args, 'statement')! } : {}),
        ...(args.values.has('scope') ? { scope: args.values.get('scope')! } : {}),
        ...(args.values.has('evidence') ? { evidence: evidenceOf(args) } : {}),
        ...decisionFields(args),
      };
      const record = reviseMemory(root, id, changes, text(args, 'reason') ?? null);
      io.write(`${id} v${current(record).version} proposed; it needs approval again.\n`);
      return 0;
    }
    case 'approve':
    case 'reject':
    case 'retire': {
      if (!id) throw new UsageError(`Usage: ${MEMORY_USAGE}`);
      const by = person(args);
      const status = ({ approve: 'approved', reject: 'rejected', retire: 'retired' } as const)[action];
      await confirmByPerson(io, `${action[0]!.toUpperCase()}${action.slice(1)} memory ${id}`, id);
      const reason = text(args, 'reason');
      const record = decideMemory(root, id, { status, by, ...(reason ? { reason } : {}) });
      const last = current(record);
      io.write(`${id} v${last.version} ${last.status}${last.confidence && status === 'approved' ? `, ${last.confidence} confidence` : ''}.\n`);
      return 0;
    }
    case 'rollback': {
      const to = Number(single(args, 'to'));
      if (!id || !Number.isInteger(to) || to < 1) throw new UsageError('Usage: memory rollback <id> --to <version> --by "<name>"');
      const by = person(args);
      await confirmByPerson(io, `Roll back memory ${id} to v${to}`, id);
      const reason = text(args, 'reason');
      const record = rollbackMemory(root, id, to, { by, ...(reason ? { reason } : {}) });
      io.write(`${id} v${current(record).version}: restored v${to} (${current(record).status}).\n`);
      return 0;
    }
    default:
      throw new UsageError(`Usage:\n  ${MEMORY_USAGE}`);
  }
}

/** `handoff write [--message "…"]` and `handoff show`. */
export function commandHandoff(args: ParsedArgs, io: IO): number {
  const [action] = args.positionals;
  const root = project(args, io);
  if (action === 'write') {
    const message = text(args, 'message');
    const { handoff, files } = writeHandoff(root, message ? { message } : {});
    if (args.switches.has('json')) json(io, handoff);
    else io.write(`${renderHandoff(handoff)}\nWritten: ${files.join(', ')}\n`);
    return 0;
  }
  if (action === 'show') {
    const handoff = readLatestHandoff(root);
    if (!handoff) {
      io.write('No handoff yet; write one with: handoff write --message "…"\n');
      return 2;
    }
    if (args.switches.has('json')) json(io, handoff);
    else io.write(renderHandoff(handoff));
    return 0;
  }
  throw new UsageError('Usage: handoff write [--message "…"] | handoff show');
}
