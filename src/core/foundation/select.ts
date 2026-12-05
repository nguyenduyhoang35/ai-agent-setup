import { checkCompatibility, type Compatibility } from './compat';
import { licenseDecision } from './license';
import type { FoundationEntry, FoundationKind } from './model';
import type { FoundationProjectFacts } from './project-facts';
import type { FoundationRegistry } from './registry';
import { MIN_TOPIC_MATCHES, TopicIndex } from './topic';

/** Evidence state of an entry, computed by the app layer from `foundation verify` records. */
export type EvidenceState = 'pass' | 'fail' | 'stale' | 'missing' | 'not-verified' | 'not-applicable';

export interface Candidate {
  id: string;
  kind: FoundationKind;
  name: string;
  version: string;
  score: number;
  relevance: number;
  compatibility: Compatibility;
  evidence: EvidenceState;
  license: string;
  /** Why the entry was chosen or ranked where it is. */
  reasons: string[];
  /** Why the entry cannot be chosen; empty for an accepted candidate. */
  rejections: string[];
  /** Points to check before relying on it (unverified version, unreviewed security). */
  cautions: string[];
}

export interface Selection {
  task: string;
  /** Accepted implementations and templates, best first. */
  recommended: Candidate[];
  /** Standards that apply to the task and the project, best first. */
  standards: Candidate[];
  /** Relevant entries that cannot be used, with the reason. */
  rejected: Candidate[];
  facts: FoundationProjectFacts;
}

export interface SelectOptions {
  evidence: (id: string) => EvidenceState;
  kinds?: FoundationKind[];
  limit?: number;
  /** Accept implementations whose tests were not run here (still flagged). Default false. */
  allowUnverified?: boolean;
  /** Topic words a task must contain for code (implementations, templates) to be offered; see topic.ts. */
  minTopicMatches?: number;
}

/** Minimum share of the best text match for an entry to count as relevant to the task. */
export const RELEVANCE_FLOOR = 0.2;
/** Standards that apply to any task on a matching stack. */
const BASELINE_TAG = 'baseline';

const EVIDENCE_SCORE: Record<EvidenceState, number> = { pass: 1, 'not-applicable': 0.8, 'not-verified': 0.4, missing: 0.3, stale: 0.3, fail: 0 };

function judge(entry: FoundationEntry, relevance: number, facts: FoundationProjectFacts, evidence: EvidenceState, options: SelectOptions): Candidate {
  const compatibility = checkCompatibility(entry, facts);
  const reasons = [`matches the task ${Math.round(relevance * 100)}%`, ...compatibility.reasons];
  const rejections = [...compatibility.problems];
  const cautions = [...compatibility.unverified];

  const license = licenseDecision(entry.license);
  if (license.decision === 'deny') rejections.push(license.reason);
  else if (license.decision === 'review') cautions.push(license.reason);
  for (const dependency of entry.dependencies.runtime) {
    const decision = licenseDecision(dependency.license);
    if (decision.decision === 'deny') rejections.push(`runtime dependency ${dependency.name}: ${decision.reason}`);
    else if (decision.decision === 'review') cautions.push(`runtime dependency ${dependency.name}: ${decision.reason}`);
  }

  if (entry.lifecycle === 'deprecated') rejections.push(`deprecated since ${entry.deprecation?.since}: ${entry.deprecation?.reason}${entry.deprecation?.replacedBy ? `; use ${entry.deprecation.replacedBy}` : ''}`);
  if (entry.security.status === 'known-issues') rejections.push(`known security issues: ${entry.security.notes ?? 'see the entry'}`);
  else if (entry.security.status === 'unreviewed') cautions.push('no independent security review recorded');

  if (entry.kind === 'Implementation') {
    if (evidence === 'fail') rejections.push('its tests failed at the last verification');
    else if (evidence === 'pass') reasons.push('its tests passed on the current source');
    else if (!options.allowUnverified) rejections.push(`no passing test evidence for the current source (${evidence}); run foundation verify ${entry.id}`);
    else cautions.push(`tests not verified on the current source (${evidence})`);
  }
  if (entry.provenance.origin !== 'first-party') cautions.push(`${entry.provenance.origin} content from ${entry.provenance.source} (confidence ${entry.provenance.confidence})`);

  const score = rejections.length ? 0 : Number((0.45 * relevance + 0.35 * compatibility.fit + 0.2 * EVIDENCE_SCORE[evidence]).toFixed(4));
  return { id: entry.id, kind: entry.kind, name: entry.name, version: entry.version, score, relevance: Number(relevance.toFixed(4)), compatibility, evidence, license: entry.license, reasons, rejections, cautions };
}

