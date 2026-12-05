import { extname } from 'node:path';

/**
 * Import extraction for the repository graph. Patterns, not parsers: they read the usual import forms
 * of each language after comments are removed, and they can miss an import built at run time or
 * written in an unusual way. The graph therefore says what the code imports as written, nothing more.
 */
export type SourceLanguage = 'javascript' | 'python' | 'go' | 'java';

export interface ImportSpecifier {
  specifier: string;
  /** A guess the resolver may drop silently (`from . import name` where name may not be a module). */
  optional?: true;
}

const LANGUAGE_BY_EXTENSION: Record<string, SourceLanguage> = {
  '.ts': 'javascript', '.tsx': 'javascript', '.mts': 'javascript', '.cts': 'javascript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.vue': 'javascript', '.svelte': 'javascript',
  '.py': 'python', '.go': 'go', '.java': 'java', '.kt': 'java',
};

export function sourceLanguage(path: string): SourceLanguage | null {
  if (path.endsWith('.d.ts')) return null;
  return LANGUAGE_BY_EXTENSION[extname(path).toLowerCase()] ?? null;
}

/** Removes block and line comments, keeping string literals (a URL in a string is not a comment). */
function withoutComments(text: string, line: string, block: [string, string] | null): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    const triple = line === '#' ? ['"""', "'''"].find((quote) => text.startsWith(quote, index)) : undefined;
    if (triple) {
      const end = text.indexOf(triple, index + 3);
      const stop = end < 0 ? text.length : end + 3;
      out += text.slice(index, stop).replace(/[^\n]/g, ' ');
      index = stop;
    } else if (char === '"' || char === "'" || char === '`') {
      const end = endOfString(text, index, char);
      out += text.slice(index, end);
      index = end;
    } else if (block && text.startsWith(block[0], index)) {
      const end = text.indexOf(block[1], index + block[0].length);
      const stop = end < 0 ? text.length : end + block[1].length;
      out += text.slice(index, stop).replace(/[^\n]/g, ' ');
      index = stop;
    } else if (text.startsWith(line, index)) {
      const end = text.indexOf('\n', index);
      index = end < 0 ? text.length : end;
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

function endOfString(text: string, start: number, quote: string): number {
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] === '\\') index += 1;
    else if (text[index] === quote) return index + 1;
    else if (text[index] === '\n' && quote !== '`') return index + 1;
  }
  return text.length;
}

const JS_PATTERNS = [
  /(?:^|[^.\w$])import\s+(?:type\s+)?(?:[\w$*{}\s,]+?\s+from\s*)?['"]([^'"\n]+)['"]/g,
  /(?:^|[^.\w$])export\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]([^'"\n]+)['"]/g,
  /(?:^|[^.\w$])(?:require|import)\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
];

function javascriptImports(text: string): ImportSpecifier[] {
  const code = withoutComments(text, '//', ['/*', '*/']);
  return JS_PATTERNS.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => ({ specifier: match[1]! })));
}

function pythonImports(text: string): ImportSpecifier[] {
  const code = withoutComments(text, '#', null);
  const found: ImportSpecifier[] = [];
  for (const match of code.matchAll(/(?:^|[:;])[ \t]*import[ \t]+([\w. \t,]+)$/gm)) {
    for (const part of match[1]!.split(',')) found.push({ specifier: part.trim().split(/\s+/)[0]! });
  }
  for (const match of code.matchAll(/(?:^|[:;])[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n]+)/gm)) {
    const module = match[1]!;
    found.push({ specifier: module });
    const names = match[2]!.replace(/[()\\]/g, ' ').split(',').map((name) => name.trim().split(/\s+/)[0]!).filter((name) => /^\w+$/.test(name));
    const separator = module.endsWith('.') ? '' : '.';
    for (const name of names) found.push({ specifier: `${module}${separator}${name}`, optional: true });
  }
  return found;
}

function goImports(text: string): ImportSpecifier[] {
  const code = withoutComments(text, '//', ['/*', '*/']);
  const found: ImportSpecifier[] = [];
  for (const match of code.matchAll(/(?:^|\n)\s*import\s*(?:[\w.]+\s+)?"([^"\n]+)"/g)) found.push({ specifier: match[1]! });
  for (const block of code.matchAll(/(?:^|\n)\s*import\s*\(([^)]*)\)/g)) {
    for (const match of block[1]!.matchAll(/"([^"\n]+)"/g)) found.push({ specifier: match[1]! });
  }
  return found;
}

function javaImports(text: string): ImportSpecifier[] {
  const code = withoutComments(text, '//', ['/*', '*/']);
  // Java allows blanks around the dots of a name: `import a .b. C;`.
  const pattern = /^[ \t]*import[ \t]+(?:static[ \t]+)?(\w+(?:[ \t]*\.[ \t]*\w+)*(?:[ \t]*\.[ \t]*\*)?)[ \t]*;?/gm;
  return [...code.matchAll(pattern)].map((match) => ({ specifier: match[1]!.replace(/[ \t]/g, '') }));
}

const EXTRACTORS: Record<SourceLanguage, (text: string) => ImportSpecifier[]> = { javascript: javascriptImports, python: pythonImports, go: goImports, java: javaImports };

/** Import specifiers of one source file as written, without duplicates, in order of appearance. */
export function extractImports(language: SourceLanguage, text: string): ImportSpecifier[] {
  const seen = new Map<string, ImportSpecifier>();
  for (const item of EXTRACTORS[language](text)) {
    const known = seen.get(item.specifier);
    if (!known || (known.optional && !item.optional)) seen.set(item.specifier, item);
  }
  return [...seen.values()];
}
