import type { Severity } from './slop';

/**
 * Design critique from measurements only. Every finding comes from a gate that read the source or
 * rendered the page; an area no gate measured has no score ("not measured"), never a guessed one.
 * The verdict follows the findings, not the score: any P0–P2 finding is FAIL.
 */
export type CritiqueArea = 'accessibility' | 'consistency' | 'anti-slop' | 'responsive' | 'typography' | 'regression';

export const CRITIQUE_AREAS: readonly CritiqueArea[] = ['accessibility', 'consistency', 'anti-slop', 'responsive', 'typography', 'regression'];

export interface CritiqueFinding {
  area: CritiqueArea;
  rule: string;
  severity: Severity;
  /** File and line, or page and width. */
  where: string;
  detail: string;
  fix: string;
  /** Gate whose evidence holds the measurement. */
  gate: string;
}

export interface AreaScore {
  area: CritiqueArea;
  measured: boolean;
  /** 100 minus the penalties of its findings, floored at 0; null when not measured. */
  score: number | null;
  counts: Record<Severity, number>;
}

export interface Critique {
  verdict: 'PASS' | 'FAIL' | 'NOT_VERIFIED';
  areas: AreaScore[];
  findings: CritiqueFinding[];
  blocking: number;
  advisories: number;
  /** Rules no gate can check: listed for a reviewer who is not the author. */
  review: string[];
}

const PENALTY: Record<Severity, number> = { P0: 40, P1: 20, P2: 8, P3: 2 };
const ORDER: Record<Severity, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

export function critique(findings: CritiqueFinding[], measured: ReadonlySet<CritiqueArea>, review: string[] = []): Critique {
  const areas = CRITIQUE_AREAS.map((area): AreaScore => {
    const own = findings.filter((finding) => finding.area === area);
    const counts: Record<Severity, number> = { P0: 0, P1: 0, P2: 0, P3: 0 };
    for (const finding of own) counts[finding.severity]++;
    const isMeasured = measured.has(area);
    const penalty = own.reduce((sum, finding) => sum + PENALTY[finding.severity], 0);
    return { area, measured: isMeasured, score: isMeasured ? Math.max(0, 100 - penalty) : null, counts };
  });
  const blocking = findings.filter((finding) => finding.severity !== 'P3').length;
  const unmeasured = areas.some((area) => !area.measured && area.area !== 'regression');
  const verdict = blocking ? 'FAIL' : unmeasured ? 'NOT_VERIFIED' : 'PASS';
  const sorted = [...findings].sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.area.localeCompare(b.area) || a.where.localeCompare(b.where));
  return { verdict, areas, findings: sorted, blocking, advisories: findings.length - blocking, review };
}

export function renderCritique(result: Critique, context: { runId: string; reportPath: string }): string {
  const lines = [
    '# Design critique',
    '',
    `Verdict: **${result.verdict}** · ${result.blocking} blocking (P0–P2) · ${result.advisories} advisory (P3) · run ${context.runId}`,
    '',
    'Scores come only from what the design gates measured in this run (evidence in the gate report). A green build or an agent’s own report does not change them.',
    '',
    '| Area | Score | P0 | P1 | P2 | P3 |',
    '|---|---|---|---|---|---|',
    ...result.areas.map((area) => `| ${area.area} | ${area.score ?? 'not measured'} | ${area.counts.P0} | ${area.counts.P1} | ${area.counts.P2} | ${area.counts.P3} |`),
    '',
  ];
  if (result.findings.length) {
    lines.push('## Findings', '', '| Severity | Area | Where | What | Fix | Evidence |', '|---|---|---|---|---|---|');
    for (const finding of result.findings) lines.push(`| ${finding.severity} | ${finding.area} | ${finding.where.replace(/\|/g, '\\|')} | ${finding.detail.replace(/\|/g, '\\|')} | ${finding.fix.replace(/\|/g, '\\|')} | ${finding.gate} |`);
    lines.push('');
  }
  if (result.review.length) lines.push('## For a reviewer who is not the author', '', ...result.review.map((item) => `- [ ] ${item}`), '');
  lines.push(`Gate report: ${context.reportPath}`, '');
  return `${lines.join('\n')}\n`;
}
