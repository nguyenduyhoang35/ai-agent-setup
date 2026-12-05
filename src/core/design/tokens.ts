import { fontSubsets } from './catalog';
import { contrastRatio, normalizeHex } from './color';
import { PAIRINGS } from './knowledge';
import type { DesignRecommendation } from './recommend';

/** Design tokens in the DTCG format: groups of `{ $type, $value }`; dimensions as `{ value, unit }`. */
export type TokenTree = Record<string, unknown>;

const EXTENSION = 'ai-agent-setup';

const color = (value: string) => ({ $type: 'color', $value: value });
const px = (value: number) => ({ $type: 'dimension', $value: { value, unit: 'px' } });
const ms = (value: number) => ({ $type: 'duration', $value: { value, unit: 'ms' } });
const number = (value: number) => ({ $type: 'number', $value: value });

/** Control height by density; never below the 44px touch target on touch platforms. */
const CONTROL_HEIGHT = { compact: 36, comfortable: 40, spacious: 44 } as const;
const DURATION = { minimal: [100, 150, 200], subtle: [120, 200, 300], expressive: [150, 250, 400] } as const;

/** Tokens for a recommendation; refuses when the recommendation abstained. */
export function buildTokens(recommendation: DesignRecommendation): TokenTree {
  const { product, pairing } = recommendation;
  if (!product || !pairing) throw new Error('No product type or font pairing was recommended; choose a product type first (--product)');
  const p = product.palette;
  const extra = recommendation.extendedPalette;
  const density = recommendation.direction?.density ?? 'comfortable';
  const motion = recommendation.direction?.motion ?? 'subtle';
  const touch = recommendation.platform.id === 'ios' || recommendation.platform.id === 'android';
  const [fast, base, slow] = DURATION[motion];
  return {
    color: {
      primary: color(p.primary),
      'on-primary': color(p.onPrimary),
      accent: color(p.accent),
      'on-accent': color(p.onAccent),
      background: color(p.background),
      foreground: color(p.foreground),
      'muted-foreground': color(p.mutedForeground),
      border: color(p.border),
      destructive: color(p.destructive),
      'on-destructive': color(p.onDestructive),
      ...(extra
        ? { secondary: color(extra.secondary!), 'on-secondary': color(extra.onSecondary!), card: color(extra.card!), 'card-foreground': color(extra.cardForeground!), muted: color(extra.muted!), ring: color(extra.ring!) }
        : {}),
    },
    font: {
      heading: { $type: 'fontFamily', $value: [pairing.heading, 'system-ui', 'sans-serif'] },
      body: { $type: 'fontFamily', $value: [pairing.body, 'system-ui', 'sans-serif'] },
    },
    'font-size': { small: px(14), body: px(16), h3: px(20), h2: px(24), h1: px(32) },
    'font-weight': { regular: number(400), medium: number(500), bold: number(700) },
    'line-height': { tight: number(1.25), body: number(1.5) },
    space: { '1': px(4), '2': px(8), '3': px(12), '4': px(16), '6': px(24), '8': px(32), '12': px(48) },
    radius: { sm: px(4), md: px(8) },
    size: { 'control-height': px(touch ? Math.max(44, CONTROL_HEIGHT[density]) : CONTROL_HEIGHT[density]), 'measure-max': px(720) },
    breakpoint: { sm: px(640), md: px(768), lg: px(1024), xl: px(1280) },
    duration: { fast: ms(fast), base: ms(base), slow: ms(slow) },
    easing: { standard: { $type: 'cubicBezier', $value: [0.2, 0, 0, 1] }, exit: { $type: 'cubicBezier', $value: [0.4, 0, 1, 1] } },
    $extensions: {
      [EXTENSION]: {
        product: product.id,
        pairing: pairing.id,
        locale: recommendation.locale,
        ...(recommendation.domain ? { domain: recommendation.domain.id } : {}),
        platform: recommendation.platform.id,
        density,
        motion,
        sources: recommendation.sources.map((source) => `${source.name}: ${source.ref} (${source.license})`),
      },
    },
  };
}

export interface ContrastCheck {
  foreground: string;
  background: string;
  ratio: number | null;
  minimum: number;
  ok: boolean;
}

export interface TokenCheck {
  problems: string[];
  /** Colour token name (`color.primary`) → normalised hex. */
  colors: Map<string, string>;
  contrast: ContrastCheck[];
}

/** Text tokens and the surfaces they are read on (WCAG 1.4.3, normal text). */
export const CONTRAST_PAIRS: ReadonlyArray<[string, string]> = [
  ['color.foreground', 'color.background'],
  ['color.muted-foreground', 'color.background'],
  ['color.on-primary', 'color.primary'],
  ['color.on-accent', 'color.accent'],
  ['color.on-destructive', 'color.destructive'],
  ['color.on-secondary', 'color.secondary'],
  ['color.card-foreground', 'color.card'],
];
const REQUIRED = ['color.primary', 'color.on-primary', 'color.background', 'color.foreground', 'font.body', 'font-size.body'];
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function colorValue(value: unknown): string | null {
  if (typeof value === 'string') return normalizeHex(value);
  return isObject(value) && typeof value.hex === 'string' ? normalizeHex(value.hex) : null;
}

