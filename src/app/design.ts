import { spawnSync } from 'node:child_process';
import type { GateStatus } from '../core/contracts';
import {
  buildTokens,
  catalogKnowledge,
  critique,
  DesignKnowledgeIndex,
  extractSystem,
  guidanceDocuments,
  recommendDesign,
  renderCritique,
  renderDesignSystem,
  renderExtracted,
  renderPreview,
  STACK_OUTPUTS,
  stackOutputs,
  tokensFromExisting,
  tokensToCss,
  type Critique,
  type CritiqueArea,
  type CritiqueFinding,
  type DesignRecommendation,
  type KnowledgeDocument,
  type KnowledgeDomain,
  type RecommendOptions,
  type TokenTree,
} from '../core/design';
import { designRules, managedBody } from '../adapters/common/design-rules';
import type { HostId } from '../adapters/common/host-matrix';
import type { UnsupportedHost } from '../adapters/common/host-rules';
import { combine } from '../core/spec';
import { BASELINE_DIR, renderPages, RENDER_WIDTHS, screenshotName, TOKENS_FILE } from '../quality';
import { REPORT_DIR } from '../quality/report-files';
import { readProjectFile, writeProjectFile } from '../shared/project-fs';
import { readGateConfig, runQualityGates, type GateRunOutcome } from './gates';
import { runFile, writeJson, writeText } from './run-files';

export const DESIGN_GATES = ['gate.design-system', 'gate.design-slop', 'gate.design-render'];
const FILES = { tokens: TOKENS_FILE, css: 'design/tokens.css', system: 'design/system.md', preview: 'design/preview.html', extracted: 'design/extracted.md' };

/** `design recommend`: reasoning only, nothing written. */
export function recommend(brief: string, options: RecommendOptions = {}): DesignRecommendation {
  if (!brief.trim()) throw new Error('Describe the product: design recommend "<brief>"');
  return recommendDesign(brief, options);
}

let index: DesignKnowledgeIndex | null = null;

/** Every searchable document: the imported catalog plus the domain and platform guidance written here. */
export function designDocuments(): KnowledgeDocument[] {
  return [...catalogKnowledge(), ...guidanceDocuments()];
}

/** `design search`: BM25 over the knowledge base; each hit carries its source file and row. */
export function searchDesign(query: string, options: { domain?: KnowledgeDomain; tag?: string; limit?: number } = {}) {
  if (!query.trim()) throw new Error('Give a query: design search "<words>"');
  index ??= new DesignKnowledgeIndex(designDocuments());
  return index.search(query, options);
}

/** Tracked and untracked (not ignored) project files with their text. */
function projectFiles(root: string): Array<{ path: string; content: string }> {
  const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (listed.status !== 0) throw new Error('design extract needs a git working tree (git ls-files failed)');
  return listed.stdout
    .split('\0')
    .filter(Boolean)
    .flatMap((path) => {
      const content = readProjectFile(root, path);
      return content && content.length <= 2 * 1024 * 1024 ? [{ path, content: content.toString('utf8') }] : [];
    });
}

/** `design extract`: what the project already uses, written to design/extracted.md. */
export function extractDesign(root: string) {
  const extracted = extractSystem(projectFiles(root));
  writeProjectFile(root, FILES.extracted, renderExtracted(extracted, null), 'design', { createParents: true });
  return { extracted, file: FILES.extracted };
}

/**
 * `design init`: tokens (DTCG), CSS variables, the design system with reasons and sources, a preview
 * page and the stack's theme. With `fromExisting`, values the project already has are kept and only
 * missing roles come from the recommendation. Refused when design/tokens.json already exists.
 */
export function initDesign(root: string, brief: string, options: RecommendOptions & { fromExisting?: boolean } = {}): { recommendation: DesignRecommendation; files: string[]; kept: string[]; missing: string[] } {
  const { fromExisting, ...recommendOptions } = options;
  if (readProjectFile(root, FILES.tokens)) throw new Error(`${FILES.tokens} already exists; edit it, or check it with design check`);
  if (!fromExisting && !brief.trim()) throw new Error('Describe the product: design init "<brief>"');
  const recommendation = recommendDesign(brief, recommendOptions);
  const start = fromExisting ? keepExisting(root, recommendation) : fromRecommendation(recommendation);
  const { tokens } = start;
  const title = recommendation.product ? `${recommendation.product.name}: design preview` : 'Design preview';
  writeProjectFile(root, FILES.tokens, `${JSON.stringify(tokens, null, 2)}\n`, 'design', { createParents: true });
  writeProjectFile(root, FILES.css, tokensToCss(tokens), 'design');
  writeProjectFile(root, FILES.system, renderDesignSystem(recommendation), 'design');
  writeProjectFile(root, FILES.preview, renderPreview(title), 'design');
  const files = [...start.files, FILES.tokens, FILES.css, FILES.system, FILES.preview];
  for (const output of stackOutputs(recommendation.stack?.stack ?? options.stack)) {
    const { file, render } = STACK_OUTPUTS[output];
    writeProjectFile(root, file, render(tokens), 'design');
    files.push(file);
  }
  return { recommendation, files, kept: start.kept, missing: start.missing };
}

interface StartingTokens {
  tokens: TokenTree;
  kept: string[];
  missing: string[];
  /** Files written while working the tokens out. */
  files: string[];
}

function fromRecommendation(recommendation: DesignRecommendation): StartingTokens {
  if (!recommendation.product) throw new Error('No confident recommendation for this brief; add detail or pass --product');
  return { tokens: buildTokens(recommendation), kept: [], missing: [], files: [] };
}

