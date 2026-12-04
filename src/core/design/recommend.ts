import { CATALOG, catalogSource, fontSubsets, paletteProblems, type CatalogGuideline, type CatalogPalette, type CatalogProduct, type CatalogStackRule } from './catalog';
import { detectDomain, detectPlatform, type Density, type DomainProfile, type MotionLevel, type PlatformGuide } from './domains';
import { PAIRINGS, PRODUCTS, RULES, STACKS, type DesignRule, type FontPairing, type Palette, type ProductProfile, type Source, type StackGuide } from './knowledge';

export type Confidence = 'high' | 'medium' | 'low';

export interface ProductMatch {
  id: string;
  name: string;
  score: number;
  matched: string[];
}

export interface DesignDirection {
  style: string;
  density: Density;
  motion: MotionLevel;
  /** Why this direction, in one or two sentences each. */
  notes: string[];
}

export interface DesignRecommendation {
  brief: string;
  /** null = abstained: the brief matched no product type well enough to recommend a palette. */
  product: ProductProfile | null;
  confidence: Confidence | null;
  matches: ProductMatch[];
  locale: string;
  pairing: FontPairing | null;
  stack: StackGuide | null;
  rules: DesignRule[];
  /** Why each choice was made, and what was left out and why. */
  reasons: string[];
  sources: Source[];
  domain: DomainProfile | null;
  platform: PlatformGuide;
  direction: DesignDirection | null;
  /** The imported catalog row behind the product type, when there is one. */
  catalog: CatalogProduct | null;
  /** Extra palette roles (secondary, card, muted, ring) from the catalog row, only when every pair passes 4.5:1. */
  extendedPalette: Partial<CatalogPalette> | null;
  /** Patterns to avoid: the domain's, the catalog row's anti-patterns. */
  avoid: string[];
  /** High and critical UX guidelines for the platform, most relevant first. */
  guidelines: Array<CatalogGuideline & { source: Source }>;
  /** High and critical rules of the stack, from the catalog. */
  stackRules: Array<CatalogStackRule & { source: Source }>;
}

const VIETNAMESE = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
const CATALOG_PREFIX = 'catalog.';
const GUIDELINES = 12;
const STACK_RULES = 8;

const words = (text: string): Set<string> => new Set(text.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));

/** Product types whose keywords occur in the brief, best first. */
export function matchProducts(brief: string): ProductMatch[] {
  const tokens = words(brief);
  return PRODUCTS.map((product) => {
    const matched = product.keywords.filter((keyword) => tokens.has(keyword));
    return { id: product.id, name: product.name, score: matched.length, matched };
  })
    .filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/** Catalog product types matched by at least two keywords (a phrase counts when all its words occur). */
export function matchCatalog(brief: string): ProductMatch[] {
  const tokens = words(brief);
  return CATALOG.products
    .map((product) => {
      const matched = product.keywords.filter((keyword) => {
        const parts = [...words(keyword)];
        return parts.length > 0 && parts.every((part) => tokens.has(part));
      });
      return { id: `${CATALOG_PREFIX}${product.no}`, name: product.name, score: matched.length, matched };
    })
    .filter((match) => match.score >= 2)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id, 'en', { numeric: true }));
}

function confidenceOf(matches: ProductMatch[], ceiling: Confidence = 'high'): Confidence | null {
  const [first, second] = matches;
  if (!first) return null;
  if (second && second.score === first.score) return 'low';
  return first.score >= 2 && ceiling === 'high' ? 'high' : 'medium';
}

/** Fonts that lack a subset the content needs are not offered. */
export function supportsLocale(pairing: FontPairing, locale: string): boolean {
  if (locale !== 'vi') return true;
  return [pairing.heading, pairing.body].every((family) => pairing.subsets[family]?.includes('vietnamese'));
}

const catalogRow = (source: Source): CatalogProduct | null => {
  const row = /row (\d+)$/.exec(source.ref)?.[1];
  return row && source.name.startsWith('ui-ux-pro-max-skill') ? (CATALOG.products.find((product) => product.no === Number(row)) ?? null) : null;
};

