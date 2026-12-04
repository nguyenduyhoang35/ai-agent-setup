import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  current,
  decideRecord,
  evidenceLabel,
  MEMORY_ID,
  nextMemoryId,
  proposeRecord,
  relevantEntries,
  reviseRecord,
  rollbackRecord,
  versionPayload,
  type Evidence,
  type EvidenceCheck,
  type MemoryAdvice,
  type MemoryContent,
  type MemoryRecord,
  type MemoryVersion,
} from '../core/memory';
import { SchemaValidator } from '../registry/schema-validator';
import { listProjectDirectory, readProjectFile, writeProjectFile } from '../shared/project-fs';
import { mac, macMatches, readProjectKey, type ProjectKey } from './integrity';
import { computeRunResult, ensureProjectKey } from './runs';

/** Committed with the project: the team's memory. A sandboxed agent can read it but not write it. */
export const MEMORY_DIR = '.ai-agent-setup/memory';
const SCHEMA = 'urn:ai-agent-setup:contracts:v1:memory-record';
const PACKAGE_ROOT = join(__dirname, '..', '..');

/**
 * signed: the decision is signed with this machine's key; committed: decided elsewhere (or before a
 * key existed), committed and unchanged since; unverified: neither; violated: a signature made with
 * this machine's key does not match. Only signed and committed records reach an agent.
 */
export type Trust = 'signed' | 'committed' | 'unverified' | 'violated';

export interface LoadedRecord {
  record: MemoryRecord;
  path: string;
  trust: Trust;
  detail: string;
}

const recordPath = (id: string) => `${MEMORY_DIR}/${id}.json`;
const fingerprint = (key: ProjectKey) => createHash('sha256').update(key.key).digest('hex').slice(0, 16);
const git = (root: string, args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });

/** Tracked by git and identical to HEAD: it went through a commit, which a person can review. */
function committedUnchanged(root: string, path: string): boolean {
  return git(root, ['ls-files', '--error-unmatch', '--', path]).status === 0 && git(root, ['diff', '--quiet', 'HEAD', '--', path]).status === 0;
}

function trustOf(root: string, record: MemoryRecord, path: string, key: ProjectKey | null): { trust: Trust; detail: string } {
  const local = key ? fingerprint(key) : null;
  const decided = record.versions.filter((version) => version.decidedBy !== null);
  const signedHere = (version: MemoryVersion) => local !== null && version.signature?.key === local;
  const forged = decided.filter((version) => signedHere(version) && !macMatches(key!.key, versionPayload(record.id, version), version.signature!.mac));
  if (forged.length) return { trust: 'violated', detail: `v${forged.map((version) => version.version).join(', v')} changed after it was signed on this machine` };
  const last = current(record);
  if (last.decidedBy !== null && signedHere(last)) return { trust: 'signed', detail: `v${last.version} signed on this machine` };
  if (committedUnchanged(root, path)) return { trust: 'committed', detail: 'committed and unchanged since' };
  return { trust: 'unverified', detail: 'not signed on this machine and not committed: commit it for review, or decide it again here' };
}

/** Every record under MEMORY_DIR; files that are not valid records are listed as problems, never used. */
export function loadMemory(root: string): { records: LoadedRecord[]; problems: string[] } {
  const validator = new SchemaValidator(join(PACKAGE_ROOT, 'catalog', 'schemas'));
  const key = readProjectKey(root);
  const records: LoadedRecord[] = [];
  const problems: string[] = [];
  for (const name of listProjectDirectory(root, MEMORY_DIR).filter((item) => item.endsWith('.json')).sort()) {
    const path = `${MEMORY_DIR}/${name}`;
    let value: unknown;
    try {
      value = JSON.parse(readProjectFile(root, path)?.toString('utf8') ?? '');
    } catch {
      problems.push(`${path}: not valid JSON`);
      continue;
    }
    const check = validator.validate(SCHEMA, value);
    if (!check.valid) {
      problems.push(`${path}: ${check.errors.join('; ')}`);
      continue;
    }
    const record = value as MemoryRecord;
    if (`${record.id}.json` !== name) {
      problems.push(`${path}: holds ${record.id}`);
      continue;
    }
    records.push({ record, path, ...trustOf(root, record, path, key) });
  }
  return { records, problems };
}

function readRecord(root: string, id: string): MemoryRecord {
  if (!MEMORY_ID.test(id)) throw new Error(`"${id}" is not a memory id (AP-001, DEC-001, CONV-001)`);
  const found = loadMemory(root);
  const loaded = found.records.find((item) => item.record.id === id);
  if (!loaded) throw new Error(found.problems.find((problem) => problem.startsWith(recordPath(id))) ?? `No memory entry ${id} in ${MEMORY_DIR}`);
  if (loaded.trust === 'violated') throw new Error(`${id} cannot be changed: ${loaded.detail}`);
  return loaded.record;
}

