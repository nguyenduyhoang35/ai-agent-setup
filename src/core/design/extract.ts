import { normalizeHex } from './color';
import { isCheckedFile } from './consistency';
import type { DesignRecommendation } from './recommend';
import type { TokenTree } from './tokens';

/**
 * Reads the design system a project already has (CSS custom properties, Tailwind config, Ant Design
 * theme, literal colours, fonts, sizes) so `design init --from-existing` extends it instead of
 * replacing it. Idea after Manavarya09/design-extract (MIT); the code is written here.
 */
export type Role = 'primary' | 'onPrimary' | 'accent' | 'onAccent' | 'background' | 'foreground' | 'mutedForeground' | 'border' | 'destructive' | 'onDestructive';

export interface Found {
  value: string;
  /** `file:line` and the name it was declared with. */
  from: string;
}

export interface ExtractedSystem {
  roles: Partial<Record<Role, Found>>;
  variables: Array<{ name: string; value: string; from: string }>;
  colors: Array<{ hex: string; count: number }>;
  fonts: Array<{ family: string; count: number }>;
  fontSizes: Array<{ px: number; count: number }>;
  radii: Array<{ px: number; count: number }>;
  /** Values that look like colours but could not be read (oklch, color-mix, …): listed, not guessed. */
  unreadable: string[];
  files: number;
}

/** Name patterns per role, tried in order; the first declaration that matches wins. */
const ROLE_NAMES: Array<[Role, RegExp]> = [
  ['onPrimary', /(^|[-_.])(primary-foreground|on-primary|primary-contrast|primary-text)$/i],
  ['onAccent', /(^|[-_.])(accent-foreground|on-accent)$/i],
  ['onDestructive', /(^|[-_.])(destructive-foreground|on-destructive|danger-foreground|on-error)$/i],
  ['mutedForeground', /(^|[-_.])(muted-foreground|text-secondary|text-muted|colortextsecondary)$/i],
  ['primary', /(^|[-_.])(primary|brand|colorprimary)$/i],
  ['accent', /(^|[-_.])(accent|secondary)$/i],
  ['destructive', /(^|[-_.])(destructive|danger|error|colorerror)$/i],
  ['border', /(^|[-_.])(border|colorborder)$/i],
  ['background', /(^|[-_.])(background|bg|surface|colorbglayout|colorbgbase)$/i],
  ['foreground', /(^|[-_.])(foreground|text|text-primary|colortext|colortextbase)$/i],
];

function hslToHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
}

/** Hex, rgb() and hsl() (including shadcn's bare `222 47% 11%`) to `#RRGGBB`; null otherwise. */
export function readColor(value: string): string | null {
  const text = value.trim().replace(/\s*!important$/, '');
  const hex = normalizeHex(text);
  if (hex) return hex;
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(text);
  if (rgb) return `#${rgb.slice(1, 4).map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  const hsl = /^(?:hsla?\()?\s*(-?[\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/i.exec(text);
  if (hsl) return hslToHex(Number(hsl[1]), Number(hsl[2]) / 100, Number(hsl[3]) / 100);
  return null;
}

const COLOURISH = /^(oklch|oklab|lab|lch|color|color-mix|hwb)\(/i;
const tally = <T>(map: Map<T, number>, key: T) => map.set(key, (map.get(key) ?? 0) + 1);
const ranked = <T>(map: Map<T, number>) => [...map.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));

const CONFIG_FILE = /(^|\/)(tailwind\.config\.[cm]?[jt]s|theme\.[jt]s|antd[-.]theme\.[jt]s|.*theme\.json)$/i;

export function extractSystem(files: Array<{ path: string; content: string }>): ExtractedSystem {
  const variables: ExtractedSystem['variables'] = [];
  const declared: Array<{ name: string; hex: string; from: string }> = [];
  const colors = new Map<string, number>();
  const fonts = new Map<string, number>();
  const sizes = new Map<number, number>();
  const radii = new Map<number, number>();
  const unreadable = new Set<string>();
  let count = 0;
  for (const { path, content } of files) {
    if (!(isCheckedFile(path) || CONFIG_FILE.test(path)) || content.includes('\0') || /(^|\/)design\//.test(path)) continue;
    count++;
    content.split('\n').forEach((line, index) => {
      const at = `${path}:${index + 1}`;
      for (const match of line.matchAll(/--([\w-]+)\s*:\s*([^;}]+)/g)) {
        const [name, value] = [match[1]!, match[2]!.trim()];
        variables.push({ name, value, from: at });
        const hex = readColor(value);
        if (hex) declared.push({ name, hex, from: `${at} --${name}` });
        else if (COLOURISH.test(value)) unreadable.add(`${at} --${name}: ${value}`);
      }
      for (const match of line.matchAll(/["']?([A-Za-z][\w-]*)["']?\s*:\s*["'](#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\))["']/g)) {
        const hex = readColor(match[2]!);
        if (hex) declared.push({ name: match[1]!, hex, from: `${at} ${match[1]!}` });
      }
      for (const match of line.matchAll(/(?<=[:\s(,'"=`])#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
        const hex = normalizeHex(match[0]);
        if (hex) tally(colors, hex);
      }
      const family = /font-family\s*:\s*["']?([^"',;]+)/i.exec(line)?.[1]?.trim();
      if (family && !family.startsWith('var(')) tally(fonts, family);
      for (const match of line.matchAll(/(?:sans|serif|mono|heading|body|display)\s*:\s*\[\s*["']([^"']+)["']/g)) tally(fonts, match[1]!);
      const size = /font-size\s*:\s*(\d+(?:\.\d+)?)px/i.exec(line)?.[1];
      if (size) tally(sizes, Number(size));
      const radius = /border-radius\s*:\s*(\d+(?:\.\d+)?)px/i.exec(line)?.[1];
      if (radius) tally(radii, Number(radius));
    });
  }
  const roles: ExtractedSystem['roles'] = {};
  for (const [role, pattern] of ROLE_NAMES) {
    const hit = declared.find((item) => pattern.test(item.name) && !Object.values(roles).some((found) => found.from === item.from));
    if (hit && !roles[role]) roles[role] = { value: hit.hex, from: hit.from };
  }
  return {
    roles,
    variables,
    colors: ranked(colors).slice(0, 24).map(([hex, n]) => ({ hex, count: n })),
    fonts: ranked(fonts).slice(0, 8).map(([family, n]) => ({ family, count: n })),
    fontSizes: ranked(sizes).map(([px, n]) => ({ px, count: n })),
    radii: ranked(radii).map(([px, n]) => ({ px, count: n })),
    unreadable: [...unreadable].slice(0, 20),
    files: count,
  };
}

