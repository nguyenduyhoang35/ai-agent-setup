import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildHandoff, writeHandoff } from '../../../src/app/handoff';
import { buildContextPack } from '../../../src/app/context/intel';
import { decideMemory, proposeMemory } from '../../../src/app/memory';
import { readJournal } from '../../../src/app/context/journal';
import { commandLine } from '../../../src/cli/context-commands';
import { main, type CliIO } from '../../../src/cli/main';
import { decisionStates, proposeRecord, relevantEntries, versionPayload, type MemoryRecord } from '../../../src/core/memory';
import { writeTree } from '../../helpers/fs-tree';

async function cli(cwd: string, argv: string[], answers: string[] = []) {
  let out = '';
  let err = '';
  const queue = [...answers];
  const io: CliIO = { cwd, write: (text) => void (out += text), error: (text) => void (err += text), ask: answers.length ? () => Promise.resolve(queue.shift() ?? '') : null };
  const code = await main(argv, io);
  return { code, out, err };
}

function gitProject(): string {
  const root = writeTree({ 'package.json': '{"name":"p"}\n', 'src/a.ts': 'export const a = 1;\n', 'src/b.ts': 'import { a } from "./a";\nexport const b = a;\n' }, 'context-cli-');
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return root;
}

describe('context command', () => {
  it('should run a command after a lone --, pass its exit code through, and find it again', async () => {
    const root = gitProject();
    const run = await cli(root, ['context', 'run', '--intent', 'boom', '--', `node -e "console.log('ok'); console.log('boom'); process.exitCode = 4"`]);
    expect(run.code).toBe(4);
    expect(run.out).toContain('exit 4');
    const id = /stored as (o-\S+)/.exec(run.out)![1]!;
    expect((await cli(root, ['context', 'show', id, '--lines', '2-2'])).out).toBe('2: boom\n');
    expect((await cli(root, ['context', 'search', 'boom'])).out).toContain(id);
    expect((await cli(root, ['context', 'list', '--json'])).out).toContain(id);
  });

  it('should refuse a lone -- for any other command, and a run without a command', async () => {
    const root = gitProject();
    expect((await cli(root, ['context', 'search', '--', 'x'])).err).toContain('only used by context run');
    expect((await cli(root, ['memory', 'list', '--', 'x'])).code).toBe(1);
    expect((await cli(root, ['context', 'run', '--'])).err).toContain('needs the command after --');
  });

  it('should index, analyse impact and pack as JSON', async () => {
    const root = gitProject();
    const indexed = JSON.parse((await cli(root, ['context', 'index', '--full', '--json'])).out) as { consistent: boolean };
    expect(indexed.consistent).toBe(true);
    const impact = JSON.parse((await cli(root, ['context', 'impact', 'src/a.ts', '--json'])).out) as { dependents: Array<{ path: string }> };
    expect(impact.dependents.map((file) => file.path)).toEqual(['src/b.ts']);
    const pack = JSON.parse((await cli(root, ['context', 'pack', '--task', 'rename a, everywhere', '--files', 'src/a.ts', '--budget', '2048', '--json'])).out) as { task: string; bytes: number };
    expect(pack).toMatchObject({ task: 'rename a, everywhere' });
    expect(pack.bytes).toBeLessThanOrEqual(2048);
    expect((await cli(root, ['context', 'symbols', 'a'])).out).toContain('src/a.ts');
  });

  it('should report its providers', async () => {
    const root = gitProject();
    const status = JSON.parse((await cli(root, ['context', 'status', '--json'])).out) as { providers: Array<{ id: string }> };
    expect(status.providers.map((provider) => provider.id)).toEqual(['builtin', 'graphify', 'builtin-runtime', 'context-mode']);
  });

  it('should keep each argument as given when the command has several', () => {
    expect(commandLine(['npm test | tail'])).toBe('npm test | tail');
    expect(commandLine(['printf', '%s', "it's", 'a b'], 'linux')).toBe("printf %s 'it'\\''s' 'a b'");
    expect(commandLine(['echo', 'a "b"'], 'win32')).toBe('echo "a ""b"""');
  });
});

