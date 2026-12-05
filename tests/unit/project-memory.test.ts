import { describe, expect, it } from 'vitest';
import {
  confidenceOf,
  contentProblems,
  current,
  decideRecord,
  nextMemoryId,
  parseEvidence,
  proposeRecord,
  relevantEntries,
  reviseRecord,
  rollbackRecord,
  versionPayload,
  type EvidenceCheck,
  type MemoryContent,
} from '../../src/core/memory';

const NOW = new Date('2026-12-04T10:00:00.000Z');
const LATER = new Date('2026-12-04T11:00:00.000Z');

const antiPattern: MemoryContent = {
  kind: 'anti-pattern',
  title: 'No repository call inside a loop',
  statement: 'Collect the ids and load them with one IN query, split in batches of 1,000.',
  scope: ['src/**/repo/**', 'src/**/*Service.ts'],
  evidence: [parseEvidence('run:run-20261204-abc'), parseEvidence('commit:1c80990')],
};

const check = (state: EvidenceCheck['state'], ref = 'run:run-1'): EvidenceCheck => ({ evidence: parseEvidence(ref), state, detail: state });

describe('project memory: entries (P1)', () => {
  it('should parse evidence references, and refuse an unknown kind or an empty reference', () => {
    expect(parseEvidence('commit:1c80990')).toEqual({ type: 'commit', ref: '1c80990' });
    expect(parseEvidence('note:seen twice in review, see MR !15775')).toEqual({ type: 'note', ref: 'seen twice in review, see MR !15775' });
    expect(() => parseEvidence('ticket:12')).toThrow(/run, commit, file, url or note/);
    expect(() => parseEvidence('run:')).toThrow(/empty/);
  });

  it('should require a statement, a scope and, for an anti-pattern, evidence', () => {
    expect(contentProblems(antiPattern)).toEqual([]);
    expect(contentProblems({ ...antiPattern, evidence: [] })).toEqual(['an anti-pattern needs at least one piece of evidence']);
    expect(contentProblems({ ...antiPattern, scope: [] })).toEqual(['scope needs at least one path glob']);
    expect(contentProblems({ ...antiPattern, statement: '  ' })).toEqual(['statement is empty']);
    expect(contentProblems({ ...antiPattern, kind: 'decision', evidence: [] })).toEqual([]);
  });

  it('should number entries per kind', () => {
    expect(nextMemoryId('anti-pattern', [])).toBe('AP-001');
    expect(nextMemoryId('anti-pattern', ['AP-001', 'AP-007', 'DEC-009'])).toBe('AP-008');
    expect(nextMemoryId('decision', ['AP-001'])).toBe('DEC-001');
    expect(nextMemoryId('convention', [])).toBe('CONV-001');
  });

  it('should derive confidence from verified evidence only, never from the author', () => {
    expect(confidenceOf([])).toBe('low');
    expect(confidenceOf([check('unverified'), check('unverified', 'note:x')])).toBe('low');
    expect(confidenceOf([check('verified')])).toBe('medium');
    expect(confidenceOf([check('verified'), check('verified', 'commit:abc')])).toBe('high');
    // The same reference twice is one piece of evidence.
    expect(confidenceOf([check('verified'), check('verified')])).toBe('medium');
  });
});

