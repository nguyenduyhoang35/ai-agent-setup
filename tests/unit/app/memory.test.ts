import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkEvidence, decideMemory, loadMemory, MEMORY_DIR, memoryForFiles, proposeMemory, reviseMemory, rollbackMemory } from '../../../src/app/memory';
import { approveRun, createRun } from '../../../src/app/runs';
import { parseEvidence, type MemoryContent, type MemoryRecord } from '../../../src/core/memory';
import { SchemaValidator } from '../../../src/registry/schema-validator';
import { writeTree } from '../../helpers/fs-tree';
import { PLAN_ID, projectWithPlan } from '../../helpers/run-project';
import { REPO_ROOT } from '../../helpers/v1-cli';

const NOW = new Date('2026-12-04T10:00:00.000Z');
const git = (root: string, ...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });

function gitProject(root: string): string {
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return git(root, 'rev-parse', 'HEAD').stdout.trim();
}

/** A project with a signed, approved run and one commit: evidence that can really be checked. */
function projectWithEvidence() {
  const root = projectWithPlan();
  const runId = approveRun(root, createRun(root, PLAN_ID).runId, 'user').runId;
  const commit = gitProject(root);
  return { root, runId, commit };
}

const content = (evidence: string[]): MemoryContent => ({
  kind: 'anti-pattern',
  title: 'No repository call inside a loop',
  statement: 'Collect the ids, then one IN query per 1,000.',
  scope: ['src/**'],
  evidence: evidence.map(parseEvidence),
});

const readRecord = (root: string, id: string) => JSON.parse(readFileSync(join(root, MEMORY_DIR, `${id}.json`), 'utf8')) as MemoryRecord;
const writeRecord = (root: string, record: MemoryRecord) => writeFileSync(join(root, MEMORY_DIR, `${record.id}.json`), `${JSON.stringify(record, null, 2)}\n`);

