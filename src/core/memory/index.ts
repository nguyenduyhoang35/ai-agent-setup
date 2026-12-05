import { matchesAnyGlob } from '../../shared/glob';

/**
 * Project memory (P1): anti-patterns, decisions and conventions a person approved, with the evidence
 * behind them. Pure rules only; storage, evidence checks and signatures are in the app layer.
 *
 * Memory advises: it is given to agents as context and never changes code or decides a gate.
 * History is append-only: every proposal, decision, revision and rollback adds a version.
 */
export type MemoryKind = 'anti-pattern' | 'decision' | 'convention';
export type MemoryStatus = 'proposed' | 'approved' | 'rejected' | 'retired';
export type Confidence = 'low' | 'medium' | 'high';
export type EvidenceType = 'run' | 'commit' | 'file' | 'url' | 'note';

export const MEMORY_KINDS: readonly MemoryKind[] = ['anti-pattern', 'decision', 'convention'];
const EVIDENCE_TYPES: readonly EvidenceType[] = ['run', 'commit', 'file', 'url', 'note'];
const PREFIX: Record<MemoryKind, string> = { 'anti-pattern': 'AP', decision: 'DEC', convention: 'CONV' };
export const MEMORY_ID = /^(AP|DEC|CONV)-\d{3,}$/;

export interface Evidence {
  type: EvidenceType;
  ref: string;
}

/** What the app found when it checked one piece of evidence. */
export interface EvidenceCheck {
  evidence: Evidence;
  /** verified: checked against the project (a signed run, a commit); unverified: recorded only; broken: points at nothing or at tampered data. */
  state: 'verified' | 'unverified' | 'broken';
  detail: string;
}

export interface MemoryContent {
  kind: MemoryKind;
  title: string;
  statement: string;
  /** Path globs the entry applies to. */
  scope: string[];
  evidence: Evidence[];
}

export interface MemoryVersion extends MemoryContent {
  version: number;
  status: MemoryStatus;
  /** Set when a person approves, from the evidence checked at that moment. */
  confidence: Confidence | null;
  decidedBy: string | null;
  reason: string | null;
  at: string;
  /** The version this one was made from (the previous one, or the target of a rollback). */
  from: number | null;
  /** HMAC of versionPayload with the deciding machine's project key, and that key's fingerprint. */
  signature: { key: string; mac: string } | null;
}

export interface MemoryRecord {
  schemaVersion: 'memory-record/v1';
  id: string;
  versions: MemoryVersion[];
}

/** One entry as an agent receives it. */
export interface MemoryAdvice {
  id: string;
  version: number;
  kind: MemoryKind;
  confidence: Confidence | null;
  text: string;
}

/** `run:<id>`, `commit:<sha>`, `file:<path>`, `url:<address>` or `note:<text>`. */
export function parseEvidence(text: string): Evidence {
  const at = text.indexOf(':');
  const type = text.slice(0, at) as EvidenceType;
  if (at < 0 || !EVIDENCE_TYPES.includes(type)) throw new Error(`evidence "${text}" must start with run, commit, file, url or note, then ":"`);
  const ref = text.slice(at + 1).trim();
  if (!ref) throw new Error(`evidence "${text}" is empty after "${type}:"`);
  return { type, ref };
}

export const evidenceLabel = (evidence: Evidence) => `${evidence.type}:${evidence.ref}`;

export function contentProblems(content: MemoryContent): string[] {
  return [
    ...(MEMORY_KINDS.includes(content.kind) ? [] : [`kind must be one of ${MEMORY_KINDS.join(', ')}`]),
    ...(content.title.trim() ? [] : ['title is empty']),
    ...(content.statement.trim() ? [] : ['statement is empty']),
    ...(content.scope.some((glob) => glob.trim()) ? [] : ['scope needs at least one path glob']),
    ...(content.kind === 'anti-pattern' && !content.evidence.length ? ['an anti-pattern needs at least one piece of evidence'] : []),
  ];
}

export function nextMemoryId(kind: MemoryKind, existing: readonly string[]): string {
  const prefix = PREFIX[kind];
  const numbers = existing.filter((id) => id.startsWith(`${prefix}-`)).map((id) => Number(id.slice(prefix.length + 1)));
  return `${prefix}-${String(Math.max(0, ...numbers) + 1).padStart(3, '0')}`;
}

/** low: nothing verified; medium: one verified piece; high: two or more different verified pieces. */
export function confidenceOf(checks: readonly EvidenceCheck[]): Confidence {
  const verified = new Set(checks.filter((check) => check.state === 'verified').map((check) => evidenceLabel(check.evidence))).size;
  if (verified >= 2) return 'high';
  return verified === 1 ? 'medium' : 'low';
}

export const current = (record: MemoryRecord): MemoryVersion => record.versions[record.versions.length - 1]!;

