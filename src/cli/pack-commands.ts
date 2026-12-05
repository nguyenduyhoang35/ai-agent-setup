import { resolve } from 'node:path';
import { approvePack, installedPackFiles, installPack, lockEntryApproved, previewPack, readPacksLock, removePack, searchRegistry, updateSpec, verifyPacks, type PackPreview } from '../app/packs';
import { oneLine, printable } from '../shared/printable';
import { single, UsageError, type ParsedArgs } from './args';
import type { Ask } from './create-config';
import { confirmByPerson } from './run-commands';

interface IO {
  cwd: string;
  write: (text: string) => void;
  ask?: Ask | null;
}

export const PACK_USAGE = [
  'pack add <dir | git+<url>[#ref] | <registry>:<id>[@version]> --by "<your name>" [--grant p,…] [--digest sha256:…] [--dry-run]',
  'pack update <id> --by "<your name>" [--from <source>] [--grant p,…] [--dry-run] | pack approve <id> --by "<your name>" | pack remove <id>',
  'pack list | verify | search <registry> [words]   (--json, --project dir)',
].join('\n  ');

const project = (args: ParsedArgs, io: IO) => resolve(io.cwd, single(args, 'project') ?? '.');

function person(args: ParsedArgs, action: string): string {
  const by = args.values.get('by')?.join(', ').trim();
  if (!by) throw new UsageError(`pack ${action}: --by "<your name>" is required: a person decides on a pack`);
  return by;
}
const json = (io: IO, value: unknown) => io.write(`${JSON.stringify(value, null, 2)}\n`);

function describe(io: IO, preview: PackPreview) {
  const { manifest, source, digest, inspection, changes } = preview;
  io.write(`${manifest ? `${manifest.id} ${manifest.version} (${oneLine(manifest.license)}): ${oneLine(manifest.name)}` : 'pack.yaml not read'}\n`);
  io.write(`  source: ${JSON.stringify(source)}\n  digest: ${digest}\n`);
  if (manifest?.provenance?.repository) io.write(`  says it comes from: ${oneLine(manifest.provenance.repository)} (claimed by the pack, not checked)\n`);
  const kinds = new Map<string, number>();
  for (const entry of inspection.entries) kinds.set(entry.kind, (kinds.get(entry.kind) ?? 0) + 1);
  io.write(`  entries: ${[...kinds].map(([kind, count]) => `${count} ${kind}`).join(', ') || 'none'}; ${inspection.files.length} files, ${inspection.bytes} bytes\n`);
  const loaded = (load: string) => inspection.entries.filter((entry) => entry.session === load).map((entry) => entry.id).sort();
  if (loaded('text').length) io.write(`  every session reads the whole text of: ${loaded('text').join(', ')}\n`);
  if (loaded('description').length) io.write(`  every session reads the description of: ${loaded('description').join(', ')}\n`);
  for (const { permission, entries } of inspection.permissions) io.write(`  needs ${permission} (beyond a pack's ceiling) for ${entries.join(', ')}${preview.grants.includes(permission) ? ': granted' : ''}\n`);
  if (preview.replaces) io.write(`  replaces ${preview.replaces.version}: ${changes.added.length} added, ${changes.changed.length} changed, ${changes.removed.length} removed file(s)\n`);
  for (const note of preview.notes) io.write(`  note: ${oneLine(note)}\n`);
  for (const problem of preview.problems) io.write(`  REFUSED: ${oneLine(problem)}\n`);
}

async function install(io: IO, root: string, args: ParsedArgs, preview: PackPreview): Promise<number> {
  describe(io, preview);
  if (preview.problems.length) return 1;
  if (args.switches.has('dry-run')) return 0;
  const by = person(args, 'add');
  await confirmByPerson(io, `Install pack ${preview.manifest!.id} ${preview.manifest!.version} from outside the toolkit`, preview.manifest!.id);
  const { transactionId } = installPack(root, preview, by);
  io.write(`Installed in .ai-agent-setup/packs/${preview.manifest!.id} (transaction ${transactionId}; rollback undoes it). Run update to write it into the host files.\n`);
  return 0;
}