/** The project's own values, with missing roles filled from the recommendation when there is one. */
function keepExisting(root: string, recommendation: DesignRecommendation): StartingTokens {
  const base = recommendation.product ? buildTokens(recommendation) : null;
  const extracted = extractSystem(projectFiles(root));
  const merged = tokensFromExisting(extracted, base);
  if (!merged.kept.length && !base) throw new Error('Nothing found to keep and no recommendation to fill from; describe the product');
  writeProjectFile(root, FILES.extracted, renderExtracted(extracted, recommendation), 'design', { createParents: true });
  return { tokens: merged.tree, kept: merged.kept, missing: merged.missing, files: [FILES.extracted] };
}

type CheckOptions = { runId?: string; now?: () => Date; signal?: AbortSignal };

/** `design check`: the design gates through the Quality Gate Engine; the status of those gates only. */
export async function checkDesign(root: string, options: CheckOptions = {}): Promise<{ status: GateStatus; gates: GateRunOutcome }> {
  const gates = await runQualityGates({ root, gates: DESIGN_GATES, ...(options.runId ? { runId: options.runId } : {}), ...(options.now ? { now: options.now } : {}), ...(options.signal ? { signal: options.signal } : {}) });
  const records = gates.report.records.filter((record) => DESIGN_GATES.includes(record.gate));
  return { status: combine(records.map((record) => record.status)), gates };
}

/** Findings and measured areas the design gates recorded in their review notes. */
export function gateFindings(gates: GateRunOutcome): { findings: CritiqueFinding[]; measured: Set<CritiqueArea> } {
  const findings: CritiqueFinding[] = [];
  const measured = new Set<CritiqueArea>();
  for (const record of gates.report.records) {
    if (!DESIGN_GATES.includes(record.gate) || !record.measured) continue;
    for (const item of record.evidence) {
      const summary = item.summary as { findings?: CritiqueFinding[]; measured?: CritiqueArea[] } | undefined;
      if (!Array.isArray(summary?.measured)) continue;
      for (const area of summary.measured) measured.add(area);
      findings.push(...(summary.findings ?? []));
    }
  }
  return { findings, measured };
}

/**
 * `design critique`: runs the design gates and scores only what they measured. Written to the run as
 * design-critique.json and .md; the verdict comes from the findings, never from the author.
 */
export async function critiqueDesign(root: string, options: CheckOptions = {}): Promise<{ result: Critique; gates: GateRunOutcome; files: string[] }> {
  const { gates } = await checkDesign(root, options);
  const { findings, measured } = gateFindings(gates);
  const review = (recordedRecommendation(root)?.rules ?? []).filter((rule) => rule.check !== 'machine').map((rule) => `${rule.id}: ${rule.require}`);
  const result = critique(findings, measured, review);
  const runId = gates.report.runId;
  const json = runFile(root, runId, 'design-critique.json');
  const markdown = runFile(root, runId, 'design-critique.md');
  writeJson(root, json, { schemaVersion: 'design-critique/v1', runId, ...result });
  writeText(root, markdown, renderCritique(result, { runId, reportPath: gates.reportPath }));
  return { result, gates, files: [json, markdown].map((file) => file.slice(root.length + 1)) };
}

/** The review rules of the recorded system, when the brief can be read back from design/system.md. */
function recordedRecommendation(root: string): DesignRecommendation | null {
  const system = readProjectFile(root, FILES.system)?.toString('utf8');
  const brief = system ? /^Brief: (.+)$/m.exec(system)?.[1] : undefined;
  return brief ? recommendDesign(brief) : null;
}

/**
 * `design baseline`: a person approves the current screenshots as the reference the render gate
 * compares with. Needs a passing render run first; agents in the sandbox cannot write this folder.
 */
export function approveBaseline(root: string): string[] {
  const pages = renderPages(readGateConfig(root).gates?.['gate.design-render']?.artifact);
  const copied: string[] = [];
  const missing: string[] = [];
  for (const page of pages) {
    for (const width of RENDER_WIDTHS) {
      const name = screenshotName(page, width);
      const shot = readProjectFile(root, `${REPORT_DIR}/design/${name}.png`);
      if (!shot) {
        missing.push(`${page} @${width}px`);
        continue;
      }
      const target = `${BASELINE_DIR}/${name}.png`;
      writeProjectFile(root, target, shot, 'design-baseline', { createParents: true });
      copied.push(target);
    }
  }
  if (missing.length) throw new Error(`No screenshot for ${missing.join(', ')}; run design check first${copied.length ? ` (${copied.length} copied)` : ''}`);
  return copied;
}

/**
 * `design export`: the same design instructions for each coding agent, in its own rule format. A file
 * at that path that this toolkit did not write is left alone and reported.
 */
export function exportAgentInstructions(root: string, agents: readonly HostId[]): { written: string[]; unchanged: string[]; skipped: string[]; unsupported: UnsupportedHost[]; bodyHash: string } {
  const written: string[] = [];
  const unchanged: string[] = [];
  const skipped: string[] = [];
  const { files, unsupported, bodyHash } = designRules(agents);
  for (const file of files) {
    const existing = readProjectFile(root, file.path)?.toString('utf8');
    if (existing !== undefined && !managedBody(existing)) {
      skipped.push(file.path);
      continue;
    }
    if (existing === file.content) {
      unchanged.push(file.path);
      continue;
    }
    writeProjectFile(root, file.path, file.content, 'design-export', { createParents: true });
    written.push(file.path);
  }
  return { written, unchanged, skipped, unsupported, bodyHash };
}