function assertContent(content: MemoryContent): void {
  const problems = contentProblems(content);
  if (problems.length) throw new Error(problems.join('; '));
}

const contentOf = (version: MemoryContent): MemoryContent => ({ kind: version.kind, title: version.title, statement: version.statement, scope: [...version.scope], evidence: version.evidence.map((item) => ({ ...item })) });

function append(record: MemoryRecord, version: Omit<MemoryVersion, 'version' | 'signature'>): MemoryRecord {
  return { ...record, versions: [...record.versions, { ...version, version: current(record).version + 1, signature: null }] };
}

export function proposeRecord(id: string, content: MemoryContent, now: Date): MemoryRecord {
  assertContent(content);
  return {
    schemaVersion: 'memory-record/v1',
    id,
    versions: [{ ...contentOf(content), version: 1, status: 'proposed', confidence: null, decidedBy: null, reason: null, at: now.toISOString(), from: null, signature: null }],
  };
}

/** A changed entry is a new proposal: it needs a person's approval again. */
export function reviseRecord(record: MemoryRecord, content: MemoryContent, now: Date, reason: string | null = null): MemoryRecord {
  assertContent(content);
  const last = current(record);
  if (last.status === 'retired') throw new Error(`${record.id} is retired; propose a new entry instead`);
  return append(record, { ...contentOf(content), status: 'proposed', confidence: null, decidedBy: null, reason, at: now.toISOString(), from: last.version });
}

export interface Decision {
  status: 'approved' | 'rejected' | 'retired';
  /** The person deciding, as they gave it; never filled in by the toolkit. */
  by: string;
  reason?: string;
  checks: readonly EvidenceCheck[];
  now: Date;
}

export function decideRecord(record: MemoryRecord, decision: Decision): MemoryRecord {
  const last = current(record);
  const by = decision.by.trim();
  if (!by) throw new Error('give the name of the person deciding (--by "<name>")');
  if (decision.status === 'retired' ? last.status !== 'approved' : last.status !== 'proposed') {
    throw new Error(decision.status === 'retired' ? `${record.id} is ${last.status}: only an approved entry can be retired` : `${record.id} is ${last.status}, not proposed`);
  }
  if (decision.status === 'approved') {
    const broken = decision.checks.filter((check) => check.state === 'broken');
    if (broken.length) throw new Error(`cannot approve ${record.id}: ${broken.map((check) => `${evidenceLabel(check.evidence)}: broken (${check.detail})`).join('; ')}`);
    if (last.kind === 'anti-pattern' && !decision.checks.some((check) => check.state === 'verified')) {
      throw new Error(`cannot approve ${record.id}: no verified evidence (an anti-pattern needs a signed run or a commit)`);
    }
  }
  return append(record, {
    ...contentOf(last),
    status: decision.status,
    confidence: decision.status === 'approved' ? confidenceOf(decision.checks) : last.confidence,
    decidedBy: by,
    reason: decision.reason?.trim() || null,
    at: decision.now.toISOString(),
    from: last.version,
  });
}

/** Restores an earlier version (content, status and confidence) as a new version. */
export function rollbackRecord(record: MemoryRecord, to: number, options: { by: string; reason?: string; now: Date }): MemoryRecord {
  const target = record.versions.find((version) => version.version === to);
  if (!target) throw new Error(`${record.id} has no v${to}`);
  if (target === current(record)) throw new Error(`v${to} is the current version of ${record.id}`);
  const by = options.by.trim();
  if (!by) throw new Error('give the name of the person deciding (--by "<name>")');
  return append(record, {
    ...contentOf(target),
    status: target.status,
    confidence: target.confidence,
    decidedBy: by,
    reason: `rollback to v${to}${options.reason?.trim() ? `: ${options.reason.trim()}` : ''}`,
    at: options.now.toISOString(),
    from: to,
  });
}

/** What a signature covers: the entry id and every field of the version except the signature. */
export function versionPayload(id: string, version: MemoryVersion): string {
  const { signature: _signature, ...signed } = version;
  return JSON.stringify(['memory-record/v1', id, signed]);
}

const VERB: Record<MemoryKind, string> = { 'anti-pattern': 'Avoid', decision: 'Decided', convention: 'Convention' };

/** Approved entries whose scope matches one of the files, as advice for an agent. */
export function relevantEntries(records: readonly MemoryRecord[], files: readonly string[]): MemoryAdvice[] {
  return records
    .map((record) => ({ id: record.id, last: current(record) }))
    .filter(({ last }) => last.status === 'approved' && files.some((file) => matchesAnyGlob(file, last.scope)))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, last }) => ({ id, version: last.version, kind: last.kind, confidence: last.confidence, text: `${VERB[last.kind]}: ${last.title}. ${last.statement}` }));
}
