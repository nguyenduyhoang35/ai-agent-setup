import { moduleOf } from './model';

/** One source file in the repository graph. */
export interface GraphFile {
  path: string;
  language: string;
  /** Project files it imports. */
  imports: string[];
  external: string[];
  unresolved: string[];
}

export interface RepoGraph {
  files: ReadonlyMap<string, GraphFile>;
  /** Files that import a file. */
  importedBy: ReadonlyMap<string, string[]>;
}

export function buildRepoGraph(files: readonly GraphFile[]): RepoGraph {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const importedBy = new Map<string, string[]>();
  for (const file of files) {
    for (const target of file.imports) {
      const importers = importedBy.get(target);
      if (importers) importers.push(file.path);
      else importedBy.set(target, [file.path]);
    }
  }
  return { files: byPath, importedBy };
}

export interface RelatedFile {
  path: string;
  /** dependency: the seeds use it; dependent: it uses a seed. */
  relation: 'dependency' | 'dependent';
  /** Import steps from the nearest seed. */
  distance: number;
}

function walk(seeds: readonly string[], depth: number, next: (path: string) => readonly string[]): Map<string, number> {
  const distance = new Map<string, number>();
  let frontier = [...seeds];
  for (let step = 1; step <= depth && frontier.length > 0; step += 1) {
    const reached: string[] = [];
    for (const path of frontier) {
      for (const neighbour of next(path)) {
        if (seeds.includes(neighbour) || distance.has(neighbour)) continue;
        distance.set(neighbour, step);
        reached.push(neighbour);
      }
    }
    frontier = reached;
  }
  return distance;
}

/** Files the seeds import and files that import the seeds, up to `depth` import steps, nearest first. */
export function relatedFiles(graph: RepoGraph, seeds: readonly string[], depth = 1): RelatedFile[] {
  const dependencies = walk(seeds, depth, (path) => graph.files.get(path)?.imports ?? []);
  const dependents = walk(seeds, depth, (path) => graph.importedBy.get(path) ?? []);
  const related: RelatedFile[] = [
    ...[...dependencies].map(([path, distance]) => ({ path, relation: 'dependency' as const, distance })),
    ...[...dependents].map(([path, distance]) => ({ path, relation: 'dependent' as const, distance })),
  ];
  return related.sort((a, b) => a.distance - b.distance || a.relation.localeCompare(b.relation) || a.path.localeCompare(b.path));
}

export interface ArchitectureModule {
  path: string;
  files: number;
  languages: string[];
  /** Modules it imports, with the number of import edges. */
  dependsOn: Array<{ module: string; imports: number }>;
  usedBy: string[];
  external: string[];
}

export interface ArchitectureMap {
  modules: ArchitectureModule[];
  /** Groups of modules that import each other, directly or through others. */
  cycles: string[][];
  /** Files with imports that point at no project file. */
  unresolved: Array<{ path: string; imports: string[] }>;
}

/** Strongly connected components with more than one module (Tarjan, iterative). */
function moduleCycles(edges: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];
  let counter = 0;
  for (const start of [...edges.keys()].sort()) {
    if (index.has(start)) continue;
    const work: Array<{ node: string; children: string[] }> = [];
    const enter = (node: string) => {
      index.set(node, counter);
      low.set(node, counter);
      counter += 1;
      stack.push(node);
      onStack.add(node);
      work.push({ node, children: [...(edges.get(node) ?? [])].sort() });
    };
    enter(start);
    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      const child = frame.children.shift();
      if (child !== undefined) {
        if (!index.has(child)) enter(child);
        else if (onStack.has(child)) low.set(frame.node, Math.min(low.get(frame.node)!, index.get(child)!));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.node, Math.min(low.get(parent.node)!, low.get(frame.node)!));
      if (low.get(frame.node) !== index.get(frame.node)) continue;
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== frame.node);
      if (component.length > 1) cycles.push(component.sort());
    }
  }
  return cycles.sort((a, b) => a[0]!.localeCompare(b[0]!));
}

