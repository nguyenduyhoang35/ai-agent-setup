import type { ContextCandidate, Freshness, Reliability } from './model';

/**
 * Context quality: one score per candidate from relevance, freshness and source reliability, and a
 * confidence label a reader can act on. The weights are a documented choice, not a measurement:
 * relevance decides what is about the task; freshness and reliability decide how far to trust it.
 */
const RELIABILITY: Record<Reliability, number> = { verified: 1, extracted: 0.9, recorded: 0.75, heuristic: 0.6, inferred: 0.5, unverified: 0.3 };
const FRESHNESS: Record<Freshness, number> = { fresh: 1, unknown: 0.6, stale: 0.1 };
const WEIGHTS = { relevance: 0.5, freshness: 0.25, reliability: 0.25 } as const;

export type ContextConfidence = 'high' | 'medium' | 'low';

export interface Quality {
  score: number;
  confidence: ContextConfidence;
  /** Why the confidence is not high, in words. */
  reasons: string[];
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

export function qualityOf(candidate: Pick<ContextCandidate, 'relevance' | 'freshness' | 'reliability' | 'complete' | 'contradicts'>): Quality {
  const score = WEIGHTS.relevance * clamp(candidate.relevance) + WEIGHTS.freshness * FRESHNESS[candidate.freshness] + WEIGHTS.reliability * RELIABILITY[candidate.reliability];
  const reasons: string[] = [];
  if (candidate.freshness === 'stale') reasons.push('built from content that changed since');
  if (candidate.freshness === 'unknown') reasons.push('freshness cannot be checked');
  if (RELIABILITY[candidate.reliability] < RELIABILITY.recorded) reasons.push(`${candidate.reliability} source`);
  if (!candidate.complete) reasons.push('a part of a larger item');
  if (candidate.contradicts?.length) reasons.push(`contradicts ${candidate.contradicts.join(', ')}`);
  const confidence: ContextConfidence =
    candidate.freshness === 'stale' || candidate.contradicts?.length ? 'low' : candidate.freshness === 'fresh' && RELIABILITY[candidate.reliability] >= RELIABILITY.recorded ? 'high' : 'medium';
  return { score: Math.round(score * 1000) / 1000, confidence, reasons };
}

/**
 * Pairs of candidates that cannot both hold: the same `subject` stated by two different, current
 * sources with different text. Structural only: two texts that disagree in meaning but name
 * different subjects are not found.
 */
export function contradictions<T extends { id: string; text: string }>(items: ReadonlyArray<T & { subject: string | null }>): Array<[string, string, string]> {
  const bySubject = new Map<string, Array<T & { subject: string | null }>>();
  for (const item of items) {
    if (!item.subject) continue;
    const key = item.subject.trim().toLowerCase();
    bySubject.set(key, [...(bySubject.get(key) ?? []), item]);
  }
  const pairs: Array<[string, string, string]> = [];
  for (const [subject, group] of bySubject) {
    for (let a = 0; a < group.length; a += 1) {
      for (let b = a + 1; b < group.length; b += 1) {
        if (group[a]!.text.trim() !== group[b]!.text.trim()) pairs.push([group[a]!.id, group[b]!.id, subject]);
      }
    }
  }
  return pairs;
}
