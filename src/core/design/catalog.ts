import data from './data/uupm.json';
import { contrastRatio, normalizeHex } from './color';
import type { Source } from './knowledge';

/**
 * The imported design catalog (scripts/import-design-knowledge.cjs): ui-ux-pro-max-skill data as
 * published, one record per CSV row, each with its file and row. It is reference material: the
 * curated knowledge (knowledge.ts) decides what is recommended; the catalog widens matching and search.
 */
export interface CatalogPalette {
  primary: string;
  onPrimary: string;
  secondary: string;
  onSecondary: string;
  accent: string;
  onAccent: string;
  background: string;
  foreground: string;
  card: string;
  cardForeground: string;
  muted: string;
  mutedForeground: string;
  border: string;
  destructive: string;
  onDestructive: string;
  ring: string;
}

export interface CatalogProduct {
  no: number;
  name: string;
  keywords: string[];
  style: string;
  secondaryStyles: string[];
  landing: string;
  dashboard: string;
  colorFocus: string;
  considerations: string;
  palette: CatalogPalette;
  paletteNotes: string;
  typographyMood: string;
  keyEffects: string;
  antiPatterns: string[];
  severity: string;
}

export interface CatalogPairing {
  no: number;
  name: string;
  category: string;
  heading: string;
  body: string;
  mood: string[];
  bestFor: string;
  notes: string;
}

export interface CatalogStyle {
  no: number;
  id: string;
  name: string;
  type: string;
  keywords: string[];
  effects: string;
  bestFor: string;
  avoidFor: string;
  accessibility: string;
  performance: string;
  checklist: string;
  status: string;
}

export interface CatalogGuideline {
  no: number;
  category: string;
  issue: string;
  platform: string;
  description: string;
  do: string;
  dont: string;
  severity: string;
}

export interface CatalogChart {
  no: number;
  dataType: string;
  keywords: string[];
  best: string;
  alternatives: string;
  when: string;
  whenNot: string;
  volume: string;
  color: string;
  accessibility: string;
  fallback: string;
}

export interface CatalogLanding {
  no: number;
  name: string;
  keywords: string[];
  sections: string;
  cta: string;
  color: string;
  conversion: string;
}

export interface CatalogMotion {
  no: number;
  category: string;
  intensity: string;
  keywords: string[];
  trigger: string;
  duration: string;
  easing: string;
  do: string;
  dont: string;
}

export interface CatalogStackRule {
  no: number;
  category: string;
  guideline: string;
  do: string;
  dont: string;
  severity: string;
  docs: string;
}

export interface Catalog {
  source: { name: string; commit: string; path: string; license: string; copyright: string };
  products: CatalogProduct[];
  pairings: CatalogPairing[];
  /** Google Fonts family → subsets joined by `|`. */
  fonts: Record<string, string>;
  styles: CatalogStyle[];
  ux: CatalogGuideline[];
  app: CatalogGuideline[];
  charts: CatalogChart[];
  landing: CatalogLanding[];
  motion: CatalogMotion[];
  stacks: Record<string, CatalogStackRule[]>;
}

export const CATALOG = data as Catalog;

/** Where a catalog record came from: file and row of the upstream data. */
export function catalogSource(file: string, row: number): Source {
  const { name, commit, path, license } = CATALOG.source;
  return { name: `${name} ${commit}`, ref: `${path}/${file} row ${row}`, license };
}

/** Subsets a Google Fonts family ships, or null for a font the catalog does not know. */
export function fontSubsets(family: string): string[] | null {
  const subsets = CATALOG.fonts[family];
  return subsets === undefined ? null : subsets.split('|');
}

/** Text/surface pairs of a catalog palette that must reach 4.5:1 (WCAG 1.4.3). */
export const PALETTE_PAIRS: ReadonlyArray<[keyof CatalogPalette, keyof CatalogPalette]> = [
  ['foreground', 'background'],
  ['mutedForeground', 'background'],
  ['cardForeground', 'card'],
  ['onPrimary', 'primary'],
  ['onSecondary', 'secondary'],
  ['onAccent', 'accent'],
  ['onDestructive', 'destructive'],
];

/** Why a catalog palette cannot be recommended as is (empty = usable). Checked, not assumed. */
export function paletteProblems(palette: CatalogPalette): string[] {
  const problems: string[] = [];
  for (const [name, value] of Object.entries(palette) as Array<[string, string]>) if (!normalizeHex(value)) problems.push(`${name} is not a hex colour (${value})`);
  if (problems.length) return problems;
  for (const [foreground, background] of PALETTE_PAIRS) {
    const ratio = contrastRatio(palette[foreground], palette[background]);
    if (ratio < 4.5) problems.push(`${foreground} on ${background} is ${ratio}:1`);
  }
  return problems;
}

export type KnowledgeDomain = 'product' | 'style' | 'typography' | 'ux' | 'app' | 'chart' | 'landing' | 'motion' | 'stack' | 'platform' | 'domain' | 'antipattern';

export interface KnowledgeDocument {
  id: string;
  domain: KnowledgeDomain;
  title: string;
  text: string;
  /** Stack name for `stack` documents; severity where the source gives one. */
  tags: string[];
  source: Source;
}

export interface KnowledgeHit {
  document: KnowledgeDocument;
  score: number;
}