const byScore = (a: Candidate, b: Candidate) => b.score - a.score || b.relevance - a.relevance || a.id.localeCompare(b.id);

/**
 * Foundation Intelligence: ranks the registry for a task and a project. Text relevance finds what the
 * task is about; compatibility, license, security, deprecation and test evidence decide whether an
 * entry may be used; every decision carries its reasons. Nothing here fetches or runs code.
 */
export function selectFoundations(registry: FoundationRegistry, task: string, facts: FoundationProjectFacts, options: SelectOptions): Selection {
  const kinds = options.kinds ?? ['Implementation', 'Template', 'Standard'];
  const hits = registry.search(task, { limit: 200 });
  const top = hits[0]?.score ?? 0;
  const relevance = new Map(hits.map((hit) => [hit.id, top > 0 ? hit.score / top : 0]));

  const isCode = (entry: FoundationEntry) => entry.kind !== 'Standard';
  const topics = new TopicIndex(registry.list().filter(isCode));
  const minTopicMatches = options.minTopicMatches ?? MIN_TOPIC_MATCHES;

  const recommended: Candidate[] = [];
  const standards: Candidate[] = [];
  const rejected: Candidate[] = [];
  for (const entry of registry.list()) {
    if (!kinds.includes(entry.kind)) continue;
    const textMatch = relevance.get(entry.id) ?? 0;
    const baseline = entry.kind === 'Standard' && entry.tags.includes(BASELINE_TAG);
    if (textMatch < RELEVANCE_FLOOR && !baseline) continue;
    // Relevance is relative to the best hit; code is offered only when the task names its topic.
    const named = isCode(entry) ? topics.matches(entry.id, task) : [];
    if (isCode(entry) && named.length < minTopicMatches) continue;
    // A baseline standard applies to every task on its stack; its text match only orders it.
    const candidate = judge(entry, Math.max(textMatch, baseline ? RELEVANCE_FLOOR : 0), facts, options.evidence(entry.id), options);
    if (named.length) candidate.reasons.splice(1, 0, `the task names its topic (${named.join(', ')})`);
    if (candidate.rejections.length) {
      if (textMatch >= RELEVANCE_FLOOR) rejected.push(candidate);
    } else (entry.kind === 'Standard' ? standards : recommended).push(candidate);
  }
  const limit = options.limit ?? 5;
  return { task, recommended: recommended.sort(byScore).slice(0, limit), standards: standards.sort(byScore).slice(0, limit * 2), rejected: rejected.sort((a, b) => b.relevance - a.relevance || a.id.localeCompare(b.id)).slice(0, limit * 2), facts };
}

export interface UpgradeAdvice {
  id: string;
  installed: string;
  available: string | null;
  action: 'upgrade' | 'replace' | 'remove' | 'none';
  reason: string;
}

/** What to do with foundations a project already applied: newer version, deprecated, or gone from the registry. */
export function upgradeAdvice(registry: FoundationRegistry, applied: ReadonlyArray<{ id: string; version: string }>, compare: (a: string, b: string) => number): UpgradeAdvice[] {
  return applied.map(({ id, version }) => {
    const entry = registry.get(id);
    if (!entry) return { id, installed: version, available: null, action: 'remove', reason: 'no longer in the registry: keep it as project code or replace it' };
    if (entry.deprecation) return { id, installed: version, available: entry.version, action: 'replace', reason: `deprecated: ${entry.deprecation.reason}${entry.deprecation.replacedBy ? `; replacement ${entry.deprecation.replacedBy}` : ''}` };
    if (compare(entry.version, version) > 0) return { id, installed: version, available: entry.version, action: 'upgrade', reason: `version ${entry.version} is available` };
    return { id, installed: version, available: entry.version, action: 'none', reason: 'up to date' };
  });
}
