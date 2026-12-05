import { spawnSync } from 'node:child_process';
import { mkdirSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { builtinGraph, writeSymbolIndex } from '../../../src/app/context/graph';
import { externalUsers, GRAPHIFY_GRAPH, graphifyProvider, MAX_GRAPHIFY_BYTES, projectPath, readGraphify } from '../../../src/app/context/graphify';
import { buildContextPack, contextImpact } from '../../../src/app/context/intel';
import { contextModeConfigs, contextProviders } from '../../../src/app/context/providers';
import { refreshRepoIndex, writeRepoIndex } from '../../../src/app/repo-index';
import { writeTree } from '../../helpers/fs-tree';

const git = (root: string, ...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).stdout.trim();

function sampleProject(): { root: string; commit: string } {
  const root = writeTree(
    {
      'package.json': '{"name":"sample"}\n',
      'src/money.ts': 'export function toCents(value: number) { return Math.round(value * 100); }\nexport const CURRENCY = "VND";\n',
      'src/cart.ts': 'import { toCents } from "./money";\nexport function total(items: number[]) { return items.reduce((sum, item) => sum + toCents(item), 0); }\n',
      'src/checkout.ts': 'import { total } from "./cart";\nexport function pay(items: number[]) { return total(items); }\n',
      'src/unrelated.ts': 'export const other = 1;\n',
      'tests/cart.test.ts': 'import { total } from "../src/cart";\ntotal([1]);\n',
      'tests/money.test.ts': 'const nothing = 1;\n',
    },
    'context-graph-',
  );
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return { root, commit: git(root, 'rev-parse', 'HEAD') };
}

function writeGraph(root: string, doc: unknown): void {
  mkdirSync(join(root, 'graphify-out'), { recursive: true });
  writeFileSync(join(root, GRAPHIFY_GRAPH), JSON.stringify(doc));
}

const graphDoc = (commit: string, extra: { nodes?: unknown[]; links?: unknown[]; schema?: number } = {}) => ({
  directed: false,
  multigraph: false,
  graph: { schema_version: extra.schema ?? 1, graphify_version: '0.9.126' },
  built_at_commit: commit,
  nodes: [
    { id: 'src_money', label: 'money.ts', _origin: 'ast', source_file: 'src/money.ts', source_location: 'L1' },
    { id: 'src_money_tocents', label: 'toCents()', _origin: 'ast', source_file: 'src/money.ts', source_location: 'L1' },
    { id: 'src_cart_total', label: 'total()', _origin: 'ast', source_file: 'src/cart.ts', source_location: 'L2' },
    { id: 'concept', label: 'Pricing idea', _origin: 'semantic', source_file: 'docs/pricing.md', source_location: null },
    { id: 'ext', label: 'Math', external: true, source_file: '' },
    { id: 'evil', label: 'x\u0007y', _origin: 'ast', source_file: '../../etc/passwd', source_location: 'L1' },
    ...(extra.nodes ?? []),
  ],
  links: [
    { source: 'src_money', target: 'src_money_tocents', relation: 'contains', confidence: 'EXTRACTED', _origin: 'ast', confidence_score: 1 },
    { source: 'src_cart_total', target: 'src_money_tocents', relation: 'calls', confidence: 'INFERRED', _origin: 'ast', confidence_score: 0.85 },
    { source: 'concept', target: 'src_money_tocents', relation: 'conceptually_related_to', confidence: 'INFERRED', _origin: 'semantic' },
    { source: 'src_cart_total', target: 'ext', relation: 'calls', confidence: 'EXTRACTED', _origin: 'ast' },
    ...(extra.links ?? []),
  ],
});

afterEach(() => vi.unstubAllEnvs());

describe('built-in code graph', () => {
  it('should give import edges as extracted and symbols as heuristic, and say what it cannot see', () => {
    const { root } = sampleProject();
    const { snapshot } = builtinGraph(root);
    expect(snapshot.edges).toContainEqual({ from: 'src/cart.ts', to: 'src/money.ts', kind: 'imports', provenance: 'extracted', confidence: 1 });
    expect(snapshot.symbols).toContainEqual(expect.objectContaining({ id: 'src/money.ts#toCents', provenance: 'heuristic', exported: true }));
    expect(snapshot.coverage).toMatchObject({ edgeKinds: ['imports'], truncated: false });
    expect(snapshot.coverage.limits.length).toBeGreaterThan(0);
  });

  it('should read only changed files again, and match a full rebuild', () => {
    const { root } = sampleProject();
    writeRepoIndex(root);
    expect(writeSymbolIndex(root, refreshRepoIndex(root).index)).toMatchObject({ rebuilt: true, reused: 0 });
    writeFileSync(join(root, 'src/unrelated.ts'), 'export const other = 2;\nexport function added() {}\n');
    writeRepoIndex(root);
    const again = writeSymbolIndex(root, refreshRepoIndex(root).index);
    expect(again).toMatchObject({ rebuilt: false, read: 1 });
    const full = writeSymbolIndex(root, refreshRepoIndex(root, null).index);
    expect(full.symbols.map((symbol) => symbol.id).sort()).toEqual(again.symbols.map((symbol) => symbol.id).sort());
    expect(again.symbols.map((symbol) => symbol.id)).toContain('src/unrelated.ts#added');
  });
});

describe('graphify adapter (read-only, external)', () => {
  it('should be unavailable without a graph file and never run anything', () => {
    const { root } = sampleProject();
    expect(graphifyProvider.status(root)).toMatchObject({ available: false, origin: 'external' });
    expect(graphifyProvider.snapshot(root)).toBeNull();
  });

  it('should keep parsed items with their confidence, and leave out model-made, external and outside items', () => {
    const { root, commit } = sampleProject();
    writeGraph(root, graphDoc(commit));
    const read = readGraphify(root)!;
    expect(read.skipped).toMatchObject({ semantic: 2, external: 2, outsideProject: 1 });
    expect(read.snapshot.freshness).toBe('fresh');
    expect(read.snapshot.edges).toContainEqual({ from: 'src/cart.ts#total@2', to: 'src/money.ts#toCents@1', kind: 'calls', provenance: 'inferred', confidence: 0.85 });
    expect(read.snapshot.symbols.every((symbol) => !symbol.file.startsWith('..'))).toBe(true);
    expect(externalUsers(read.snapshot, ['src/money.ts'])).toEqual([{ path: 'src/cart.ts', kind: 'calls', provenance: 'inferred', confidence: 0.85, target: 'src/money.ts#toCents@1' }]);
    expect(readGraphify(root, { semantic: true })!.snapshot.symbols.map((symbol) => symbol.name)).toContain('Pricing idea');
  });

  it('should mark the graph stale when a file it covers changed after its commit', () => {
    const { root, commit } = sampleProject();
    writeGraph(root, graphDoc(commit));
    writeFileSync(join(root, 'src/money.ts'), 'export function toCents() { return 0; }\n');
    expect(readGraphify(root)!.snapshot).toMatchObject({ freshness: 'stale', staleFiles: ['src/money.ts'] });
    writeFileSync(join(root, 'src/money.ts'), 'export function toCents(value: number) { return Math.round(value * 100); }\nexport const CURRENCY = "VND";\n');
    writeFileSync(join(root, 'src/added.ts'), 'export const added = 1;\n');
    writeFileSync(join(root, 'notes.md'), 'not code\n');
    expect(readGraphify(root)!.snapshot).toMatchObject({ freshness: 'stale', staleFiles: ['src/added.ts'] });
    writeGraph(root, { ...graphDoc(commit), built_at_commit: undefined });
    expect(readGraphify(root)!.snapshot.freshness).toBe('unknown');
  });

  it('should refuse a newer schema, a corrupt file and an oversized file with a reason', () => {
    const { root, commit } = sampleProject();
    writeGraph(root, graphDoc(commit, { schema: 2 }));
    expect(graphifyProvider.status(root)).toMatchObject({ available: false, detail: expect.stringContaining('schema version 2') as unknown });
    writeFileSync(join(root, GRAPHIFY_GRAPH), '{"nodes": [');
    expect(graphifyProvider.status(root).detail).toContain('is not JSON');
    expect(graphifyProvider.snapshot(root)).toBeNull();
    truncateSync(join(root, GRAPHIFY_GRAPH), MAX_GRAPHIFY_BYTES + 1);
    expect(graphifyProvider.status(root).detail).toContain('over the');
  });

  it('should take only project-relative paths', () => {
    expect(projectPath('src/a.ts')).toBe('src/a.ts');
    expect(projectPath('./src/../src/a.ts')).toBe('src/a.ts');
    for (const bad of ['/etc/passwd', '../x', 'C:\\x', '', 'a/../../x', 42]) expect(projectPath(bad)).toBeNull();
  });
});

describe('context impact and pack', () => {
  it('should follow a chain of imports to its end, however deep', () => {
    const chain: Record<string, string> = { 'package.json': '{"name":"chain"}\n', 'src/m0.ts': 'export const m0 = 0;\n' };
    for (let index = 1; index <= 30; index += 1) chain[`src/m${index}.ts`] = `import { m${index - 1} } from "./m${index - 1}";\nexport const m${index} = m${index - 1};\n`;
    const root = writeTree(chain, 'context-chain-');
    const impact = contextImpact(root, ['src/m0.ts']);
    expect(impact.dependents).toHaveLength(30);
    expect(impact.dependents.at(-1)).toEqual({ path: 'src/m30.ts', distance: 30, provenance: 'extracted' });
  });

  it('should list a helper in a test folder as a dependent, not as a test to run', () => {
    const root = writeTree({
      'src/money.ts': 'export const toCents = (value: number) => Math.round(value * 100);\n',
      'tests/helpers/prices.ts': 'import { toCents } from "../../src/money";\nexport const price = toCents(1);\n',
      'tests/cart.test.ts': 'import { price } from "./helpers/prices";\nprice;\n',
      'src/__tests__/money.ts': 'import { toCents } from "../money";\ntoCents(1);\n',
    }, 'context-helper-');
    const impact = contextImpact(root, ['src/money.ts']);
    expect(impact.dependents.map((file) => file.path)).toContain('tests/helpers/prices.ts');
    expect(impact.tests.map((test) => test.path).sort()).toEqual(['src/__tests__/money.ts', 'tests/cart.test.ts']);
  });

  it('should find dependents, tests through imports and by name, symbol users and what it cannot see', () => {
    const { root } = sampleProject();
    const impact = contextImpact(root, ['src/money.ts', 'README.md']);
    expect(impact.dependents).toEqual([
      { path: 'src/cart.ts', distance: 1, provenance: 'extracted' },
      { path: 'src/checkout.ts', distance: 2, provenance: 'extracted' },
      { path: 'tests/cart.test.ts', distance: 2, provenance: 'extracted' },
    ]);
    expect(impact.tests).toEqual(expect.arrayContaining([{ path: 'tests/cart.test.ts', via: 'imports', distance: 2, provenance: 'extracted' }, { path: 'tests/money.test.ts', via: 'name', distance: null, provenance: 'heuristic' }]));
    expect(impact.symbols.find((symbol) => symbol.name === 'toCents')!.users).toEqual([{ path: 'src/cart.ts', lines: [1, 2] }]);
    expect(impact.notCovered).toEqual(['README.md']);
    expect(impact.warnings).toEqual(expect.arrayContaining([expect.stringContaining('not in the graph')]));
    expect(impact.external).toBeNull();
    expect(impact.dependents.map((file) => file.path)).not.toContain('src/unrelated.ts');
  });

  it('should add an external graph apart from the built-in facts and warn when it is stale', () => {
    const { root, commit } = sampleProject();
    writeGraph(root, graphDoc(commit));
    writeFileSync(join(root, 'src/money.ts'), 'export function toCents(value: number) { return value; }\n');
    const impact = contextImpact(root, ['src/money.ts']);
    expect(impact.external).toMatchObject({ provider: { id: 'graphify' }, freshness: 'stale', users: [expect.objectContaining({ path: 'src/cart.ts', kind: 'calls' })] });
    expect(impact.warnings).toEqual(expect.arrayContaining([expect.stringContaining('graphify graph is stale')]));
  });

  it('should pack the task, its files and their dependents within the budget', () => {
    const { root } = sampleProject();
    const pack = buildContextPack(root, { task: 'round toCents half up', files: ['src/money.ts'], budgetBytes: 2048 });
    expect(pack.bytes).toBeLessThanOrEqual(2048);
    expect(pack.items.map((item) => item.id)).toEqual(expect.arrayContaining(['task', 'src/money.ts', 'used-by:src/cart.ts', 'used-by:tests/cart.test.ts']));
    expect(pack.items.find((item) => item.id === 'symbol:src/money.ts#toCents')).toMatchObject({ provenance: 'heuristic' });
  });
});

describe('context providers', () => {
  it('should list the built-in providers and report context-mode as a conflict when a host loads it', () => {
    const { root } = sampleProject();
    const home = writeTree({ '.claude/settings.json': '{}' }, 'home-');
    vi.stubEnv('HOME', home);
    expect(contextProviders(root).map((provider) => [provider.id, provider.available])).toEqual([
      ['builtin', true],
      ['graphify', false],
      ['builtin-runtime', true],
      ['context-mode', false],
    ]);
    expect(contextModeConfigs(root)).toEqual([]);
    writeFileSync(join(root, '.mcp.json'), '{"mcpServers":{"context-mode":{"command":"context-mode"}}}');
    writeFileSync(join(home, '.claude/settings.json'), '{"enabledPlugins":{"context-mode@context-mode":true}}');
    expect(contextModeConfigs(root)).toEqual(['.mcp.json', '~/.claude/settings.json']);
    expect(contextProviders(root).at(-1)).toMatchObject({ available: false, detail: expect.stringContaining('CONFLICT') as unknown });
  });
});
