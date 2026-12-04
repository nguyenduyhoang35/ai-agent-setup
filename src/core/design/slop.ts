import { isCheckedFile } from './consistency';
import type { Source } from './knowledge';

/**
 * Deterministic checks on source code for the generic "generated UI" look and for common quality and
 * accessibility defects. Rule ideas follow pbakaus/impeccable (Apache-2.0; ids cited, no code or text
 * copied) and ui-ux-pro-max-skill (MIT); WCAG rules cite the success criterion. Each finding names
 * the line, why it matters and how to fix it; nothing is scored by a model.
 */
export type Severity = 'P0' | 'P1' | 'P2' | 'P3';
export type SlopCategory = 'slop' | 'quality' | 'accessibility';

export interface DesignFinding {
  rule: string;
  severity: Severity;
  category: SlopCategory;
  file: string;
  line: number;
  excerpt: string;
  why: string;
  fix: string;
}

export interface SlopRule {
  id: string;
  name: string;
  category: SlopCategory;
  /** P1: fails the gate (accessibility barrier). P2: fails the gate. P3: advisory, reported only. */
  severity: Severity;
  why: string;
  fix: string;
  source: Source;
}

interface FileContext {
  path: string;
  lines: string[];
  text: string;
  markup: boolean;
  allowedFonts: ReadonlySet<string>;
}

type Detector = (context: FileContext) => number[];

const IMPECCABLE = (id: string): Source => ({ name: 'pbakaus/impeccable 63469aa', ref: `crates/live/assets/antipatterns.json id "${id}" (idea; check written here)`, license: 'Apache-2.0 (no text or code copied)' });
const WCAG = (criterion: string): Source => ({ name: 'WCAG 2.2', ref: `Success Criterion ${criterion}`, license: 'W3C (cited, not copied)' });
const UUPM_UX = (row: number): Source => ({ name: 'ui-ux-pro-max-skill b37ebc7', ref: `src/ui-ux-pro-max/data/ux-guidelines.csv row ${row}`, license: 'MIT' });
const OWN: Source = { name: 'ai-agent-setup', ref: 'src/core/design/slop.ts', license: 'MIT' };

const MARKUP_FILE = /\.(html|tsx|jsx|vue|svelte|astro)$/i;
/** Tests, stories, fixtures and minified files hold samples, not the product. */
const NOT_PRODUCT = /(^|\/)(__tests__|tests?|fixtures?|__fixtures__|stories|\.storybook)\/|\.(test|spec|stories)\.[a-z]+$|\.min\.[a-z]+$/i;
const ALLOW = /design-slop:allow(?:\s+([a-z0-9.,\s-]+))?/i;

const linesMatching = (pattern: RegExp): Detector => ({ lines }) => lines.flatMap((line, index) => (pattern.test(line) ? [index] : []));
const near = (lines: string[], index: number, pattern: RegExp, before: number, after: number) => lines.slice(Math.max(0, index - before), index + after + 1).some((line) => pattern.test(line));

