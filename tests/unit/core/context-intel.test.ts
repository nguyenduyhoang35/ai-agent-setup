import { describe, expect, it } from 'vitest';
import {
  assembleContext,
  chunkLines,
  contradictions,
  excerpt,
  extractSymbols,
  indexText,
  itemBytes,
  qualityOf,
  searchIndexes,
  symbolLanguage,
  terms,
  usesOf,
  type ContextCandidate,
} from '../../../src/core/context-intel';

const candidate = (overrides: Partial<ContextCandidate> & Pick<ContextCandidate, 'id'>): ContextCandidate => ({
  category: 'graph',
  text: `text of ${overrides.id}`,
  source: 'test',
  provenance: 'extracted',
  reliability: 'extracted',
  freshness: 'fresh',
  relevance: 0.5,
  complete: true,
  ...overrides,
});

describe('text index (BM25 over line chunks)', () => {
  it('should split camelCase and snake_case words and keep the whole word', () => {
    expect(terms('parseHttpHeader read_file_sync x')).toEqual(expect.arrayContaining(['parsehttpheader', 'parse', 'http', 'header', 'read_file_sync', 'read', 'file', 'sync']));
    expect(terms('x')).toEqual([]);
    expect(terms('release v1.6.1 and 2.0')).toEqual(expect.arrayContaining(['release', '1.6.1', '2.0']));
    expect(terms('1.6.1')).toEqual(['1.6.1']);
  });

  it('should cut chunks on whole lines and number them from 1', () => {
    const text = Array.from({ length: 300 }, (_, index) => `line ${index + 1} ${'x'.repeat(40)}`).join('\n');
    const chunks = chunkLines(text, 1024);
    expect(chunks[0]!.line).toBe(1);
    expect(chunks.length).toBeGreaterThan(10);
    expect(chunks.map((chunk) => chunk.text).join('\n')).toBe(text);
    for (const chunk of chunks.slice(1)) expect(text.split('\n')[chunk.line - 1]).toBe(chunk.text.split('\n')[0]);
  });

  it('should rank the chunk with the rare word first and point at its lines', () => {
    const noise = Array.from({ length: 200 }, (_, index) => `ok test ${index} passed`).join('\n');
    const text = `${noise}\nFAIL tests/unit/payment.test.ts > refunds twice\n${noise}`;
    const hits = searchIndexes([{ doc: 'out', index: indexText(text, 512) }], 'refunds fail', 3);
    expect(hits[0]).toMatchObject({ doc: 'out' });
    const shown = excerpt(text, hits[0]!, 2048);
    expect(shown).toContain('refunds twice');
    expect(searchIndexes([{ doc: 'out', index: indexText(text) }], 'nothing-like-this')).toEqual([]);
    const versions = `${noise}\nrelease 1.6.1\n${noise}`;
    const versionHit = searchIndexes([{ doc: 'out', index: indexText(versions, 512) }], '1.6.1', 1)[0]!;
    expect(excerpt(versions, versionHit, 2048)).toContain('release 1.6.1');
  });
});

describe('context quality', () => {
  it('should rate fresh, extracted, relevant items high and stale or contradicted ones low', () => {
    expect(qualityOf(candidate({ id: 'a', relevance: 1 })).confidence).toBe('high');
    expect(qualityOf(candidate({ id: 'a', freshness: 'stale' }))).toMatchObject({ confidence: 'low', reasons: expect.arrayContaining(['built from content that changed since']) as unknown });
    expect(qualityOf(candidate({ id: 'a', contradicts: ['b'] })).confidence).toBe('low');
    expect(qualityOf(candidate({ id: 'a', reliability: 'inferred' })).confidence).toBe('medium');
    expect(qualityOf(candidate({ id: 'a', relevance: 1 })).score).toBeGreaterThan(qualityOf(candidate({ id: 'a', relevance: 1, reliability: 'heuristic' })).score);
  });

  it('should find two different statements about the same subject, and nothing for one', () => {
    expect(contradictions([{ id: 'DEC-001', text: 'use REST', subject: 'API style' }, { id: 'DEC-002', text: 'use GraphQL', subject: 'api style' }, { id: 'DEC-003', text: 'x', subject: null }])).toEqual([['DEC-001', 'DEC-002', 'api style']]);
    expect(contradictions([{ id: 'DEC-001', text: 'use REST', subject: 'API style' }])).toEqual([]);
  });
});

