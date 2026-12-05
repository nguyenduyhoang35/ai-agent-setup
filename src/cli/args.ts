export const COMMANDS = ['create', 'setup', 'update', 'diff', 'doctor', 'rollback', 'catalog', 'plan', 'explain', 'impact', 'gates', 'run', 'isolation', 'report', 'spec', 'design', 'memory', 'handoff', 'hosts', 'pack', 'explore', 'repo', 'context', 'foundation', 'team'] as const;
export type Command = (typeof COMMANDS)[number] | 'help' | 'version';

const INFO_WORDS: readonly string[] = ['help', 'version'];

export class UsageError extends Error {}

/** Options that take a value. V1 short flags keep their meaning (docs/v2/07 §3). */
const VALUE_FLAGS: Record<string, string> = {
  '-t': 'type',
  '--type': 'type',
  '-f': 'framework',
  '--framework': 'framework',
  '-u': 'ui',
  '--ui': 'ui',
  '-T': 'tier',
  '--tier': 'tier',
  '-d': 'db',
  '--db': 'db',
  '-a': 'adapter',
  '--adapter': 'adapter',
  '--profile': 'profile',
  '--strategy': 'strategy',
  '--enable-tool': 'enable-tool',
  '--mode': 'mode',
  '--domain': 'domain',
  '--agent': 'agent',
  '--role': 'role',
  '--exclude-agent': 'exclude-agent',
  '--skill': 'skill',
  '--workflow': 'workflow',
  '--allow-tools': 'allow-tools',
  '--budget': 'budget',
  '--approve-at': 'approve-at',
  '--project': 'project',
  '--files': 'files',
  '--since': 'since',
  '--gate': 'gate',
  '--skip': 'skip',
  '--run': 'run',
  '--host': 'host',
  '--step': 'step',
  '--message': 'message',
  '--reason': 'reason',
  '--evidence': 'evidence',
  '--by': 'by',
  '--timeout': 'timeout',
  '--event-command': 'event-command',
  '--isolation': 'isolation',
  '--pass-env': 'pass-env',
  '--network': 'network',
  '--id': 'id',
  '--title': 'title',
  '--answer': 'answer',
  '--stack': 'stack',
  '--product': 'product',
  '--locale': 'locale',
  '--tag': 'tag',
  '--limit': 'limit',
  '--kind': 'kind',
  '--statement': 'statement',
  '--scope': 'scope',
  '--to': 'to',
  '--status': 'status',
  '--grant': 'grant',
  '--digest': 'digest',
  '--from': 'from',
  '--pack': 'pack',
  '--depth': 'depth',
  '--task': 'task',
  '--query': 'query',
  '--intent': 'intent',
  '--lines': 'lines',
  '--older-than': 'older-than',
  '--spec': 'spec',
  '--alternative': 'alternative',
  '--tradeoff': 'tradeoff',
  '--supersedes': 'supersedes',
};

/** Options whose value is free text: kept whole, never split on commas. */
const TEXT_FLAGS = new Set(['task', 'query', 'intent', 'alternative', 'tradeoff']);

const SWITCHES: Record<string, string> = {
  '--mermaid': 'mermaid',
  '-y': 'yes',
  '--yes': 'yes',
  '-c': 'codegraph',
  '--codegraph': 'codegraph',
  '-H': 'honesty',
  '--honesty': 'honesty',
  '-h': 'help',
  '--help': 'help',
  '-v': 'version',
  '--version': 'version',
  '--dry-run': 'dry-run',
  '--force': 'force',
  '--json': 'json',
  '--changed': 'changed',
  '--decline': 'decline',
  '--kpi': 'kpi',
  '--all': 'all',
  '--from-existing': 'from-existing',
  '--include-stale': 'include-stale',
  '--full': 'full',
  '--blocker': 'blocker',
  '--allow-unverified': 'allow-unverified',
  '--record': 'record',
};

export interface ParsedArgs {
  command: Command;
  positionals: string[];
  values: Map<string, string[]>;
  switches: Set<string>;
  /** Arguments after a lone `--`, kept as given (a command for `context run`). */
  rest?: string[];
}

/**
 * Parses argv. A first argument that is not a command keeps the V1 meaning
 * (`create-ai-agent-setup my-app -t backend` creates `my-app`), except `help` and `version`: people type
 * them to look around, so they must not create a project (`create help` still does).
 */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const values = new Map<string, string[]>();
  const switches = new Set<string>();
  const positionals: string[] = [];
  const separator = argv.indexOf('--');
  const rest = separator >= 0 ? argv.slice(separator + 1) : undefined;
  const options = separator >= 0 ? argv.slice(0, separator) : argv;

  for (let index = 0; index < options.length; index += 1) {
    const arg = options[index]!;
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    if (SWITCHES[flag]) {
      switches.add(SWITCHES[flag]);
    } else if (VALUE_FLAGS[flag]) {
      const value = inline ?? options[(index += 1)];
      if (value === undefined || value.startsWith('-')) throw new UsageError(`Option ${flag} needs a value`);
      const name = VALUE_FLAGS[flag];
      const parts = TEXT_FLAGS.has(name) ? [value.trim()].filter(Boolean) : value.split(',').map((part) => part.trim()).filter(Boolean);
      values.set(name, [...(values.get(name) ?? []), ...parts]);
    } else if (arg.startsWith('-')) {
      throw new UsageError(`Unknown option ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  const first = positionals[0];
  const explicit = first !== undefined && ((COMMANDS as readonly string[]).includes(first) || INFO_WORDS.includes(first));
  if (first === 'help') switches.add('help');
  if (switches.has('all') && !switches.has('help')) throw new UsageError('Option --all goes with --help');
  if (rest && first !== 'context') throw new UsageError('A lone -- is only used by context run');
  const extra = rest ? { rest } : {};
  if (switches.has('help')) return { command: 'help', positionals: first === 'help' ? positionals.slice(1) : positionals, values, switches, ...extra };
  const command: Command = switches.has('version') ? 'version' : explicit ? (first as Command) : 'create';
  return { command, positionals: explicit ? positionals.slice(1) : positionals, values, switches, ...extra };
}

export function single(args: ParsedArgs, name: string): string | undefined {
  const list = args.values.get(name);
  if (list && list.length > 1) throw new UsageError(`Option --${name} accepts one value`);
  return list?.[0];
}

export function oneOf<T extends string>(name: string, value: string | undefined, allowed: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(value)) throw new UsageError(`Invalid --${name} "${value}". Valid: ${allowed.join(', ') || '(none)'}`);
  return value as T;
}
