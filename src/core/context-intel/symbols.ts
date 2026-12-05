import type { GraphSymbol, SymbolKind } from './model';

/**
 * Symbol index by pattern: the top-level declarations of a source file, read line by line with
 * regular expressions. Provenance `heuristic`: a declaration inside a string, a comment or a template
 * can be matched, and nested or generated declarations are missed. It is a finder, not a compiler.
 */
export const SYMBOL_LANGUAGES = ['typescript', 'javascript', 'python', 'go', 'java'] as const;
export type SymbolLanguage = (typeof SYMBOL_LANGUAGES)[number];

const EXTENSIONS: Record<string, SymbolLanguage> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.py': 'python', '.go': 'go', '.java': 'java',
};

export function symbolLanguage(path: string): SymbolLanguage | null {
  const dot = path.lastIndexOf('.');
  return dot < 0 ? null : (EXTENSIONS[path.slice(dot).toLowerCase()] ?? null);
}

type Rule = [pattern: RegExp, kind: (match: RegExpMatchArray) => SymbolKind, exported: (match: RegExpMatchArray) => boolean];

const KEYWORD_KIND: Record<string, SymbolKind> = { function: 'function', 'function*': 'function', class: 'class', interface: 'interface', type: 'type', enum: 'enum', const: 'variable', let: 'variable', var: 'variable', record: 'class', def: 'function', func: 'function' };
/** Kind of a declaration keyword, modifiers removed (`abstract class` → class, `const enum` → enum). */
const keywordKind = (keyword: string | undefined): SymbolKind => KEYWORD_KIND[(keyword ?? '').replace(/^(?:abstract|const)\s+/, '')] ?? 'other';
const kindOfGroup = (index: number) => (match: RegExpMatchArray) => keywordKind(match[index]);

const RULES: Record<SymbolLanguage, Rule[]> = {
  typescript: [
    [/^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(function\*?|class|abstract\s+class|interface|type|enum|const\s+enum|const|let|var)\s+([A-Za-z_$][\w$]*)/, kindOfGroup(1), () => true],
    [/^(?:declare\s+)?(?:async\s+)?(function\*?|class|abstract\s+class|interface|type|enum|const\s+enum)\s+([A-Za-z_$][\w$]*)/, kindOfGroup(1), () => false],
  ],
  javascript: [
    [/^export\s+(?:default\s+)?(?:async\s+)?(function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/, kindOfGroup(1), () => true],
    [/^(?:async\s+)?(function\*?|class)\s+([A-Za-z_$][\w$]*)/, kindOfGroup(1), () => false],
  ],
  python: [[/^(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/, kindOfGroup(1), (match) => !(match[2] ?? '').startsWith('_')]],
  go: [
    [/^(func)\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, (match) => (/^func\s+\(/.test(match[0] ?? '') ? 'method' : 'function'), (match) => /^[A-Z]/.test(match[2] ?? '')],
    [/^type\s+([A-Za-z_]\w*)\s+(struct|interface)?/, (match) => (match[2] === 'interface' ? 'interface' : match[2] === 'struct' ? 'class' : 'type'), (match) => /^[A-Z]/.test(match[1] ?? '')],
  ],
  java: [[/^(?:@\w+(?:\([^)]*\))?\s+)*((?:public|private|protected|static|final|abstract|sealed)\s+)*(class|interface|enum|record)\s+([A-Za-z_]\w*)/, kindOfGroup(2), (match) => /\bpublic\b/.test(match[0] ?? '')]],
};

/** Index of the capture group that holds the name, per language rule. */
const NAME_GROUP: Record<SymbolLanguage, number[]> = { typescript: [2, 2], javascript: [2, 2], python: [2], go: [2, 1], java: [3] };

/** Top-level declarations of one file (a declaration that starts at column 0). */
export function extractSymbols(path: string, source: string): GraphSymbol[] {
  const language = symbolLanguage(path);
  if (!language) return [];
  const rules = RULES[language];
  const symbols: GraphSymbol[] = [];
  const seen = new Set<string>();
  const lines = source.split('\n');
  let inBlockComment = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.replace(/\r$/, '');
    if (inBlockComment) {
      if (line.includes('*/')) inBlockComment = false;
      continue;
    }
    if (/^\s*\/\*/.test(line) && !line.includes('*/')) {
      inBlockComment = true;
      continue;
    }
    for (let at = 0; at < rules.length; at += 1) {
      const [pattern, kind, exported] = rules[at]!;
      const match = line.match(pattern);
      if (!match) continue;
      const name = match[NAME_GROUP[language][at]!];
      if (!name) continue;
      const id = `${path}#${name}`;
      if (!seen.has(id)) {
        seen.add(id);
        symbols.push({ id, name, kind: kind(match), file: path, line: index + 1, exported: exported(match), provenance: 'heuristic' });
      }
      break;
    }
  }
  return symbols;
}

/** Lines of `source` that use `name` as a whole word, outside line comments; 1-based. */
export function usesOf(name: string, source: string, limit = 20): number[] {
  const word = new RegExp(`(?<![\\w$])${name.replace(/[$]/g, '\\$')}(?![\\w$])`);
  const lines: number[] = [];
  source.split('\n').forEach((line, index) => {
    if (lines.length >= limit) return;
    const code = line.replace(/(^|\s)(?:\/\/|#).*$/, '$1');
    if (word.test(code)) lines.push(index + 1);
  });
  return lines;
}