describe('session handoff from the journal', () => {
  it('should list commands, notes and blockers since the previous handoff, then start again', async () => {
    const root = gitProject();
    expect(buildHandoff(root).session).toBeUndefined();
    await cli(root, ['context', 'run', '--', 'exit 2']);
    await cli(root, ['context', 'note', 'tried the cache first']);
    await cli(root, ['context', 'note', '--blocker', 'waiting for the API key from ops']);
    const first = writeHandoff(root).handoff;
    expect(first.session).toMatchObject({ since: null, failed: 1, notes: ['tried the cache first'], blockers: ['waiting for the API key from ops'] });
    expect(first.next).toEqual(expect.arrayContaining(['blocked: waiting for the API key from ops', expect.stringMatching(/^last failing command: exit 2 \(exit 2; context show o-/)]));
    expect(readJournal(root).events.at(-1)).toMatchObject({ kind: 'handoff' });

    expect(buildHandoff(root).session).toBeUndefined();
    await cli(root, ['context', 'note', 'next step']);
    expect(buildHandoff(root).session).toMatchObject({ since: expect.any(String) as unknown, notes: ['next step'], commands: [] });
  });
});

describe('decision memory', () => {
  const base = { kind: 'decision' as const, title: 'API style', statement: 'Use REST', scope: ['src/**'], evidence: [] };
  const approve = (record: MemoryRecord): MemoryRecord => ({ ...record, versions: [...record.versions, { ...record.versions[0]!, version: 2, status: 'approved', from: 1 }] });

  it('should sign an entry without the new fields exactly as before', () => {
    const record = proposeRecord('DEC-001', base, new Date('2026-12-05T00:00:00Z'));
    expect(Object.keys(record.versions[0]!)).not.toEqual(expect.arrayContaining(['alternatives']));
    expect(versionPayload('DEC-001', record.versions[0]!)).toBe(
      JSON.stringify(['memory-record/v1', 'DEC-001', { kind: 'decision', title: 'API style', statement: 'Use REST', scope: ['src/**'], evidence: [], version: 1, status: 'proposed', confidence: null, decidedBy: null, reason: null, at: '2026-12-05T00:00:00.000Z', from: null }]),
    );
  });

  it('should mark a replaced decision superseded and give only the active one to agents', () => {
    const old = approve(proposeRecord('DEC-001', base, new Date()));
    const replacement = approve(proposeRecord('DEC-002', { ...base, statement: 'Use tRPC', alternatives: ['REST', 'GraphQL'], tradeoffs: ['TypeScript clients only'], supersedes: ['DEC-001'] }, new Date()));
    const states = decisionStates([old, replacement]);
    expect(states.get('DEC-001')).toEqual({ state: 'superseded', by: 'DEC-002' });
    expect(states.get('DEC-002')).toEqual({ state: 'active', by: null });
    const advice = relevantEntries([old, replacement], ['src/x.ts']);
    expect(advice.map((item) => item.id)).toEqual(['DEC-002']);
    expect(advice[0]!.text).toBe('Decided: API style. Use tRPC Not chosen: REST; GraphQL. Trade-offs: TypeScript clients only. Replaces DEC-001.');
    // Until the replacement is approved, the old decision stays active.
    expect(decisionStates([old, proposeRecord('DEC-002', { ...base, supersedes: ['DEC-001'] }, new Date())]).get('DEC-001')!.state).toBe('active');
  });

  it('should leave superseded and untrusted entries out of a context pack', () => {
    const root = gitProject();
    const decided = (title: string, statement: string, supersedes?: string[]) => {
      const { id } = proposeMemory(root, { kind: 'decision', title, statement, scope: ['src/**'], evidence: [], ...(supersedes ? { supersedes } : {}) });
      decideMemory(root, id, { status: 'approved', by: 'unit test' });
      return id;
    };
    const old = decided('Queue', 'Use BullMQ');
    const current = decided('Queue', 'Use RabbitMQ', [old]);
    const proposedOnly = proposeMemory(root, { kind: 'decision', title: 'Queue retries', statement: 'Retry the queue three times', scope: ['src/**'], evidence: [] }).id;
    // Approved, but neither signed on this machine nor committed: memory does not trust it.
    const unsigned = decided('Queue naming', 'Queues are named app.entity.action');
    const path = join(root, '.ai-agent-setup/memory', `${unsigned}.json`);
    const record = JSON.parse(readFileSync(path, 'utf8')) as MemoryRecord;
    writeFileSync(path, JSON.stringify({ ...record, versions: record.versions.map((version) => ({ ...version, signature: null })) }));
    const ids = buildContextPack(root, { task: 'change the queue naming', files: ['src/a.ts'], budgetBytes: 65536 }).items.map((item) => item.id.split('@')[0]);
    expect(ids).toContain(current);
    expect(ids).not.toContain(old);
    expect(ids).not.toContain(proposedOnly);
    expect(ids).not.toContain(unsigned);
  });

  it('should refuse a replaced id that is not a memory id', () => {
    expect(() => proposeRecord('DEC-002', { ...base, supersedes: ['nope'] }, new Date())).toThrow('is not a memory id');
  });

  it('should take the decision fields on the command line and show them', async () => {
    const root = gitProject();
    const proposed = await cli(root, ['memory', 'propose', '--kind', 'decision', '--title', 'Cache', '--statement', 'Use Redis', '--scope', 'src/**', '--alternative', 'Memcached, simpler', '--alternative', 'in-process LRU', '--tradeoff', 'one more service to run']);
    expect(proposed.code).toBe(0);
    const shown = await cli(root, ['memory', 'show', 'DEC-001']);
    expect(shown.out).toContain('not chosen: Memcached, simpler; in-process LRU');
    expect(shown.out).toContain('trade-offs: one more service to run');
    const listed = JSON.parse((await cli(root, ['memory', 'list', '--json'])).out) as { entries: Array<{ decision: string }> };
    expect(listed.entries[0]!.decision).toBe('proposed');
  });
});
