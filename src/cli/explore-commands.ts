import { resolve } from 'node:path';
import { CatalogExplorer, type ExploreItem } from '../app/explore';
import { printable } from '../shared/printable';
import { single, UsageError, type ParsedArgs } from './args';

interface IO {
  cwd: string;
  write: (text: string) => void;
}

export const EXPLORE_USAGE = 'explore [words] [--kind k] [--domain d] [--pack id|bundled] | explore show <id> | explore profile <id>   (--json, --project dir)';

const json = (io: IO, value: unknown) => io.write(`${JSON.stringify(value, null, 2)}\n`);
const line = (item: ExploreItem) => `${item.kind.padEnd(10)} ${item.id.padEnd(40)} ${item.source === 'bundled' ? '' : `[${item.source}] `}${item.description.slice(0, 100)}`;

/** `explore`: search the catalog and the installed packs, preview an entry, or see what a profile installs. Read-only. */
export function commandExplore(args: ParsedArgs, terminal: IO): number {
  // Entries may come from packs: no terminal escapes reach the screen.
  const io: IO = { ...terminal, write: (text) => terminal.write(printable(text)) };
  const explorer = new CatalogExplorer(resolve(io.cwd, single(args, 'project') ?? '.'));
  const asJson = args.switches.has('json');
  const [action, id] = args.positionals;
  if (action === 'show') {
    if (!id) throw new UsageError(`Usage: ${EXPLORE_USAGE}`);
    const shown = explorer.show(id);
    if (asJson) return (json(io, shown), 0);
    const { item } = shown;
    io.write(`${item.name} (${item.id}), ${item.kind}, ${item.status}, ${item.source}\n${item.description}\n`);
    io.write(`adapters: ${Object.entries(item.adapters).map(([adapter, support]) => `${adapter} ${support}`).join(', ')}\n`);
    io.write(`permissions: ${shown.requiredPermissions.join(', ') || 'none'}\ndepends on: ${shown.dependencies.join(', ') || 'nothing'}\n`);
    io.write(`installed by: ${shown.profiles.length ? shown.profiles.map((profile) => `setup --profile ${profile}`).join(', ') : 'no profile'}\n`);
    if (shown.preview !== null) io.write(`\n${shown.preview}\n${shown.previewTruncated ? '…\n' : ''}`);
    return 0;
  }
  if (action === 'profile') {
    if (!id) throw new UsageError(`Usage: ${EXPLORE_USAGE}`);
    const selection = explorer.profile(id);
    if (asJson) return (json(io, selection), 0);
    io.write(`setup --profile ${id} installs ${selection.items.length} entries: ${Object.entries(selection.counts).map(([kind, count]) => `${count} ${kind}`).join(', ')}\n\n`);
    for (const item of selection.items) io.write(`${line(item)}\n`);
    return 0;
  }
  const kind = single(args, 'kind');
  const domain = single(args, 'domain');
  const source = single(args, 'pack');
  const items = explorer.search({ query: args.positionals.join(' '), ...(kind ? { kind } : {}), ...(domain ? { domain } : {}), ...(source ? { source } : {}) });
  if (asJson) return (json(io, items), 0);
  for (const item of items) io.write(`${line(item)}\n`);
  io.write(`\n${items.length} entr${items.length === 1 ? 'y' : 'ies'}. Preview one: explore show <id>; what a profile installs: explore profile profile.standard\n`);
  return 0;
}