const toPalette = (p: CatalogPalette): Palette => ({ primary: p.primary, onPrimary: p.onPrimary, accent: p.accent, onAccent: p.onAccent, background: p.background, foreground: p.foreground, mutedForeground: p.mutedForeground, border: p.border, destructive: p.destructive, onDestructive: p.onDestructive });

/** A catalog row as a product profile; null when its palette fails contrast. */
export function catalogProduct(no: number): ProductProfile | null {
  const row = CATALOG.products.find((product) => product.no === no);
  if (!row || paletteProblems(row.palette).length) return null;
  return { id: `${CATALOG_PREFIX}${row.no}`, name: row.name, keywords: row.keywords, style: row.style, palette: toPalette(row.palette), pairings: [], rationale: `${row.colorFocus}. ${row.considerations}`, source: catalogSource('products.csv, colors.csv, ui-reasoning.csv', row.no) };
}

function catalogPairing(product: ProductProfile, catalog: CatalogProduct | null, locale: string, reasons: string[]): FontPairing | null {
  const wanted = words(`${catalog?.typographyMood ?? ''} ${product.style} ${product.keywords.join(' ')} ${product.name}`);
  const ranked = CATALOG.pairings
    .map((pairing) => ({ pairing, score: [...words(`${pairing.mood.join(' ')} ${pairing.bestFor}`)].filter((word) => wanted.has(word)).length }))
    .sort((a, b) => b.score - a.score || a.pairing.no - b.pairing.no);
  for (const { pairing } of ranked) {
    const families = [...new Set([pairing.heading, pairing.body])];
    const subsets = Object.fromEntries(families.map((family) => [family, fontSubsets(family) ?? []]));
    const candidate: FontPairing = { id: `${CATALOG_PREFIX}pairing.${pairing.no}`, name: pairing.name, heading: pairing.heading, body: pairing.body, mood: pairing.mood, subsets, source: catalogSource('typography.csv; google-fonts.csv', pairing.no) };
    if (families.some((family) => fontSubsets(family) === null) || !supportsLocale(candidate, locale)) continue;
    reasons.push(`Type: ${pairing.name} (${pairing.heading} / ${pairing.body}), the catalog pairing whose mood best fits "${catalog?.typographyMood ?? product.style}"${locale === 'vi' ? ', with the vietnamese subset' : ''}.`);
    return candidate;
  }
  return null;
}

function choosePairing(product: ProductProfile, catalog: CatalogProduct | null, locale: string, reasons: string[]): FontPairing | null {
  if (product.pairings.length === 0) return catalogPairing(product, catalog, locale, reasons);
  for (const id of product.pairings) {
    const pairing = PAIRINGS.find((item) => item.id === id)!;
    if (supportsLocale(pairing, locale)) {
      reasons.push(`Type: ${pairing.name} (${pairing.heading} / ${pairing.body}), the first pairing listed for ${product.name}${locale === 'vi' ? ' whose fonts all ship the vietnamese subset' : ''}.`);
      return pairing;
    }
    reasons.push(`Type: ${pairing.name} left out: ${[pairing.heading, pairing.body].filter((family) => !pairing.subsets[family]?.includes('vietnamese')).join(', ')} has no vietnamese subset.`);
  }
  return null;
}

/** Catalog stack file for a curated stack name. */
const CATALOG_STACK: Record<string, string> = { react: 'react', antd: 'react', vue: 'vue', 'react-native': 'react-native', flutter: 'flutter', html: 'html-tailwind' };

