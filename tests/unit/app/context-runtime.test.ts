import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendJournal, JOURNAL, MAX_JOURNAL_BYTES, readJournal } from '../../../src/app/context/journal';
import { listOutputs, outputLines, OUTPUTS_DIR, purgeOutputs, readOutput, runAndStore, searchOutputs, storeOutput } from '../../../src/app/context/outputs';
import { writeTree } from '../../helpers/fs-tree';

const project = () => writeTree({ 'package.json': '{"name":"p"}\n' }, 'context-runtime-');
// A token in a known format, built at run time so no secret-looking literal sits in the source.
const TOKEN = ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');

describe('context runtime: stored outputs', () => {
  it('should keep a command output out of the conversation, summarised, searchable and redacted', async () => {
    const root = project();
    // node -e with double quotes runs the same under sh and cmd.exe.
    const script = `node -e "for (let i = 1; i <= 400; i++) console.log('ok ' + i); console.log('FAIL payment refunds twice'); console.log('token=${TOKEN}'); process.exitCode = 3"`;
    const { summary } = await runAndStore(root, script, { intent: 'fail', timeoutMs: 30_000 });

    expect(summary).toMatchObject({ exitCode: 3, lines: 403, interrupted: null });
    expect(summary.redactions).toBeGreaterThan(0);
    expect(Buffer.byteLength(summary.text)).toBeLessThanOrEqual(2048);
    expect(summary.text).toContain('FAIL payment refunds twice');
    expect(summary.text).not.toContain(TOKEN);

    const stored = readOutput(root, summary.id)!;
    expect(stored.text).not.toContain(TOKEN);
    expect(stored.meta.command).not.toContain(TOKEN);
    if (process.platform !== 'win32') expect(statSync(join(root, OUTPUTS_DIR, `${summary.id}.txt`)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(root, '.ai-agent-setup/context/.gitignore'), 'utf8')).toContain('*');

    const { hits } = searchOutputs(root, 'refunds');
    expect(hits[0]).toMatchObject({ doc: summary.id });
    expect(hits[0]!.excerpt).toContain('refunds twice');
    expect(outputLines(root, summary.id, 401, 401).text).toBe('401: FAIL payment refunds twice');
    expect(() => outputLines(root, summary.id, 9999)).toThrow('lines must be within');

    const journal = readJournal(root).events;
    expect(journal.at(-1)).toMatchObject({ kind: 'command', output: summary.id, exitCode: 3 });
    expect(JSON.stringify(journal)).not.toContain(TOKEN);
  });

  it('should report a timeout instead of a result', async () => {
    const root = project();
    const { summary } = await runAndStore(root, `node -e "console.log('start'); setTimeout(function () {}, 5000)"`, { timeoutMs: 300 });
    expect(summary.interrupted).toBe('timeout');
    expect(summary.text).toContain('start');
  });

  it('should refuse a stored output whose text changed, and list a broken one as a problem', () => {
    const root = project();
    const { meta } = storeOutput(root, { label: 'x', text: 'one\ntwo\n' });
    writeFileSync(join(root, OUTPUTS_DIR, `${meta.id}.txt`), 'tampered\n');
    expect(() => readOutput(root, meta.id)).toThrow('changed after it was stored');

    const other = storeOutput(root, { label: 'y', text: 'fine\n' }).meta;
    writeFileSync(join(root, OUTPUTS_DIR, `${other.id}.json`), '{not json');
    const listed = listOutputs(root);
    expect(listed.outputs.map((output) => output.id)).toEqual([meta.id]);
    expect(listed.problems).toEqual([expect.stringContaining(`context purge --id ${other.id}`)]);
    // A search skips what it cannot read, and still answers.
    expect(searchOutputs(root, 'fine').hits).toEqual([]);
    expect(purgeOutputs(root, { id: other.id })).toEqual([other.id]);
    expect(listOutputs(root).problems).toEqual([]);
  });

  it('should remove the oldest outputs to stay under the total size', () => {
    const root = project();
    const ids = [0, 1, 2].map((minute) => storeOutput(root, { label: `o${minute}`, text: 'x'.repeat(400), now: new Date(Date.UTC(2026, 11, 5, 10, minute)), limitBytes: 1300 }).meta.id);
    const last = storeOutput(root, { label: 'o3', text: 'y'.repeat(400), now: new Date(Date.UTC(2026, 11, 5, 10, 3)), limitBytes: 1000 });
    expect(last.evicted).toEqual([ids[0], ids[1]]);
    expect(listOutputs(root).outputs.map((output) => output.label)).toEqual(['o3', 'o2']);
    expect(() => storeOutput(root, { label: 'big', text: 'z'.repeat(2000), limitBytes: 1000 })).toThrow('more than the 1000 bytes');
  });

  it('should purge by age or all, and reject a bad id', () => {
    const root = project();
    storeOutput(root, { label: 'old', text: 'a', now: new Date('2026-01-01T00:00:00Z') });
    storeOutput(root, { label: 'new', text: 'b', now: new Date('2026-12-05T00:00:00Z') });
    expect(purgeOutputs(root, { olderThanDays: 30 }, new Date('2026-12-05T00:00:00Z'))).toHaveLength(1);
    expect(listOutputs(root).outputs.map((output) => output.label)).toEqual(['new']);
    expect(purgeOutputs(root, { all: true })).toHaveLength(1);
    expect(() => purgeOutputs(root, { id: '../../etc/passwd' })).toThrow('is not an output id');
  });

  it('should store outputs run at the same time without losing one', async () => {
    const root = project();
    const runs = await Promise.all(Array.from({ length: 8 }, (_, index) => runAndStore(root, `echo run-${index}`, { timeoutMs: 30_000 })));
    expect(new Set(runs.map((run) => run.summary.id)).size).toBe(8);
    expect(listOutputs(root).outputs).toHaveLength(8);
    expect(readJournal(root).events.filter((event) => event.kind === 'command')).toHaveLength(8);
  });
});

describe('context runtime: session journal', () => {
  it('should skip a line that is not JSON and count it', () => {
    const root = project();
    appendJournal(root, { kind: 'note', text: 'first' });
    writeFileSync(join(root, JOURNAL), `${readFileSync(join(root, JOURNAL), 'utf8')}{broken\n`);
    appendJournal(root, { kind: 'note', text: 'second' });
    expect(readJournal(root)).toMatchObject({ events: [{ text: 'first' }, { text: 'second' }], unreadable: 1 });
  });

  it('should drop the older half when it passes its size limit', () => {
    const root = project();
    const text = 'n'.repeat(1000);
    for (let index = 0; index < Math.ceil(MAX_JOURNAL_BYTES / 1000) + 10; index += 1) appendJournal(root, { kind: 'note', text, index });
    expect(statSync(join(root, JOURNAL)).size).toBeLessThanOrEqual(MAX_JOURNAL_BYTES);
    const { events } = readJournal(root, 1_000_000);
    expect(events.at(-1)).toMatchObject({ index: Math.ceil(MAX_JOURNAL_BYTES / 1000) + 9 });
    expect(events[0]!.index).toBeGreaterThan(0);
  });
});