/** The record with its newest version signed. */
function signed(record: MemoryRecord, key: ProjectKey): MemoryRecord {
  const last = current(record);
  const signature = { key: fingerprint(key), mac: mac(key.key, versionPayload(record.id, last)) };
  return { ...record, versions: [...record.versions.slice(0, -1), { ...last, signature }] };
}

/** Writes the record; a person's decision is signed with this machine's project key (created if needed). */
function save(root: string, record: MemoryRecord, now: Date): string {
  const decided = current(record).decidedBy !== null;
  const path = recordPath(record.id);
  const content = decided ? signed(record, ensureProjectKey(root, now)) : record;
  writeProjectFile(root, path, `${JSON.stringify(content, null, 2)}\n`, 'memory', { createParents: true });
  return path;
}

const SHA = /^[0-9a-f]{4,40}$/i;

/** Checks one piece of evidence against the project. Only signed runs and existing commits count as verified. */
export function checkEvidence(root: string, evidence: Evidence): EvidenceCheck {
  const result = (state: EvidenceCheck['state'], detail: string): EvidenceCheck => ({ evidence, state, detail });
  switch (evidence.type) {
    case 'run': {
      try {
        const { integrity, status } = computeRunResult(root, evidence.ref);
        if (integrity.status === 'VERIFIED') return result('verified', `run ${status}, events signed`);
        if (integrity.status === 'VIOLATED') return result('broken', `run integrity VIOLATED (${integrity.violations} violation(s))`);
        return result('unverified', `run ${status}, events not signed`);
      } catch (error) {
        return result('broken', (error as Error).message);
      }
    }
    case 'commit': {
      if (!SHA.test(evidence.ref)) return result('broken', 'not a commit id (4 to 40 hexadecimal characters)');
      const found = git(root, ['cat-file', '-e', `${evidence.ref}^{commit}`]);
      return found.status === 0 ? result('verified', 'commit exists in this repository') : result('broken', 'no such commit in this repository');
    }
    case 'file':
      return readProjectFile(root, evidence.ref) ? result('unverified', 'file exists; its content is not checked') : result('broken', 'no such file in the project');
    default:
      return result('unverified', 'recorded, not checked');
  }
}

export function proposeMemory(root: string, content: MemoryContent, now = new Date()): { id: string; path: string } {
  const id = nextMemoryId(content.kind, listProjectDirectory(root, MEMORY_DIR).map((name) => name.replace(/\.json$/, '')));
  return { id, path: save(root, proposeRecord(id, content, now), now) };
}

export function reviseMemory(root: string, id: string, changes: Partial<Omit<MemoryContent, 'kind'>>, reason: string | null = null, now = new Date()): MemoryRecord {
  const record = readRecord(root, id);
  const next = reviseRecord(record, { ...current(record), ...changes }, now, reason);
  save(root, next, now);
  return next;
}

/** A person's decision. The caller makes sure a person is at the terminal; the name is theirs. */
export function decideMemory(root: string, id: string, decision: { status: 'approved' | 'rejected' | 'retired'; by: string; reason?: string }, now = new Date()): MemoryRecord {
  const record = readRecord(root, id);
  const checks = decision.status === 'approved' ? current(record).evidence.map((item) => checkEvidence(root, item)) : [];
  const next = decideRecord(record, { ...decision, checks, now });
  save(root, next, now);
  return next;
}

export function rollbackMemory(root: string, id: string, to: number, options: { by: string; reason?: string }, now = new Date()): MemoryRecord {
  const record = readRecord(root, id);
  const target = record.versions.find((version) => version.version === to);
  if (target?.status === 'approved') {
    const broken = target.evidence.map((item) => checkEvidence(root, item)).filter((check) => check.state === 'broken');
    if (broken.length) throw new Error(`cannot restore v${to} as approved: ${broken.map((check) => `${evidenceLabel(check.evidence)}: ${check.detail}`).join('; ')}`);
  }
  const next = rollbackRecord(record, to, { ...options, now });
  save(root, next, now);
  return next;
}

/** What reaches an agent for these files: approved entries of trusted records only. */
export function memoryForFiles(root: string, files: readonly string[]): { advice: MemoryAdvice[]; excluded: Array<{ id: string; trust: Trust; detail: string }> } {
  const { records } = loadMemory(root);
  const usable = (trust: Trust) => trust === 'signed' || trust === 'committed';
  const excluded = records.filter((item) => !usable(item.trust) && current(item.record).status === 'approved').map(({ record, trust, detail }) => ({ id: record.id, trust, detail }));
  return { advice: relevantEntries(records.filter((item) => usable(item.trust)).map((item) => item.record), files), excluded };
}