function chooseStack(brief: string, stack: string | undefined, reasons: string[]): StackGuide | null {
  const wanted = stack?.toLowerCase();
  const text = brief.toLowerCase();
  const guide = wanted ? STACKS.find((item) => item.stack === wanted || item.keywords.includes(wanted)) : STACKS.find((item) => item.keywords.some((keyword) => text.includes(keyword)));
  if (guide) {
    reasons.push(`Stack: ${guide.stack} (${wanted ? 'given' : 'named in the brief'}); tokens as ${guide.tokens}.`);
    return guide;
  }
  const catalogStack = wanted && CATALOG.stacks[wanted] ? wanted : !wanted ? Object.keys(CATALOG.stacks).find((name) => words(text).has(name)) : undefined;
  if (catalogStack) {
    reasons.push(`Stack: ${catalogStack} (${wanted ? 'given' : 'named in the brief'}); guidance from the catalog; tokens as CSS variables or a theme object generated from design/tokens.json.`);
    return { stack: catalogStack, keywords: [catalogStack], tokens: 'CSS variables or a theme object generated from design/tokens.json', guidance: ['Read every colour, size and space from the tokens; no literal values in components.'] };
  }
  reasons.push(wanted ? `Stack: no guidance for "${stack}"; tokens stay in design/tokens.json.` : 'Stack: none named; give --stack for implementation guidance.');
  return null;
}

const SEVERE = /^(critical|high)$/i;

function platformGuidelines(brief: string, platform: PlatformGuide, domain: DomainProfile | null): Array<CatalogGuideline & { source: Source }> {
  const mobile = platform.id === 'ios' || platform.id === 'android';
  const query = words(`${brief} ${domain?.signals.join(' ') ?? ''} ${domain?.patterns.join(' ') ?? ''}`);
  const fits = (guideline: CatalogGuideline) => {
    const where = guideline.platform.toLowerCase();
    return mobile ? /ios|android|react native|all|mobile/.test(where) : /web|all/.test(where);
  };
  const pool = [...CATALOG.ux.map((item) => ({ ...item, source: catalogSource('ux-guidelines.csv', item.no) })), ...(mobile ? CATALOG.app.map((item) => ({ ...item, source: catalogSource('app-interface.csv', item.no) })) : [])];
  return pool
    .filter((item) => SEVERE.test(item.severity) && fits(item))
    .map((item) => ({ item, score: (/critical/i.test(item.severity) ? 2 : 0) + [...words(`${item.category} ${item.issue} ${item.description}`)].filter((word) => query.has(word)).length }))
    .sort((a, b) => b.score - a.score || a.item.source.ref.localeCompare(b.item.source.ref, 'en', { numeric: true }))
    .slice(0, GUIDELINES)
    .map(({ item }) => item);
}

function stackRulesFor(stack: StackGuide | null): Array<CatalogStackRule & { source: Source }> {
  const name = stack ? (CATALOG.stacks[stack.stack] ? stack.stack : CATALOG_STACK[stack.stack]) : undefined;
  if (!name) return [];
  return (CATALOG.stacks[name] ?? [])
    .filter((rule) => SEVERE.test(rule.severity))
    .slice(0, STACK_RULES)
    .map((rule) => ({ ...rule, source: catalogSource(`stacks/${name}.csv`, rule.no) }));
}

function directionOf(product: ProductProfile, domain: DomainProfile | null, catalog: CatalogProduct | null): DesignDirection {
  const notes = [`Style: ${product.style}.`];
  if (domain) notes.push(`${domain.name}: ${domain.principles[0]}`);
  if (catalog?.keyEffects) notes.push(`Effects (catalog): ${catalog.keyEffects}.`);
  return { style: product.style, density: domain?.density ?? 'comfortable', motion: domain?.motion ?? 'subtle', notes };
}

export interface RecommendOptions {
  stack?: string;
  /** `vi`, `en`, …; detected from the brief when not given. */
  locale?: string;
  /** Product type id chosen by a person (curated id or `catalog.<row>`); skips matching. */
  product?: string;
}

function chosenProduct(id: string | undefined): ProductProfile | undefined {
  if (!id) return undefined;
  const curated = PRODUCTS.find((item) => item.id === id);
  if (curated) return curated;
  if (id.startsWith(CATALOG_PREFIX)) {
    const no = Number(id.slice(CATALOG_PREFIX.length));
    const product = catalogProduct(no);
    if (product) return product;
    if (CATALOG.products.some((item) => item.no === no)) throw new Error(`Catalog product ${id} has a palette that fails 4.5:1 contrast; choose another product type`);
  }
  throw new Error(`Unknown product type "${id}" (known: ${PRODUCTS.map((item) => item.id).join(', ')}, or catalog.<row> from design search --domain product)`);
}