function hexToHsl(hex: string): { h: number; s: number; l: number } | null {
  const match = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex);
  if (!match) return null;
  const digits = match[1]!.length === 3 ? [...match[1]!].map((digit) => digit + digit).join('') : match[1]!;
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(digits.slice(at, at + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

/** Violet, purple, magenta and indigo-violet: the hues of the stock generated gradient. */
export function isGeneratedHue(hex: string): boolean {
  const hsl = hexToHsl(hex);
  return hsl !== null && hsl.s >= 0.35 && hsl.l >= 0.2 && hsl.l <= 0.85 && hsl.h >= 245 && hsl.h <= 320;
}

const isChromatic = (hex: string) => {
  const hsl = hexToHsl(hex);
  return hsl !== null && hsl.s >= 0.4 && hsl.l >= 0.25 && hsl.l <= 0.85;
};

const GRADIENT = /(linear|radial|conic)-gradient\(|bg-gradient-to-|bg-linear-to-|\bfrom-[a-z]+-\d/;
const TW_GENERATED_HUE = /\b(from|via|to)-(purple|violet|fuchsia|indigo)-\d{2,3}\b/;
const HEXES = /#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi;
const OVERUSED_FONTS = ['Inter', 'Roboto', 'Arial', 'Helvetica', 'Open Sans', 'Poppins', 'Montserrat', 'Space Grotesk', 'Plus Jakarta Sans', 'Geist', 'Fraunces'];
const BUZZWORDS = /\b(seamless(ly)?|supercharge[sd]?|empower(s|ing)?|unleash(es)?|revolutioni[sz]e[sd]?|next-gen(eration)?|cutting-edge|world-class|game-chang(er|ing)|enterprise-grade|effortless(ly)?|unlock the power|elevate your)\b/i;
const EMOJI = /\p{Extended_Pictographic}/u;

const DETECTORS: Record<string, Detector> = {
  'slop.gradient-text': ({ lines }) => lines.flatMap((line, index) => (/background-clip:\s*text|bg-clip-text/.test(line) && near(lines, index, GRADIENT, 3, 3) ? [index] : [])),
  'slop.generated-gradient': ({ lines }) =>
    lines.flatMap((line, index) => {
      if (TW_GENERATED_HUE.test(line) && /\b(from|via|to)-/.test(line)) return [index];
      if (!/(linear|radial|conic)-gradient\(/.test(line)) return [];
      return [...line.matchAll(HEXES)].some((match) => isGeneratedHue(match[0])) ? [index] : [];
    }),
  'slop.side-tab': ({ lines }) =>
    lines.flatMap((line, index) => {
      const tailwind = /\bborder-(l|s)-(4|8|\[[3-9]px\])\b/.test(line) && /\brounded(-[a-z0-9]+)?\b/.test(line);
      const css = /border-(left|inline-start)(-width)?:\s*([3-9]|\d{2,})px/.test(line) && near(lines, index, /border-radius:/, 6, 6);
      return tailwind || css ? [index] : [];
    }),
  'slop.glow': ({ lines }) =>
    lines.flatMap((line, index) => {
      if (/\bshadow-\[0_0_\d+px/.test(line) || /\bshadow-(purple|violet|fuchsia|indigo|cyan|pink|blue|sky)-\d{2,3}(\/\d+)?\b/.test(line)) return [index];
      const shadow = /(box|text)-shadow:\s*0(px)?\s+0(px)?\s+\d+px[^;]*/.exec(line);
      return shadow && [...shadow[0].matchAll(HEXES)].some((match) => isChromatic(match[0])) ? [index] : [];
    }),
  'slop.marquee': linesMatching(/<marquee\b|animation(-name)?:[^;]*\bmarquee\b|\banimate-marquee\b/i),
  'slop.emoji-icon': ({ lines, markup }) => (markup ? lines.flatMap((line, index) => (EMOJI.test(line) && /<(button|h[1-6]|a|li|span|div|p|label)\b/.test(line) ? [index] : [])) : []),
  'slop.bounce-easing': ({ lines }) =>
    lines.flatMap((line, index) => {
      if (/\banimate-bounce\b|easeOut(Bounce|Elastic)|\b(bounce|elastic)\.(out|in|inOut)\b/.test(line)) return [index];
      const curve = /cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/.exec(line);
      return curve && [curve[2], curve[4]].some((value) => Number(value) > 1.05 || Number(value) < -0.05) ? [index] : [];
    }),
  'slop.overused-font': ({ lines, allowedFonts }) =>
    lines.flatMap((line, index) => {
      const family = /font-family:\s*['"]?([^'",;]+)/.exec(line)?.[1]?.trim() ?? /\bfont-\['?([A-Za-z ]+?)'?[\],]/.exec(line)?.[1]?.replace(/_/g, ' ').trim();
      return family && OVERUSED_FONTS.includes(family) && !allowedFonts.has(family) ? [index] : [];
    }),
  'slop.eyebrow-label': ({ lines, markup }) =>
    markup ? lines.flatMap((line, index) => (/\buppercase\b/.test(line) && /\btracking-(wide|wider|widest|\[0?\.\d+em\])\b/.test(line) && /\btext-(xs|sm|\[1[0-3]px\])\b/.test(line) && near(lines, index, /<h[12]\b/, 0, 3) ? [index] : [])) : [],
  'slop.icon-tile': ({ lines, markup }) =>
    markup ? lines.flatMap((line, index) => (/\brounded-(lg|xl|2xl|full)\b/.test(line) && /\b(size|h|w)-(10|11|12|14)\b/.test(line) && /\bjustify-center\b/.test(line) && /\bbg-/.test(line) && near(lines, index, /<h[2-4]\b/, 0, 4) ? [index] : [])) : [],
  'slop.buzzword': ({ lines, markup }) => (markup ? lines.flatMap((line, index) => (BUZZWORDS.test(line) && !/^\s*(import|export|\/\/|\*)/.test(line) ? [index] : [])) : []),
  'slop.em-dash': ({ text, markup, lines }) => {
    if (!markup || (text.match(/—/g) ?? []).length < 8) return [];
    const first = lines.findIndex((line) => line.includes('—'));
    return first >= 0 ? [first] : [];
  },
  'slop.decorative-grid': linesMatching(/repeating-(linear|radial)-gradient\(|bg-\[(linear|repeating)-gradient/),
  'slop.glass-everywhere': ({ lines }) => {
    const hits = lines.flatMap((line, index) => (/backdrop-filter:\s*blur|\bbackdrop-blur(-[a-z0-9]+)?\b/.test(line) ? [index] : []));
    return hits.length >= 3 ? [hits[0]!] : [];
  },
  'quality.transition-all': linesMatching(/transition(-property)?:\s*all\b|\btransition-all\b/),
  'quality.tiny-text': ({ lines }) =>
    lines.flatMap((line, index) => {
      const px = /font-size:\s*(\d+(?:\.\d+)?)px/.exec(line)?.[1] ?? /\btext-\[(\d+(?:\.\d+)?)px\]/.exec(line)?.[1];
      const rem = /font-size:\s*(0?\.\d+)rem/.exec(line)?.[1];
      return (px !== undefined && Number(px) < 12) || (rem !== undefined && Number(rem) < 0.75) ? [index] : [];
    }),
  'quality.justified-text': linesMatching(/text-align:\s*justify\b|\btext-justify\b/),
  'a11y.zoom-disabled': linesMatching(/user-scalable\s*=\s*(no|0)\b|maximum-scale\s*=\s*1(\.0)?\b/i),
  'a11y.focus-removed': ({ lines, text }) => {
    if (/:focus-visible|focus-visible:|focus:ring|focus-within:ring|focus:outline-\d|focus:border/.test(text)) return [];
    return lines.flatMap((line, index) => (/outline:\s*(none|0)\b|\boutline-none\b/.test(line) ? [index] : []));
  },
  'a11y.img-alt': ({ text, markup }) => {
    if (!markup) return [];
    const found: number[] = [];
    for (const match of text.matchAll(/<img\b[^>]*>/gi)) if (!/\balt\s*=/.test(match[0]) && !/\{\s*\.\.\./.test(match[0])) found.push(text.slice(0, match.index).split('\n').length - 1);
    return found;
  },
  'a11y.positive-tabindex': linesMatching(/tab[iI]ndex\s*=\s*(["']?[1-9]|\{\s*[1-9])/),
  'a11y.click-div': ({ lines, markup }) => (markup ? lines.flatMap((line, index) => (/<(div|span)\b[^>]*\bon(Click|click)\s*=/.test(line) && !/\brole\s*=/.test(line) ? [index] : [])) : []),
};

export const SLOP_RULES: readonly SlopRule[] = [
  { id: 'slop.gradient-text', name: 'Gradient text', category: 'slop', severity: 'P2', why: 'Gradient-filled text is decoration that lowers legibility and is one of the most recognisable marks of generated pages.', fix: 'Use a solid text colour from the tokens; put emphasis in size, weight or wording.', source: IMPECCABLE('gradient-text') },
  { id: 'slop.generated-gradient', name: 'Violet / purple gradient', category: 'slop', severity: 'P2', why: 'Purple-to-blue and violet gradients are the default palette of generated interfaces; they say nothing about this product.', fix: 'Use the palette in design/tokens.json; if a gradient is part of the brand, take its stops from tokens and mark the line design-slop:allow.', source: IMPECCABLE('ai-color-palette') },
  { id: 'slop.side-tab', name: 'Thick accent bar on a rounded box', category: 'slop', severity: 'P2', why: 'A coloured bar down one side of a rounded card is a stock generated pattern and clashes with the corner radius.', fix: 'Use a full border, a background tint, or a leading icon or label.', source: IMPECCABLE('side-tab') },
  { id: 'slop.glow', name: 'Coloured glow shadow', category: 'slop', severity: 'P2', why: 'Zero-offset coloured glows are the default "cool" look of generated dark UIs and reduce contrast around text.', fix: 'Use the elevation shadows of the system (neutral, offset) or none.', source: IMPECCABLE('dark-glow') },
  { id: 'slop.marquee', name: 'Auto-scrolling marquee', category: 'slop', severity: 'P2', why: 'Moving content takes attention it has not earned and cannot be read at the reader’s pace (WCAG 2.2.2 when over 5 s).', fix: 'Show the items statically, or give a pause control and stop it under prefers-reduced-motion.', source: IMPECCABLE('marquee') },
  { id: 'slop.emoji-icon', name: 'Emoji used as an icon', category: 'slop', severity: 'P2', why: 'Emoji render differently per platform, cannot follow the icon style or colour, and are read out by screen readers.', fix: 'Use an icon from the project’s icon set with aria-hidden, and keep the text label.', source: { name: 'ui-ux-pro-max-skill b37ebc7', ref: 'SKILL.md "No emoji icons" rule', license: 'MIT' } },
  { id: 'slop.bounce-easing', name: 'Bounce or elastic easing', category: 'slop', severity: 'P3', why: 'Bouncing motion feels dated in product UI and draws the eye without meaning.', fix: 'Use a decelerating ease-out curve (for example cubic-bezier(0.2, 0, 0, 1)) from the motion tokens.', source: IMPECCABLE('bounce-easing') },
  { id: 'slop.overused-font', name: 'Default font not chosen in the tokens', category: 'slop', severity: 'P3', why: 'Inter, Roboto, Poppins and similar fonts are what every generator picks; used without a decision they make the product anonymous.', fix: 'Use the fonts in design/tokens.json; to keep this font, declare it there so the choice is recorded.', source: IMPECCABLE('overused-font') },
  { id: 'slop.eyebrow-label', name: 'Tiny uppercase label above the headline', category: 'slop', severity: 'P3', why: 'The small tracked uppercase "eyebrow" over a hero headline is a template signature of generated pages.', fix: 'Remove it, or fold the information into the headline or a breadcrumb.', source: IMPECCABLE('hero-eyebrow-chip') },
  { id: 'slop.icon-tile', name: 'Icon tile stacked above a heading', category: 'slop', severity: 'P3', why: 'A rounded square icon above each card heading is the universal generated feature card.', fix: 'Put the icon beside the heading, use an illustration that carries meaning, or drop it.', source: IMPECCABLE('icon-tile-stack') },
  { id: 'slop.buzzword', name: 'Marketing buzzword', category: 'slop', severity: 'P3', why: 'Words like seamless, supercharge and next-generation claim without saying anything specific.', fix: 'Say what the product does, for whom, with a number or an example.', source: IMPECCABLE('marketing-buzzword') },
  { id: 'slop.em-dash', name: 'Em-dash saturation', category: 'slop', severity: 'P3', why: 'Eight or more em-dashes in one page of copy is a generated-text cadence.', fix: 'Rewrite with full stops, commas or colons.', source: IMPECCABLE('em-dash-overuse') },
  { id: 'slop.decorative-grid', name: 'Decorative stripes or grid background', category: 'slop', severity: 'P3', why: 'Hairline grids and repeating stripes as background decoration are a recurring generated-UI signature.', fix: 'Leave the surface plain or use a texture that belongs to the brand.', source: IMPECCABLE('codex-grid-background') },
  { id: 'slop.glass-everywhere', name: 'Backdrop blur on many surfaces', category: 'slop', severity: 'P3', why: 'Glass effects on every panel cost contrast and rendering time and flatten the hierarchy they are meant to create.', fix: 'Keep blur for one overlay layer at most; use solid surfaces from the tokens.', source: OWN },
  { id: 'quality.transition-all', name: 'transition: all', category: 'quality', severity: 'P3', why: 'Animating every property triggers layout and paint work and animates changes nobody intended.', fix: 'List the properties (opacity, transform, colour) and use the motion duration tokens.', source: OWN },
  { id: 'quality.tiny-text', name: 'Text smaller than 12px', category: 'quality', severity: 'P2', why: 'Text under 12px is hard to read for most people, especially on high-density screens.', fix: 'Use at least the small font-size token (14px); body text 16px.', source: UUPM_UX(67) },
  { id: 'quality.justified-text', name: 'Justified text', category: 'quality', severity: 'P3', why: 'Without hyphenation, justified text opens rivers of white space that slow reading, worse in Vietnamese with many short words.', fix: 'Use text-align: start.', source: IMPECCABLE('justified-text') },
  { id: 'a11y.zoom-disabled', name: 'Zoom disabled in the viewport', category: 'accessibility', severity: 'P1', why: 'Blocking pinch zoom stops people with low vision from reading the page.', fix: 'Use <meta name="viewport" content="width=device-width, initial-scale=1"> without maximum-scale or user-scalable.', source: WCAG('1.4.4') },
  { id: 'a11y.focus-removed', name: 'Focus outline removed with no replacement', category: 'accessibility', severity: 'P1', why: 'Keyboard users lose track of where they are when the focus indicator is removed.', fix: 'Keep the outline, or replace it with a visible :focus-visible style (outline or ring from the tokens).', source: WCAG('2.4.7') },
  { id: 'a11y.img-alt', name: 'Image without alt', category: 'accessibility', severity: 'P1', why: 'Screen readers announce the file name or nothing at all.', fix: 'Add alt text that says what the image shows, or alt="" when it is decorative.', source: WCAG('1.1.1') },
  { id: 'a11y.positive-tabindex', name: 'Positive tabindex', category: 'accessibility', severity: 'P2', why: 'A positive tabindex reorders keyboard focus away from the reading order.', fix: 'Use tabindex="0" or the natural order of the markup.', source: WCAG('2.4.3') },
  { id: 'a11y.click-div', name: 'Clickable div or span without a role', category: 'accessibility', severity: 'P2', why: 'A div with a click handler cannot be reached or used with a keyboard and is not announced as a control.', fix: 'Use a <button> (or <a> for navigation).', source: WCAG('2.1.1, 4.1.2') },
];

export interface SlopScan {
  findings: DesignFinding[];
  /** Findings on lines marked design-slop:allow, kept visible as deliberate exceptions. */
  allowed: DesignFinding[];
  filesChecked: number;
}

function isAllowed(lines: string[], index: number, rule: string): boolean {
  for (const line of [lines[index] ?? '', lines[index - 1] ?? '']) {
    const match = ALLOW.exec(line);
    if (!match) continue;
    const ids = match[1]?.split(/[,\s]+/).filter(Boolean) ?? [];
    if (ids.length === 0 || ids.includes(rule)) return true;
  }
  return false;
}

export const isScannedFile = (path: string): boolean => isCheckedFile(path) && !NOT_PRODUCT.test(path);

/** Runs every rule on the product's source files (tests, stories and generated folders are skipped). */
export function scanSlop(files: Array<{ path: string; content: string }>, options: { allowedFonts?: ReadonlySet<string> } = {}): SlopScan {
  const findings: DesignFinding[] = [];
  const allowed: DesignFinding[] = [];
  let filesChecked = 0;
  for (const { path, content } of files) {
    if (!isScannedFile(path) || content.includes('\0')) continue;
    filesChecked++;
    const lines = content.split('\n');
    const context: FileContext = { path, lines, text: content, markup: MARKUP_FILE.test(path), allowedFonts: options.allowedFonts ?? new Set() };
    for (const rule of SLOP_RULES) {
      for (const index of new Set(DETECTORS[rule.id]!(context))) {
        const finding: DesignFinding = { rule: rule.id, severity: rule.severity, category: rule.category, file: path, line: index + 1, excerpt: (lines[index] ?? '').trim().slice(0, 160), why: rule.why, fix: rule.fix };
        (isAllowed(lines, index, rule.id) ? allowed : findings).push(finding);
      }
    }
  }
  const order = (finding: DesignFinding) => `${finding.severity} ${finding.file} ${String(finding.line).padStart(6, '0')} ${finding.rule}`;
  findings.sort((a, b) => order(a).localeCompare(order(b)));
  return { findings, allowed, filesChecked };
}

/** P0–P2 fail a gate; P3 is advice. */
export const isBlocking = (finding: { severity: Severity }): boolean => finding.severity !== 'P3';