/** `pack`: install, update and remove catalog packs from outside the toolkit (P4 preview). */
export async function commandPack(args: ParsedArgs, terminal: IO): Promise<number> {
  // Everything printed may hold text from a pack: no terminal escapes reach the screen.
  const io: IO = { ...terminal, write: (text) => terminal.write(printable(text)) };
  const [action, target, ...rest] = args.positionals;
  const root = project(args, io);
  const asJson = args.switches.has('json');
  const grants = args.values.get('grant') ?? [];
  switch (action) {
    case 'add': {
      if (!target) throw new UsageError(`Usage: ${PACK_USAGE}`);
      const digest = single(args, 'digest');
      return install(io, root, args, await previewPack(root, target, { grants, ...(digest ? { digest } : {}) }));
    }
    case 'update': {
      const locked = readPacksLock(root).packs.find((pack) => pack.id === target);
      if (!locked) throw new UsageError(`Pack ${target ?? ''} is not installed`);
      // An edited lock could name any source: fetch again only from an entry a person approved here.
      const from = single(args, 'from');
      if (!from && !lockEntryApproved(root, locked)) throw new UsageError(`The lock entry of ${locked.id} (source ${JSON.stringify(locked.source)}) is not approved on this machine, so its source is not used. Read it, then pack approve ${locked.id}, or give the source yourself: pack update ${locked.id} --from <source>`);
      return install(io, root, args, await previewPack(root, from ?? updateSpec(locked), { grants, update: locked.id }));
    }
    case 'approve': {
      if (!target) throw new UsageError(`Usage: ${PACK_USAGE}`);
      const by = person(args, 'approve');
      const locked = readPacksLock(root).packs.find((pack) => pack.id === target);
      if (!locked) throw new UsageError(`Pack ${target} is not installed`);
      io.write(`${locked.id} ${locked.version} from ${JSON.stringify(locked.source)}\n  digest: ${locked.digest}\n  grants: ${locked.grants.join(', ') || 'none'}\n  read these files before approving, in .ai-agent-setup/packs/${locked.id}/:\n${installedPackFiles(root, locked.id).map((path) => `    ${path}\n`).join('')}`);
      await confirmByPerson(io, `Approve pack ${locked.id} ${locked.version} on this machine`, locked.id);
      const { transactionId } = approvePack(root, target, by, { digest: locked.digest, grants: locked.grants });
      io.write(`Approved ${target} on this machine (transaction ${transactionId}; rollback undoes it).\n`);
      return 0;
    }
    case 'remove': {
      if (!target) throw new UsageError(`Usage: ${PACK_USAGE}`);
      await confirmByPerson(io, `Remove pack ${target}`, target);
      const { transactionId, removed } = removePack(root, target);
      io.write(`Removed ${target}: ${removed.length} file(s) (transaction ${transactionId}; rollback undoes it). Run update to remove it from the host files.\n`);
      return 0;
    }
    case 'list': {
      const { packs } = readPacksLock(root);
      if (asJson) json(io, packs);
      else if (!packs.length) io.write('No packs installed.\n');
      else for (const pack of packs) io.write(`${pack.id} ${pack.version} (${pack.license}) from ${pack.source.type}${'commit' in pack.source ? ` ${pack.source.commit.slice(0, 12)}` : ''}, installed by ${pack.installedBy} ${pack.installedAt}${pack.grants.length ? `, grants ${pack.grants.join(', ')}` : ''}\n`);
      return 0;
    }
    case 'verify': {
      const checks = verifyPacks(root);
      if (asJson) json(io, checks);
      else for (const check of checks) io.write(`${check.status === 'ok' ? 'ok' : check.status.toUpperCase()} ${check.id}${check.status === 'changed' ? ` (expected ${check.expected}, found ${check.actual})` : ''}${check.problems.length ? `: ${check.problems.join('; ')}` : ''}\n`);
      return checks.every((check) => check.status === 'ok') ? 0 : 1;
    }
    case 'search': {
      if (!target) throw new UsageError(`Usage: ${PACK_USAGE}`);
      const words = rest.join(' ').toLowerCase().split(/\s+/).filter(Boolean);
      const found = (await searchRegistry(root, target)).filter((entry) => words.every((word) => `${entry.id} ${entry.description}`.toLowerCase().includes(word)));
      if (asJson) json(io, found);
      else for (const entry of found) io.write(`${target}:${entry.id}@${entry.version} (${oneLine(entry.license)}) ${oneLine(entry.description)}\n`);
      return 0;
    }
    default:
      throw new UsageError(`Usage: ${PACK_USAGE}`);
  }
}