/**
 * Design reasoning: product type from the brief (curated first, then the imported catalog with a
 * stricter match), then palette, type, direction and rules for that type, each with its reason and
 * source. Abstains (no palette, no type) when nothing matches; it never guesses a palette.
 */
export function recommendDesign(brief: string, options: RecommendOptions = {}): DesignRecommendation {
  const reasons: string[] = [];
  const curatedMatches = matchProducts(brief);
  const catalogMatches = curatedMatches.length ? [] : matchCatalog(brief).filter((match) => catalogProduct(Number(match.id.slice(CATALOG_PREFIX.length))) !== null);
  const matches = curatedMatches.length ? curatedMatches : catalogMatches;
  const locale = options.locale ?? (VIETNAMESE.test(brief) ? 'vi' : 'en');
  const chosen = chosenProduct(options.product);
  const best = matches[0];
  const product = chosen ?? (best ? (PRODUCTS.find((item) => item.id === best.id) ?? catalogProduct(Number(best.id.slice(CATALOG_PREFIX.length)))) : null);
  const confidence = chosen ? 'high' : confidenceOf(matches, curatedMatches.length ? 'high' : 'medium');
  if (chosen) reasons.push(`Product: ${chosen.name}, chosen by a person.`);
  else if (product && best) {
    const tied = matches.filter((match) => match.score === best.score).slice(1).map((match) => match.name);
    reasons.push(`Product: ${product.name}, from the words ${best.matched.map((word) => `"${word}"`).join(', ')}${curatedMatches.length ? '' : ' (imported catalog: at most medium confidence)'}${confidence === 'low' ? `; tied with ${tied.join(', ')}: choose with --product` : ''}.`);
  } else reasons.push('Product: no product type matches the brief; no palette or type is recommended. Choose one with --product.');
  const catalog = product ? catalogRow(product.source) : null;
  const pairing = product ? choosePairing(product, catalog, locale, reasons) : null;
  if (product) reasons.push(`Palette and style: ${product.rationale}`);
  const { domain, matched: domainWords } = detectDomain(brief, product?.id ?? null);
  if (domain) reasons.push(`Domain: ${domain.name}${domainWords.length ? ` (words ${domainWords.map((word) => `"${word}"`).join(', ')})` : ' (from the product type)'}: density ${domain.density}, motion ${domain.motion}.`);
  const platform = detectPlatform(brief, options.stack);
  reasons.push(`Platform: ${platform.name}; minimum target ${platform.minTarget}.`);
  const stack = chooseStack(brief, options.stack, reasons);
  const extendedPalette = catalog && catalog.palette.primary === product?.palette.primary && paletteProblems(catalog.palette).length === 0 ? { secondary: catalog.palette.secondary, onSecondary: catalog.palette.onSecondary, card: catalog.palette.card, cardForeground: catalog.palette.cardForeground, muted: catalog.palette.muted, ring: catalog.palette.ring } : null;
  const rules = RULES.filter((rule) => rule.products.length === 0 || (product !== null && rule.products.includes(product.id)));
  const guidelines = product ? platformGuidelines(brief, platform, domain) : [];
  const stackRules = stackRulesFor(stack);
  const avoid = [...new Set([...(domain?.avoid ?? []), ...(catalog?.antiPatterns ?? [])])];
  const sources = [...(product ? [product.source] : []), ...(pairing ? [pairing.source] : []), ...rules.map((rule) => rule.source), ...(domain ? [domain.source] : []), platform.source];
  return {
    brief, product, confidence, matches, locale, pairing, stack, rules, reasons,
    sources: [...new Map(sources.map((source) => [`${source.name} ${source.ref}`, source])).values()],
    domain, platform, direction: product ? directionOf(product, domain, catalog) : null, catalog, extendedPalette, avoid, guidelines, stackRules,
  };
}