describe('project memory: versions, approval and rollback (P1)', () => {
  it('should start as a proposal, unapproved and without confidence', () => {
    const record = proposeRecord('AP-001', antiPattern, NOW);
    expect(record.schemaVersion).toBe('memory-record/v1');
    expect(current(record)).toMatchObject({ version: 1, status: 'proposed', confidence: null, decidedBy: null, from: null, at: NOW.toISOString() });
    expect(() => proposeRecord('AP-002', { ...antiPattern, evidence: [] }, NOW)).toThrow(/at least one piece of evidence/);
  });

  it('should approve as a new version, with the confidence of the checked evidence and the named person', () => {
    const record = decideRecord(proposeRecord('AP-001', antiPattern, NOW), { status: 'approved', by: 'Reviewer Name', checks: [check('verified'), check('verified', 'commit:1c80990')], now: LATER });
    expect(record.versions).toHaveLength(2);
    expect(current(record)).toMatchObject({ version: 2, status: 'approved', confidence: 'high', decidedBy: 'Reviewer Name', from: 1, statement: antiPattern.statement });
    expect(record.versions[0]).toMatchObject({ version: 1, status: 'proposed' });
  });

  it('should refuse an approval without a name, with broken evidence, or of an anti-pattern nothing verifies', () => {
    const proposed = proposeRecord('AP-001', antiPattern, NOW);
    expect(() => decideRecord(proposed, { status: 'approved', by: ' ', checks: [check('verified')], now: LATER })).toThrow(/name of the person/);
    expect(() => decideRecord(proposed, { status: 'approved', by: 'R', checks: [check('verified'), check('broken', 'commit:dead')], now: LATER })).toThrow(/commit:dead: broken/);
    expect(() => decideRecord(proposed, { status: 'approved', by: 'R', checks: [check('unverified', 'note:x')], now: LATER })).toThrow(/no verified evidence/);
    const decision = proposeRecord('DEC-001', { ...antiPattern, kind: 'decision', evidence: [parseEvidence('file:docs/adr/0001.md')] }, NOW);
    expect(current(decideRecord(decision, { status: 'approved', by: 'R', checks: [check('unverified', 'file:docs/adr/0001.md')], now: LATER }))).toMatchObject({ status: 'approved', confidence: 'low' });
  });

  it('should only approve or reject a proposal, and only retire an approved entry', () => {
    const approved = decideRecord(proposeRecord('AP-001', antiPattern, NOW), { status: 'approved', by: 'R', checks: [check('verified')], now: LATER });
    expect(() => decideRecord(approved, { status: 'approved', by: 'R', checks: [check('verified')], now: LATER })).toThrow(/AP-001 is approved, not proposed/);
    const retired = decideRecord(approved, { status: 'retired', by: 'R', reason: 'rule moved to the linter', checks: [], now: LATER });
    expect(current(retired)).toMatchObject({ version: 3, status: 'retired', reason: 'rule moved to the linter' });
    expect(() => decideRecord(proposeRecord('AP-002', antiPattern, NOW), { status: 'retired', by: 'R', checks: [], now: LATER })).toThrow(/only an approved entry can be retired/);
  });

  it('should make a revision a new proposal that needs approval again', () => {
    const approved = decideRecord(proposeRecord('AP-001', antiPattern, NOW), { status: 'approved', by: 'R', checks: [check('verified')], now: LATER });
    const revised = reviseRecord(approved, { ...antiPattern, statement: 'Use one IN query per 1,000 ids.' }, LATER);
    expect(current(revised)).toMatchObject({ version: 3, status: 'proposed', confidence: null, decidedBy: null, from: 2, statement: 'Use one IN query per 1,000 ids.' });
  });

  it('should roll back by adding a version that restores an earlier one, never by deleting history', () => {
    const approved = decideRecord(proposeRecord('AP-001', antiPattern, NOW), { status: 'approved', by: 'R', checks: [check('verified')], now: LATER });
    const revised = decideRecord(reviseRecord(approved, { ...antiPattern, statement: 'wrong advice' }, LATER), { status: 'approved', by: 'R', checks: [check('verified')], now: LATER });
    const rolledBack = rollbackRecord(revised, 2, { by: 'Owner', reason: 'v4 advice was wrong', now: LATER });
    expect(rolledBack.versions.map((version) => version.version)).toEqual([1, 2, 3, 4, 5]);
    expect(current(rolledBack)).toMatchObject({ version: 5, status: 'approved', statement: antiPattern.statement, from: 2, decidedBy: 'Owner', reason: 'rollback to v2: v4 advice was wrong' });
    expect(() => rollbackRecord(revised, 4, { by: 'Owner', now: LATER })).toThrow(/v4 is the current version/);
    expect(() => rollbackRecord(revised, 9, { by: 'Owner', now: LATER })).toThrow(/AP-001 has no v9/);
  });

  it('should sign a version over its content and decision, not over its own signature', () => {
    const approved = decideRecord(proposeRecord('AP-001', antiPattern, NOW), { status: 'approved', by: 'R', checks: [check('verified')], now: LATER });
    const version = current(approved);
    expect(versionPayload('AP-001', { ...version, signature: { key: 'k', mac: 'x' } })).toBe(versionPayload('AP-001', version));
    expect(versionPayload('AP-001', { ...version, decidedBy: 'Someone else' })).not.toBe(versionPayload('AP-001', version));
    expect(versionPayload('AP-002', version)).not.toBe(versionPayload('AP-001', version));
  });
});

describe('project memory: what reaches an agent (P1)', () => {
  it('should give only approved entries whose scope matches a file, as advice', () => {
    const approved = decideRecord(proposeRecord('AP-001', antiPattern, NOW), { status: 'approved', by: 'R', checks: [check('verified')], now: LATER });
    const proposed = proposeRecord('AP-002', antiPattern, NOW);
    const retired = decideRecord(decideRecord(proposeRecord('AP-003', antiPattern, NOW), { status: 'approved', by: 'R', checks: [check('verified')], now: LATER }), { status: 'retired', by: 'R', checks: [], now: LATER });
    const records = [approved, proposed, retired];

    expect(relevantEntries(records, ['src/orders/OrderService.ts']).map((entry) => entry.id)).toEqual(['AP-001']);
    expect(relevantEntries(records, ['README.md'])).toEqual([]);
    expect(relevantEntries(records, ['src/orders/OrderService.ts'])[0]).toMatchObject({ id: 'AP-001', version: 2, kind: 'anti-pattern', confidence: 'medium', text: expect.stringContaining('Avoid: No repository call inside a loop') as unknown });
  });
});
