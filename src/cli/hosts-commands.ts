import { resolve } from 'node:path';
import { checkHosts, hostMatrix } from '../app/hosts';
import { CAPABILITIES, CAPABILITY_TITLES, HOSTS, HOST_IDS, hostById, isHostId, matrixMarkdown, type HostId } from '../adapters/common/host-matrix';
import { single, UsageError, type ParsedArgs } from './args';

interface IO {
  cwd: string;
  write: (text: string) => void;
}

export const HOSTS_USAGE = 'hosts list | show <host> | check [--host h,…] [--project dir]   (--json for any)';

const json = (io: IO, value: unknown) => io.write(`${JSON.stringify(value, null, 2)}\n`);

function hostArg(value: string | undefined): HostId {
  if (!value || !isHostId(value)) throw new UsageError(`Unknown host "${value ?? ''}" (${HOST_IDS.join(', ')})`);
  return value;
}

/** `hosts`: the capability matrix and a read-only look at which hosts are present. */
export function commandHosts(args: ParsedArgs, io: IO): number {
  const [action = 'list', id] = args.positionals;
  const asJson = args.switches.has('json');
  switch (action) {
    case 'list':
      if (asJson) json(io, hostMatrix());
      else io.write(`${matrixMarkdown()}\n\nverified = observed on the installed host; partial = part of it observed; generated = written and tested by this toolkit, host reading per its docs; docs = host documentation only.\nDetails and fallbacks: hosts show <host>\n`);
      return 0;
    case 'show': {
      const host = hostById(hostArg(id));
      if (asJson) {
        json(io, hostMatrix([host]));
        return 0;
      }
      io.write(`${host.name} (${host.id})${host.executable ? `, program ${host.executable}` : ', editor only'}\n`);
      for (const capability of CAPABILITIES) {
        const claim = host.claims[capability];
        io.write(`\n${capability} — ${CAPABILITY_TITLES[capability]}\n  ${claim.support === 'unsupported' ? 'UNSUPPORTED' : claim.support}: ${claim.mechanism}\n`);
        if (claim.fallback) io.write(`  instead: ${claim.fallback}\n`);
        io.write(`  evidence: ${claim.evidence}${claim.source ? ` (${claim.source})` : ''}\n`);
        if (claim.note) io.write(`  note: ${claim.note}\n`);
      }
      return 0;
    }
    case 'check': {
      const hosts = (args.values.get('host') ?? []).map((value) => hostArg(value));
      const results = checkHosts(resolve(io.cwd, single(args, 'project') ?? '.'), hosts.length ? hosts : HOSTS.map((host) => host.id));
      if (asJson) {
        json(io, results);
        return 0;
      }
      for (const item of results) {
        const program = item.executable ? `${item.executable.name}: ${item.executable.path ?? 'not on PATH'}` : 'editor only';
        io.write(`${item.host.padEnd(12)} ${program}; project files: ${item.projectFiles.join(', ') || 'none'}\n`);
      }
      io.write(`\n${results[0]?.note ?? ''}\n`);
      return 0;
    }
    default:
      throw new UsageError(`Usage: ${HOSTS_USAGE}`);
  }
}