describe('project memory store (P1)', () => {
  it('should store a proposal as a schema-valid record with the next id of its kind', () => {
    const { root, runId } = projectWithEvidence();
    expect(proposeMemory(root, content([`run:${runId}`]), NOW)).toEqual({ id: 'AP-001', path: `${MEMORY_DIR}/AP-001.json` });
    expect(proposeMemory(root, content([`run:${runId}`]), NOW).id).toBe('AP-002');
    const check = new SchemaValidator(join(REPO_ROOT, 'catalog', 'schemas')).validate('urn:ai-agent-setup:contracts:v1:memory-record', readRecord(root, 'AP-001'));
    expect(check).toEqual({ valid: true, errors: [] });
  });

  it('should check evidence against the project: a signed run and a commit are verified, the rest only recorded', () => {
    const { root, runId, commit } = projectWithEvidence();
    writeFileSync(join(root, 'notes.md'), 'x');
    const state = (text: string) => checkEvidence(root, parseEvidence(text)).state;

    expect(state(`run:${runId}`)).toBe('verified');
    expect(state(`commit:${commit.slice(0, 10)}`)).toBe('verified');
    expect(state('file:notes.md')).toBe('unverified');
    expect(state('note:seen in review')).toBe('unverified');
    expect(state('url:https://example.invalid/issue/1')).toBe('unverified');
    expect(state('run:run-20261204T000000Z-000000')).toBe('broken');
    expect(state('commit:0000000000000000000000000000000000000000')).toBe('broken');
    // Never handed to git as an option.
    expect(checkEvidence(root, parseEvidence('commit:--output=/tmp/x'))).toMatchObject({ state: 'broken', detail: expect.stringMatching(/not a commit id/) as unknown });
    expect(state('file:missing.md')).toBe('broken');
  });

  it('should sign an approval with the local key and give it to agents for files in scope', () => {
    const { root, runId, commit } = projectWithEvidence();
    proposeMemory(root, content([`run:${runId}`, `commit:${commit}`]), NOW);
    decideMemory(root, 'AP-001', { status: 'approved', by: 'Reviewer' }, NOW);

    const last = readRecord(root, 'AP-001').versions.at(-1)!;
    expect(last).toMatchObject({ status: 'approved', confidence: 'high', decidedBy: 'Reviewer', signature: { key: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown, mac: expect.stringMatching(/^hmac-sha256:/) as unknown } });
    expect(loadMemory(root).records[0]).toMatchObject({ trust: 'signed' });
    expect(memoryForFiles(root, ['src/orders.ts']).advice.map((item) => item.id)).toEqual(['AP-001']);
    expect(memoryForFiles(root, ['docs/readme.md']).advice).toEqual([]);
  });

  it('should refuse to approve on broken evidence', () => {
    const { root, runId } = projectWithEvidence();
    proposeMemory(root, content([`run:${runId}`, 'commit:0000000000000000000000000000000000000000']), NOW);
    expect(() => decideMemory(root, 'AP-001', { status: 'approved', by: 'Reviewer' }, NOW)).toThrow(/commit:0{40}: broken/);
    expect(readRecord(root, 'AP-001').versions).toHaveLength(1);
  });

  it('should not give an agent an approval someone edited, or wrote without signing it here and without committing it', () => {
    const { root, runId } = projectWithEvidence();
    proposeMemory(root, content([`run:${runId}`]), NOW);
    decideMemory(root, 'AP-001', { status: 'approved', by: 'Reviewer' }, NOW);
    const record = readRecord(root, 'AP-001');
    writeRecord(root, { ...record, versions: record.versions.map((version, index) => (index === 1 ? { ...version, statement: 'Loops are fine.' } : version)) });

    expect(loadMemory(root).records[0]).toMatchObject({ trust: 'violated' });
    expect(memoryForFiles(root, ['src/a.ts'])).toMatchObject({ advice: [], excluded: [{ id: 'AP-001', trust: 'violated' }] });

    // An approved version added by hand, without a signature, and not committed.
    const forged: MemoryRecord = { ...record, id: 'AP-002', versions: [record.versions[0]!, { ...record.versions[1]!, signature: null }] };
    writeRecord(root, forged);
    expect(memoryForFiles(root, ['src/a.ts']).excluded).toContainEqual({ id: 'AP-002', trust: 'unverified', detail: expect.stringMatching(/not signed on this machine and not committed/) as unknown });
  });

  it('should trust an approval signed on another machine once it is committed and unchanged', () => {
    const { root, runId } = projectWithEvidence();
    proposeMemory(root, content([`run:${runId}`]), NOW);
    decideMemory(root, 'AP-001', { status: 'approved', by: 'Reviewer' }, NOW);
    const record = readRecord(root, 'AP-001');
    const elsewhere = { key: 'ffffffffffffffff', mac: `hmac-sha256:${'a'.repeat(64)}` };
    writeRecord(root, { ...record, versions: record.versions.map((version, index) => (index === 1 ? { ...version, signature: elsewhere } : version)) });

    expect(loadMemory(root).records[0]).toMatchObject({ trust: 'unverified' });
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'memory');
    expect(loadMemory(root).records[0]).toMatchObject({ trust: 'committed' });
    expect(memoryForFiles(root, ['src/a.ts']).advice.map((item) => item.id)).toEqual(['AP-001']);
  });

  it('should revise into a new proposal, and roll back to an approved version with a signed new version', () => {
    const { root, runId } = projectWithEvidence();
    proposeMemory(root, content([`run:${runId}`]), NOW);
    decideMemory(root, 'AP-001', { status: 'approved', by: 'Reviewer' }, NOW);
    reviseMemory(root, 'AP-001', { statement: 'Changed advice.' }, 'clearer', NOW);
    expect(memoryForFiles(root, ['src/a.ts']).advice).toEqual([]);

    rollbackMemory(root, 'AP-001', 2, { by: 'Owner', reason: 'revision not wanted' }, NOW);
    const versions = readRecord(root, 'AP-001').versions;
    expect(versions.map((version) => [version.version, version.status])).toEqual([[1, 'proposed'], [2, 'approved'], [3, 'proposed'], [4, 'approved']]);
    expect(versions[3]!.signature).not.toBeNull();
    expect(memoryForFiles(root, ['src/a.ts']).advice).toMatchObject([{ id: 'AP-001', version: 4, text: expect.stringContaining('one IN query') as unknown }]);
  });

  it('should list a record that is not valid as a problem, and use none of it', () => {
    const root = writeTree({ [`${MEMORY_DIR}/AP-001.json`]: '{"schemaVersion":"memory-record/v1"}', [`${MEMORY_DIR}/AP-002.json`]: 'not json', [`${MEMORY_DIR}/README.md`]: 'x' });
    const { records, problems } = loadMemory(root);
    expect(records).toEqual([]);
    expect(problems).toEqual([expect.stringMatching(/^\.ai-agent-setup\/memory\/AP-001\.json: /), `${MEMORY_DIR}/AP-002.json: not valid JSON`]);
  });

  it('should refuse a record whose file name and id differ', () => {
    const { root, runId } = projectWithEvidence();
    proposeMemory(root, content([`run:${runId}`]), NOW);
    writeFileSync(join(root, MEMORY_DIR, 'AP-009.json'), readFileSync(join(root, MEMORY_DIR, 'AP-001.json')));
    expect(loadMemory(root).problems).toEqual([`${MEMORY_DIR}/AP-009.json: holds AP-001`]);
  });
});