function pxValue(value: unknown): number | null {
  if (isObject(value) && typeof value.value === 'number' && value.unit === 'px') return value.value;
  const match = typeof value === 'string' ? /^(\d+(?:\.\d+)?)px$/.exec(value) : null;
  return match ? Number(match[1]) : null;
}

function msValue(value: unknown): number | null {
  if (isObject(value) && typeof value.value === 'number' && value.unit === 'ms') return value.value;
  const match = typeof value === 'string' ? /^(\d+)ms$/.exec(value) : null;
  return match ? Number(match[1]) : null;
}

/** The CSS text of one token value. */
export function cssValue(type: unknown, value: unknown): string {
  if (type === 'dimension') return `${pxValue(value)}px`;
  if (type === 'duration') return `${msValue(value)}ms`;
  if (type === 'cubicBezier' && Array.isArray(value)) return `cubic-bezier(${value.join(', ')})`;
  if (type === 'fontFamily' && Array.isArray(value)) return value.map((item) => (/\s/.test(String(item)) ? `"${String(item)}"` : String(item))).join(', ');
  return colorValue(value) ?? String(value);
}

/** Every `{ $type, $value }` leaf with its dotted name; groups without a $value are walked. */
export function flattenTokens(tree: TokenTree, prefix = ''): Array<{ name: string; type: unknown; value: unknown }> {
  return Object.entries(tree).flatMap(([key, value]) => {
    if (key.startsWith('$') || !isObject(value)) return [];
    const name = prefix ? `${prefix}.${key}` : key;
    return '$value' in value ? [{ name, type: value.$type, value: value.$value }] : flattenTokens(value, name);
  });
}

function fontProblems(families: Array<{ name: string; value: unknown }>, locale: unknown): string[] {
  if (locale !== 'vi') return [];
  const known = new Map(PAIRINGS.flatMap((pairing) => Object.entries(pairing.subsets)));
  return families.flatMap(({ name, value }) => {
    const family: unknown = Array.isArray(value) ? (value as unknown[])[0] : value;
    const subsets = typeof family === 'string' ? (known.get(family) ?? fontSubsets(family) ?? undefined) : undefined;
    if (!subsets) return [`${name}: cannot tell whether "${String(family)}" covers Vietnamese (unknown font); use a font from the knowledge base or check its subsets`];
    return subsets.includes('vietnamese') ? [] : [`${name}: "${String(family)}" has no vietnamese subset`];
  });
}

/**
 * Checks a token file: DTCG shape, required tokens, contrast of text on its surfaces, body size, and
 * (for Vietnamese content) that fonts ship the vietnamese subset. Problems are failures.
 */
export function checkTokens(tree: unknown): TokenCheck {
  const problems: string[] = [];
  const colors = new Map<string, string>();
  if (!isObject(tree)) return { problems: ['design/tokens.json is not a JSON object'], colors, contrast: [] };
  const tokens = flattenTokens(tree);
  const byName = new Map(tokens.map((token) => [token.name, token]));
  for (const name of REQUIRED) if (!byName.has(name)) problems.push(`missing token ${name}`);
  for (const token of tokens) {
    if (typeof token.type !== 'string') problems.push(`${token.name}: no $type`);
    if (token.type === 'color') {
      const hex = colorValue(token.value);
      if (hex) colors.set(token.name, hex);
      else problems.push(`${token.name}: $value is not a hex colour`);
    }
    if (token.type === 'dimension' && pxValue(token.value) === null) problems.push(`${token.name}: dimension must be { value, unit: "px" }`);
    if (token.type === 'duration' && msValue(token.value) === null) problems.push(`${token.name}: duration must be { value, unit: "ms" }`);
  }
  const contrast = CONTRAST_PAIRS.filter(([foreground, background]) => byName.has(foreground) && byName.has(background)).map(([foreground, background]) => {
    const fg = colors.get(foreground);
    const bg = colors.get(background);
    const ratio = fg && bg ? contrastRatio(fg, bg) : null;
    return { foreground, background, ratio, minimum: 4.5, ok: ratio !== null && ratio >= 4.5 };
  });
  for (const check of contrast.filter((item) => !item.ok)) problems.push(`contrast ${check.foreground} on ${check.background} is ${check.ratio ?? 'unknown'}:1, below ${check.minimum}:1`);
  const body = pxValue(byName.get('font-size.body')?.value);
  if (body !== null && body < 16) problems.push(`font-size.body is ${body}px, below 16px`);
  const locale = isObject(tree.$extensions) && isObject(tree.$extensions[EXTENSION]) ? tree.$extensions[EXTENSION].locale : undefined;
  problems.push(...fontProblems(tokens.filter((token) => token.type === 'fontFamily'), locale));
  return { problems, colors, contrast };
}

/** CSS custom properties for the tokens (`--color-primary: #2563EB;`), for stacks that read CSS. */
export function tokensToCss(tree: TokenTree): string {
  const lines = flattenTokens(tree).map(({ name, type, value }) => `  --${name.replace(/\./g, '-')}: ${cssValue(type, value)};`);
  return `:root {\n${lines.join('\n')}\n}\n`;
}
