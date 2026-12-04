import { normalizeHex } from './color';

export interface OffTokenColor {
  file: string;
  line: number;
  value: string;
}

/** Source files whose colours the design gate checks. */
export const STYLED_FILE = /\.(css|scss|sass|less|tsx|jsx|ts|js|vue|svelte|html|astro)$/i;
/** Generated or vendored paths, and the token sources themselves. */
const SKIPPED = /(^|\/)(node_modules|dist|build|coverage|vendor|\.next|\.ai-agent-setup)\//;
const TOKEN_FILES = /^design\//;

/** A hex colour in a value position (after `:`, `(`, `,`, `=`, a quote or a space), not a CSS id selector. */
const HEX_VALUE = /(?<=[:\s(,'"=`])#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})\b(?!\s*[{,]?\s*\{)/gi;

export function isCheckedFile(path: string): boolean {
  return STYLED_FILE.test(path) && !SKIPPED.test(path) && !TOKEN_FILES.test(path);
}

/** Literal colours in source that are not one of the token colours. Lines with `design-tokens:allow` are skipped. */
export function offTokenColors(files: Array<{ path: string; content: string }>, tokenColors: ReadonlySet<string>): OffTokenColor[] {
  const found: OffTokenColor[] = [];
  for (const { path, content } of files) {
    if (!isCheckedFile(path) || content.includes('\0')) continue;
    content.split('\n').forEach((text, index) => {
      if (text.includes('design-tokens:allow')) return;
      for (const match of text.matchAll(HEX_VALUE)) {
        const hex = normalizeHex(match[0]);
        if (hex && !tokenColors.has(hex)) found.push({ file: path, line: index + 1, value: match[0] });
      }
    });
  }
  return found;
}