const tokenize = (text: string): string[] => text.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1);

function catalogDocuments(): KnowledgeDocument[] {
  const docs: KnowledgeDocument[] = [];
  const push = (domain: KnowledgeDomain, id: string, title: string, parts: string[], file: string, row: number, tags: string[] = []) =>
    docs.push({ id, domain, title, text: parts.filter(Boolean).join(' · '), tags, source: catalogSource(file, row) });
  for (const p of CATALOG.products) push('product', `product.${p.no}`, p.name, [p.keywords.join(', '), `style ${p.style}`, `colour ${p.colorFocus}`, p.considerations, `avoid ${p.antiPatterns.join(', ')}`], 'products.csv, colors.csv, ui-reasoning.csv', p.no);
  for (const s of CATALOG.styles) push('style', `style.${s.id || s.no}`, s.name, [s.keywords.join(', '), `best for ${s.bestFor}`, `avoid for ${s.avoidFor}`, s.effects, `accessibility ${s.accessibility}`], 'styles.csv', s.no, [s.status]);
  for (const t of CATALOG.pairings) push('typography', `pairing.${t.no}`, `${t.name}: ${t.heading} / ${t.body}`, [t.mood.join(', '), t.bestFor, t.notes], 'typography.csv', t.no);
  for (const g of CATALOG.ux) push('ux', `ux.${g.no}`, `${g.category}: ${g.issue}`, [g.description, `do: ${g.do}`, `don't: ${g.dont}`, g.platform], 'ux-guidelines.csv', g.no, [g.severity]);
  for (const g of CATALOG.app) push('app', `app.${g.no}`, `${g.category}: ${g.issue}`, [g.description, `do: ${g.do}`, `don't: ${g.dont}`, g.platform], 'app-interface.csv', g.no, [g.severity]);
  for (const c of CATALOG.charts) push('chart', `chart.${c.no}`, `${c.dataType}: ${c.best}`, [c.keywords.join(', '), `when ${c.when}`, `not when ${c.whenNot}`, c.accessibility, `fallback ${c.fallback}`], 'charts.csv', c.no);
  for (const l of CATALOG.landing) push('landing', `landing.${l.no}`, l.name, [l.keywords.join(', '), l.sections, `CTA ${l.cta}`, l.conversion], 'landing.csv', l.no);
  for (const m of CATALOG.motion) push('motion', `motion.${m.no}`, `${m.category} (${m.intensity})`, [m.keywords.join(', '), `${m.duration} ${m.easing}`, `do: ${m.do}`, `don't: ${m.dont}`], 'motion.csv', m.no);
  for (const [stack, rules] of Object.entries(CATALOG.stacks)) for (const r of rules) push('stack', `stack.${stack}.${r.no}`, `${stack}: ${r.guideline}`, [r.category, `do: ${r.do}`, `don't: ${r.dont}`], `stacks/${stack}.csv`, r.no, [stack, r.severity]);
  return docs;
}

/**
 * BM25 over every knowledge document: catalog rows plus the documents other modules register
 * (platform and domain guidance, anti-patterns). Deterministic: ties sort by id.
 */
export class DesignKnowledgeIndex {
  private readonly terms: Array<Map<string, number>>;
  private readonly lengths: number[];
  private readonly frequency = new Map<string, number>();
  private readonly average: number;

  constructor(readonly documents: readonly KnowledgeDocument[]) {
    this.terms = documents.map((doc) => {
      const counts = new Map<string, number>();
      for (const word of tokenize(`${doc.title} ${doc.title} ${doc.text} ${doc.tags.join(' ')}`)) counts.set(word, (counts.get(word) ?? 0) + 1);
      for (const word of counts.keys()) this.frequency.set(word, (this.frequency.get(word) ?? 0) + 1);
      return counts;
    });
    this.lengths = this.terms.map((counts) => [...counts.values()].reduce((sum, count) => sum + count, 0));
    this.average = this.lengths.reduce((sum, length) => sum + length, 0) / Math.max(1, this.lengths.length);
  }

  search(query: string, options: { domain?: KnowledgeDomain; tag?: string; limit?: number } = {}): KnowledgeHit[] {
    const words = [...new Set(tokenize(query))];
    const total = this.documents.length;
    const hits: KnowledgeHit[] = [];
    this.documents.forEach((document, index) => {
      if (options.domain && document.domain !== options.domain) return;
      if (options.tag && !document.tags.some((tag) => tag.toLowerCase() === options.tag!.toLowerCase())) return;
      const counts = this.terms[index]!;
      let score = 0;
      for (const word of words) {
        const count = counts.get(word);
        if (!count) continue;
        const df = this.frequency.get(word) ?? 0;
        const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
        score += (idf * count * 2.2) / (count + 1.2 * (0.25 + (0.75 * this.lengths[index]!) / this.average));
      }
      if (score > 0) hits.push({ document, score: Math.round(score * 1000) / 1000 });
    });
    return hits.sort((a, b) => b.score - a.score || a.document.id.localeCompare(b.document.id)).slice(0, options.limit ?? 10);
  }
}

let catalogDocs: KnowledgeDocument[] | null = null;
/** Catalog rows as searchable documents (built once). */
export function catalogKnowledge(): readonly KnowledgeDocument[] {
  catalogDocs ??= catalogDocuments();
  return catalogDocs;
}
