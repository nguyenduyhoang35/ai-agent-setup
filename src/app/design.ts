import type { GateStatus } from '../core/contracts';
import { buildTokens, recommendDesign, renderDesignSystem, renderPreview, tokensToCss, type DesignRecommendation, type RecommendOptions } from '../core/design';
import { combine } from '../core/spec';
import { TOKENS_FILE } from '../quality';
import { readProjectFile, writeProjectFile } from '../shared/project-fs';
import { runQualityGates, type GateRunOutcome } from './gates';

export const DESIGN_GATES = ['gate.design-system', 'gate.design-render'];
const FILES = { tokens: TOKENS_FILE, css: 'design/tokens.css', system: 'design/system.md', preview: 'design/preview.html' };

/** `design recommend`: reasoning only, nothing written. */
export function recommend(brief: string, options: RecommendOptions = {}): DesignRecommendation {
  if (!brief.trim()) throw new Error('Describe the product: design recommend "<brief>"');
  return recommendDesign(brief, options);
}

/**
 * `design init`: tokens (DTCG), CSS variables, the design system with reasons and sources, and a
 * preview page. Refused when the recommendation abstained or design/tokens.json already exists.
 */
export function initDesign(root: string, brief: string, options: RecommendOptions = {}): { recommendation: DesignRecommendation; files: string[] } {
  const recommendation = recommend(brief, options);
  if (readProjectFile(root, FILES.tokens)) throw new Error(`${FILES.tokens} already exists; edit it, or check it with design check`);
  const tokens = buildTokens(recommendation);
  const title = recommendation.product ? `${recommendation.product.name}: design preview` : 'Design preview';
  writeProjectFile(root, FILES.tokens, `${JSON.stringify(tokens, null, 2)}\n`, 'design', { createParents: true });
  writeProjectFile(root, FILES.css, tokensToCss(tokens), 'design');
  writeProjectFile(root, FILES.system, renderDesignSystem(recommendation), 'design');
  writeProjectFile(root, FILES.preview, renderPreview(title), 'design');
  return { recommendation, files: Object.values(FILES) };
}

/** `design check`: the design gates through the Quality Gate Engine; the status of those two gates only. */
export async function checkDesign(root: string, options: { runId?: string; now?: () => Date; signal?: AbortSignal } = {}): Promise<{ status: GateStatus; gates: GateRunOutcome }> {
  const gates = await runQualityGates({ root, gates: DESIGN_GATES, ...(options.runId ? { runId: options.runId } : {}), ...(options.now ? { now: options.now } : {}), ...(options.signal ? { signal: options.signal } : {}) });
  const records = gates.report.records.filter((record) => DESIGN_GATES.includes(record.gate));
  return { status: combine(records.map((record) => record.status)), gates };
}