const TOKEN_NAME: Record<Role, string> = { primary: 'primary', onPrimary: 'on-primary', accent: 'accent', onAccent: 'on-accent', background: 'background', foreground: 'foreground', mutedForeground: 'muted-foreground', border: 'border', destructive: 'destructive', onDestructive: 'on-destructive' };

/**
 * Tokens that keep every value the project already has and fill only the missing roles from the
 * recommendation (when there is one). `$extensions` records where each value came from.
 */
export function tokensFromExisting(extracted: ExtractedSystem, base: TokenTree | null): { tree: TokenTree; kept: string[]; filled: string[]; missing: string[] } {
  const tree: TokenTree = base ? (JSON.parse(JSON.stringify(base)) as TokenTree) : { color: {}, 'font-size': { body: { $type: 'dimension', $value: { value: 16, unit: 'px' } } } };
  const color = (tree.color ??= {}) as Record<string, unknown>;
  const kept: string[] = [];
  const filled: string[] = [];
  const missing: string[] = [];
  for (const role of Object.keys(TOKEN_NAME) as Role[]) {
    const name = TOKEN_NAME[role];
    const found = extracted.roles[role];
    if (found) {
      color[name] = { $type: 'color', $value: found.value };
      kept.push(`color.${name} = ${found.value} (${found.from})`);
    } else if (color[name]) filled.push(`color.${name} (recommendation)`);
    else missing.push(`color.${name}`);
  }
  const font = extracted.fonts[0]?.family;
  if (font) {
    const fonts = (tree.font ??= {}) as Record<string, unknown>;
    fonts.body = { $type: 'fontFamily', $value: [font, 'system-ui', 'sans-serif'] };
    fonts.heading ??= fonts.body;
    kept.push(`font.body = ${font} (most used font)`);
  }
  const extensions = ((tree.$extensions ??= {}) as Record<string, unknown>);
  const own = (extensions['ai-agent-setup'] ??= {}) as Record<string, unknown>;
  own.extractedFrom = kept;
  if (filled.length) own.filledFromRecommendation = filled;
  return { tree, kept, filled, missing };
}

/** design/extracted.md: what was found, where, and what the tokens keep. */
export function renderExtracted(extracted: ExtractedSystem, recommendation: DesignRecommendation | null): string {
  const lines = ['# Existing design system', '', `Read ${extracted.files} file(s).`, '', '## Roles found', '', '| Role | Value | Declared at |', '|---|---|---|'];
  for (const [role, found] of Object.entries(extracted.roles)) lines.push(`| ${role} | ${found.value} | ${found.from} |`);
  lines.push('', '## Most used colours', '', ...extracted.colors.map((item) => `- ${item.hex} × ${item.count}`), '');
  lines.push('## Fonts', '', ...extracted.fonts.map((item) => `- ${item.family} × ${item.count}`), '');
  lines.push('## Font sizes (px)', '', extracted.fontSizes.map((item) => `${item.px} × ${item.count}`).join(', ') || 'none found', '');
  lines.push('## Radii (px)', '', extracted.radii.map((item) => `${item.px} × ${item.count}`).join(', ') || 'none found', '');
  if (extracted.unreadable.length) lines.push('## Not read (kept as they are)', '', ...extracted.unreadable.map((item) => `- ${item}`), '');
  if (recommendation?.product) lines.push('## Missing roles', '', `Filled from the recommendation for ${recommendation.product.name}; check them before use.`, '');
  return `${lines.join('\n')}\n`;
}
