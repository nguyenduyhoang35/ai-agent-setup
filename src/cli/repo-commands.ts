import { resolve } from 'node:path';
import { currentGraph, projectArchitecture, readRepoIndex, refreshRepoIndex, REPO_INDEX, writeRepoIndex, type IndexChanges } from '../app/repo-index';
import { architectureMermaid, relatedFiles } from '../core/project-intelligence';
import { single, UsageError, type ParsedArgs } from './args';

interface IO {
  cwd: string;
  write: (text: string) => void;
}

export const REPO_USAGE = 'repo index | repo status | repo map [--mermaid] | repo related <file...> [--depth n]   (--json, --project dir)';
const SHOWN = 20;

const json = (io: IO, value: unknown) => io.write(`${JSON.stringify(value, null, 2)}\n`);
const listed = (label: string, paths: string[]) => (paths.length ? `${label} (${paths.length}): ${paths.slice(0, SHOWN).join(', ')}${paths.length > SHOWN ? ', …' : ''}\n` : '');
const summary = (changes: IndexChanges) =>
  `${changes.sources} source file(s): ${changes.parsed} read, ${changes.reused} unchanged${changes.rebuilt ? ' (no usable index: everything read)' : ''}${changes.truncated ? '; stopped at the file limit, the graph is partial' : ''}\n`;

function depthOf(args: ParsedArgs): number {
  const raw = single(args, 'depth') ?? '1';
  const depth = Number(raw);
  if (!Number.isInteger(depth) || depth < 1 || depth > 10) throw new UsageError('--depth must be a whole number from 1 to 10');
  return depth;
}

/** `repo`: the import graph of the project. Only `repo index` writes, to an ignored directory. */
export function commandRepo(args: ParsedArgs, io: IO): number {
  const root = resolve(io.cwd, single(args, 'project') ?? '.');
  const asJson = args.switches.has('json');
  const [action, ...rest] = args.positionals;
  switch (action) {
    case 'index': {
      const changes = writeRepoIndex(root);
      if (asJson) return (json(io, changes), 0);
      io.write(`Indexed into ${REPO_INDEX}. ${summary(changes)}${listed('added', changes.added)}${listed('changed', changes.changed)}${listed('removed', changes.removed)}`);
      return 0;
    }
    case 'status': {
      const stored = readRepoIndex(root);
      if (!stored) {
        io.write(`No usable index at ${REPO_INDEX}; build it with repo index.\n`);
        return 2;
      }
      const { changes } = refreshRepoIndex(root, stored);
      const stale = changes.rebuilt || changes.added.length + changes.changed.length + changes.removed.length > 0;
      if (asJson) return (json(io, { stale, ...changes }), stale ? 1 : 0);
      io.write(stale ? `The index is out of date${changes.rebuilt ? ' (configuration or toolkit changed)' : ''}; repo index refreshes it.\n` : 'The index matches the project.\n');
      io.write(`${listed('added', changes.added)}${listed('changed', changes.changed)}${listed('removed', changes.removed)}`);
      return stale ? 1 : 0;
    }
    case 'map': {
      const map = projectArchitecture(root);
      if (asJson) return (json(io, map), 0);
      if (args.switches.has('mermaid')) return (io.write(architectureMermaid(map)), 0);
      io.write(summary(map.changes));
      for (const module of map.modules) {
        const uses = module.dependsOn.map((edge) => `${edge.module} (${edge.imports})`).join(', ');
        io.write(`${module.path} [${module.files} file(s), ${module.languages.join('/')}]\n  uses: ${uses || 'nothing in the project'}\n  used by: ${module.usedBy.join(', ') || 'nothing'}\n`);
      }
      io.write(`\nCycles between modules: ${map.cycles.length ? map.cycles.map((cycle) => cycle.join(' ↔ ')).join('; ') : 'none'}\n`);
      io.write(`Files with imports that point at no project file: ${map.unresolved.length}${map.unresolved.length ? ` (${map.unresolved.slice(0, 5).map((file) => file.path).join(', ')}${map.unresolved.length > 5 ? ', …' : ''})` : ''}\n`);
      return 0;
    }
    case 'related': {
      if (rest.length === 0) throw new UsageError(`Usage: ${REPO_USAGE}`);
      const { graph, changes } = currentGraph(root);
      const unknown = rest.filter((path) => !graph.files.has(path));
      const related = relatedFiles(graph, rest, depthOf(args));
      if (asJson) return (json(io, { files: rest, notIndexed: unknown, related }), 0);
      io.write(summary(changes));
      if (unknown.length) io.write(`Not source files of the project (no imports known): ${unknown.join(', ')}\n`);
      for (const file of related) io.write(`${file.relation === 'dependency' ? 'uses     ' : 'used by  '} ${file.path}${file.distance > 1 ? ` (${file.distance} steps)` : ''}\n`);
      if (related.length === 0) io.write('No related files through imports.\n');
      return 0;
    }
    default:
      throw new UsageError(`Usage: ${REPO_USAGE}`);
  }
}
