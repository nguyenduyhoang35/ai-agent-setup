import { PAIRINGS, PRODUCTS, RULES, STACKS, type DesignRule, type FontPairing, type ProductProfile, type Source, type StackGuide } from './knowledge';

export type Confidence = 'high' | 'medium' | 'low';

export interface ProductMatch {
  id: string;
  name: string;
  score: number;
  matched: string[];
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
}

const VIETNAMESE = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;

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

function confidenceOf(matches: ProductMatch[]): Confidence | null {
  const [first, second] = matches;
  if (!first) return null;
  if (second && second.score === first.score) return 'low';
  return first.score >= 2 ? 'high' : 'medium';
}

/** Fonts that lack a subset the content needs are not offered. */
export function supportsLocale(pairing: FontPairing, locale: string): boolean {
  if (locale !== 'vi') return true;
  return [pairing.heading, pairing.body].every((family) => pairing.subsets[family]?.includes('vietnamese'));
}

function choosePairing(product: ProductProfile, locale: string, reasons: string[]): FontPairing | null {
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

function chooseStack(brief: string, stack: string | undefined, reasons: string[]): StackGuide | null {
  const wanted = stack?.toLowerCase();
  const text = brief.toLowerCase();
  const guide = wanted ? STACKS.find((item) => item.stack === wanted || item.keywords.includes(wanted)) : STACKS.find((item) => item.keywords.some((keyword) => text.includes(keyword)));
  if (guide) reasons.push(`Stack: ${guide.stack} (${wanted ? 'given' : 'named in the brief'}); tokens as ${guide.tokens}.`);
  else reasons.push(wanted ? `Stack: no guidance for "${stack}"; tokens stay in design/tokens.json.` : 'Stack: none named; give --stack for implementation guidance.');
  return guide ?? null;
}

export interface RecommendOptions {
  stack?: string;
  /** `vi`, `en`, …; detected from the brief when not given. */
  locale?: string;
  /** Product type id chosen by a person; skips matching. */
  product?: string;
}

/**
 * Design reasoning: product type from the brief, then palette, type and rules for that type, each
 * with its reason and source. Abstains (no palette, no type) when no product type matches or the
 * person did not choose one; it never guesses a palette.
 */
export function recommendDesign(brief: string, options: RecommendOptions = {}): DesignRecommendation {
  const reasons: string[] = [];
  const matches = matchProducts(brief);
  const locale = options.locale ?? (VIETNAMESE.test(brief) ? 'vi' : 'en');
  const chosen = options.product ? PRODUCTS.find((item) => item.id === options.product) : undefined;
  if (options.product && !chosen) throw new Error(`Unknown product type "${options.product}" (known: ${PRODUCTS.map((item) => item.id).join(', ')})`);
  const product = chosen ?? (matches[0] ? PRODUCTS.find((item) => item.id === matches[0]!.id)! : null);
  const confidence = chosen ? 'high' : confidenceOf(matches);
  if (chosen) reasons.push(`Product: ${chosen.name}, chosen by a person.`);
  else if (product) reasons.push(`Product: ${product.name}, from the words ${matches[0]!.matched.map((word) => `"${word}"`).join(', ')}${confidence === 'low' ? `; tied with ${matches.filter((match) => match.score === matches[0]!.score).slice(1).map((match) => match.name).join(', ')}: choose with --product` : ''}.`);
  else reasons.push('Product: no product type matches the brief; no palette or type is recommended. Choose one with --product.');
  const pairing = product ? choosePairing(product, locale, reasons) : null;
  if (product) reasons.push(`Palette and style: ${product.rationale}`);
  const stack = chooseStack(brief, options.stack, reasons);
  const rules = RULES.filter((rule) => rule.products.length === 0 || (product !== null && rule.products.includes(product.id)));
  const sources = [...(product ? [product.source] : []), ...(pairing ? [pairing.source] : []), ...rules.map((rule) => rule.source)];
  return { brief, product, confidence, matches, locale, pairing, stack, rules, reasons, sources: [...new Map(sources.map((source) => [`${source.name} ${source.ref}`, source])).values()] };
}