describe('context assembler', () => {
  it('should stay within the budget, keep pinned items, and say how to fetch what it left out', () => {
    const many = Array.from({ length: 50 }, (_, index) => candidate({ id: `g${index}`, text: 'y'.repeat(200), relevance: index / 50, retrieve: `read g${index}` }));
    const pinned = candidate({ id: 'task', category: 'task', text: 'z'.repeat(1500), pinned: true });
    const pack = assembleContext('t', [...many, pinned], { budgetBytes: 2048 });
    expect(pack.bytes).toBeLessThanOrEqual(2048 + itemBytes(pinned));
    expect(pack.items.map((item) => item.id)).toContain('task');
    expect(pack.dropped.length).toBeGreaterThan(0);
    expect(pack.dropped.every((item) => item.reason === 'budget' && item.retrieve?.startsWith('read '))).toBe(true);
    // The most relevant graph items are the ones kept.
    const kept = pack.items.filter((item) => item.category === 'graph').map((item) => Number(item.id.slice(1)));
    expect(Math.min(...kept)).toBeGreaterThan(Math.max(...pack.dropped.map((item) => Number(item.id.slice(1)))) - 1);
  });

  it('should leave stale items out unless asked, and keep the same id once', () => {
    const items = [candidate({ id: 'a', freshness: 'stale' }), candidate({ id: 'b' }), candidate({ id: 'b', text: 'duplicate' })];
    const pack = assembleContext('t', items);
    expect(pack.items.map((item) => item.id)).toEqual(['b']);
    expect(pack.dropped).toEqual([expect.objectContaining({ id: 'a', reason: 'stale' })]);
    expect(assembleContext('t', items, { includeStale: true }).items.map((item) => item.id).sort()).toEqual(['a', 'b']);
  });

  it('should give unused category bytes to the best remaining items', () => {
    const graph = Array.from({ length: 30 }, (_, index) => candidate({ id: `g${index}`, text: 'y'.repeat(100) }));
    const onlyGraph = assembleContext('t', graph, { budgetBytes: 4096 });
    expect(onlyGraph.bytes).toBeGreaterThan(4096 * 0.15);
    expect(onlyGraph.bytes).toBeLessThanOrEqual(4096);
  });

  it('should refuse shares that add up to nothing', () => {
    expect(() => assembleContext('t', [], { shares: { task: 0, source: 0, graph: 0, decision: 0, foundation: 0, memory: 0, session: 0, output: 0, evidence: 0 } })).toThrow('shares');
  });
});

describe('symbols by pattern (heuristic)', () => {
  it('should find top-level declarations in TypeScript and skip comments', () => {
    const source = ['/* export function hidden() {} */', 'export function run() {}', 'export class Store {}', 'interface Local {}', 'export const LIMIT = 3;', '  function nested() {}', '// export function gone() {}'].join('\n');
    const found = extractSymbols('src/a.ts', source);
    expect(found.map((symbol) => [symbol.name, symbol.kind, symbol.exported, symbol.line])).toEqual([
      ['run', 'function', true, 2],
      ['Store', 'class', true, 3],
      ['Local', 'interface', false, 4],
      ['LIMIT', 'variable', true, 5],
    ]);
    expect(found.every((symbol) => symbol.provenance === 'heuristic' && symbol.id === `src/a.ts#${symbol.name}`)).toBe(true);
  });

  it('should read Python, Go and Java declarations', () => {
    expect(extractSymbols('a.py', 'def load():\n    pass\nclass Repo:\n    def inner(self): pass\n_private = 1\n').map((symbol) => [symbol.name, symbol.exported])).toEqual([
      ['load', true],
      ['Repo', true],
    ]);
    expect(extractSymbols('a.go', 'func Load() {}\nfunc (r *Repo) Save() {}\ntype Repo struct{}\nfunc local() {}\n').map((symbol) => [symbol.name, symbol.exported])).toEqual(
      expect.arrayContaining([
        ['Load', true],
        ['Repo', true],
        ['local', false],
      ]),
    );
    expect(extractSymbols('A.java', 'public class Account {\n}\n').map((symbol) => symbol.name)).toEqual(['Account']);
    expect(symbolLanguage('a.kt')).toBeNull();
  });

  it('should find whole-word uses and ignore line comments', () => {
    expect(usesOf('run', 'run();\nrunner();\n// run();\nconst x = run;\n')).toEqual([1, 4]);
  });
});