/** Share of a source root's files a package prefix must hold to count as shared (one stray file does not break it). */
const SHARED_SHARE = 0.9;
const JVM_SOURCE_ROOT = /^((?:.*\/)?src\/(?:main|test)\/(?:java|kotlin))\/(.*)\/[^/]+$/;

/**
 * Module of each file for the map. A directory, as in the project model, except under a JVM source root
 * (`src/main/java`…), where the first directories are the same for every file: there it is the source
 * root, the package prefix 90% of its files share, and the next package (`…/qla/service`).
 */
function mapModules(paths: readonly string[]): (path: string) => string {
  const packagesByRoot = new Map<string, string[][]>();
  for (const path of paths) {
    const match = JVM_SOURCE_ROOT.exec(path);
    if (!match) continue;
    const packages = packagesByRoot.get(match[1]!) ?? [];
    packages.push(match[2]!.split('/'));
    packagesByRoot.set(match[1]!, packages);
  }
  const shared = new Map<string, number>();
  for (const [root, packages] of packagesByRoot) {
    const prefix: string[] = [];
    for (;;) {
      const counts = new Map<string, number>();
      for (const parts of packages) {
        if (parts.length > prefix.length + 1 && prefix.every((part, index) => parts[index] === part)) counts.set(parts[prefix.length]!, (counts.get(parts[prefix.length]!) ?? 0) + 1);
      }
      const [segment, count] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
      if (count < packages.length * SHARED_SHARE) break;
      prefix.push(segment);
    }
    shared.set(root, prefix.length);
  }
  return (path) => {
    const match = JVM_SOURCE_ROOT.exec(path);
    if (!match) return moduleOf(path);
    return [match[1]!, ...match[2]!.split('/').slice(0, shared.get(match[1]!)! + 1)].join('/');
  };
}

/** Modules, the imports between them, and their cycles. */
export function architectureMap(graph: RepoGraph): ArchitectureMap {
  const modules = new Map<string, { files: number; languages: Set<string>; dependsOn: Map<string, number>; usedBy: Set<string>; external: Set<string> }>();
  const moduleId = mapModules([...graph.files.keys()]);
  const moduleFor = (path: string) => {
    const id = moduleId(path);
    const known = modules.get(id) ?? { files: 0, languages: new Set<string>(), dependsOn: new Map<string, number>(), usedBy: new Set<string>(), external: new Set<string>() };
    modules.set(id, known);
    return { id, module: known };
  };
  for (const file of graph.files.values()) {
    const { id, module } = moduleFor(file.path);
    module.files += 1;
    module.languages.add(file.language);
    for (const name of file.external) module.external.add(name);
    for (const target of file.imports) {
      const other = moduleFor(target);
      if (other.id === id) continue;
      module.dependsOn.set(other.id, (module.dependsOn.get(other.id) ?? 0) + 1);
      other.module.usedBy.add(id);
    }
  }
  const edges = new Map([...modules].map(([id, module]) => [id, new Set(module.dependsOn.keys())]));
  return {
    modules: [...modules]
      .map(([path, module]) => ({
        path,
        files: module.files,
        languages: [...module.languages].sort(),
        dependsOn: [...module.dependsOn].map(([id, imports]) => ({ module: id, imports })).sort((a, b) => a.module.localeCompare(b.module)),
        usedBy: [...module.usedBy].sort(),
        external: [...module.external].sort(),
      }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    cycles: moduleCycles(edges),
    unresolved: [...graph.files.values()].filter((file) => file.unresolved.length > 0).map((file) => ({ path: file.path, imports: file.unresolved })).sort((a, b) => a.path.localeCompare(b.path)),
  };
}

/** Mermaid flowchart of the module graph (edges labelled with their import count). */
export function architectureMermaid(map: ArchitectureMap): string {
  const ids = new Map(map.modules.map((module, index) => [module.path, `m${index}`]));
  const lines = ['flowchart LR'];
  for (const module of map.modules) lines.push(`  ${ids.get(module.path)}["${module.path.replace(/"/g, "'")} (${module.files})"]`);
  for (const module of map.modules) for (const edge of module.dependsOn) lines.push(`  ${ids.get(module.path)} -->|${edge.imports}| ${ids.get(edge.module)}`);
  return `${lines.join('\n')}\n`;
}
