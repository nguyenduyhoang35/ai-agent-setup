/** Prefixes that run the rest of the command line unchanged. */
const WRAPPER_COMMANDS = new Set(['sudo', 'doas', 'nohup', 'time', 'command', 'exec', 'env']);
const SHELL_INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'dash']);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** `-c`, or combined short flags ending in c such as `-lc`. */
const SCRIPT_FLAG = /^-[a-z]*c$/;

/** Splits a command line on `&&`, `||`, `;`, `|` and newlines, ignoring separators inside quotes. */
function splitSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (quote) {
      if (char === quote) quote = null;
      current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ';' || char === '\n' || char === '|' || (char === '&' && command[index + 1] === '&')) {
      if (char === '&' || (char === '|' && command[index + 1] === '|')) index += 1;
      segments.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  segments.push(current);
  return segments.map((segment) => segment.trim()).filter((segment) => segment.length > 0);
}

/** Whitespace tokenizer that keeps quoted strings as single tokens (quotes removed). */
function tokenize(segment: string): string[] {
  return [...segment.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? match[3] ?? '');
}

function stripWrappers(tokens: string[]): string[] {
  let start = 0;
  while (start < tokens.length && (WRAPPER_COMMANDS.has(tokens[start]!) || ENV_ASSIGNMENT.test(tokens[start]!))) start += 1;
  return tokens.slice(start);
}

const TOOLKIT_BIN = /(^|[\\/])create-ai-agent-setup(\.js)?$/;
const NPX_FLAGS = new Set(['-y', '--yes', '-q', '--quiet']);

/**
 * The command the toolkit's own `context run … -- <command>` runs, or undefined: one argument is
 * run as a shell command line, several as one command with those arguments. It is checked like any
 * other command, so offloading output never hides a command from a policy.
 */
function toolkitRunCommand(tokens: readonly string[]): string[] | undefined {
  let at = 0;
  if (tokens[at] === 'npx') for (at += 1; NPX_FLAGS.has(tokens[at] ?? ''); at += 1);
  else if (tokens[at] === 'node') at += 1;
  if (!TOOLKIT_BIN.test(tokens[at] ?? '')) return undefined;
  const context = tokens.indexOf('context', at + 1);
  const separator = tokens.indexOf('--', at + 1);
  if (context < 0 || tokens[context + 1] !== 'run' || separator < context) return undefined;
  return tokens.slice(separator + 1);
}

function tokenSegments(raw: string[]): string[][] {
  const tokens = stripWrappers(raw);
  const script = SHELL_INTERPRETERS.has(tokens[0] ?? '') && SCRIPT_FLAG.test(tokens[1] ?? '') ? tokens[2] : undefined;
  if (script !== undefined) return commandSegments(script);
  const inner = toolkitRunCommand(tokens);
  if (inner === undefined || inner.length === 0) return [tokens];
  return [tokens, ...(inner.length === 1 ? commandSegments(inner[0]!) : tokenSegments(inner))];
}

/**
 * Token lists of every simple command inside a command line, including scripts passed to
 * `sh|bash|zsh|dash -c "..."` (or `-lc`) and commands run by `create-ai-agent-setup context run --`,
 * with `sudo`/`env`/`VAR=value` prefixes removed.
 */
export function commandSegments(command: string): string[][] {
  return splitSegments(command).flatMap((segment) => tokenSegments(tokenize(segment)));
}

function tokenMatches(patternToken: string, token: string, ignoreCase: boolean): boolean {
  if (!patternToken.includes('*')) {
    return ignoreCase ? patternToken.toLowerCase() === token.toLowerCase() : patternToken === token;
  }
  const source = patternToken.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${source}$`, ignoreCase ? 'i' : '').test(token);
}

/**
 * Matches a token glob against a token list, anchored at both ends. A pattern token that is exactly
 * `*` matches zero or more tokens; a `*` inside a token matches characters within one token.
 */
export function matchesTokenGlob(pattern: string, tokens: readonly string[], ignoreCase = false): boolean {
  const patternTokens = pattern.trim().split(/\s+/);
  const memo = new Map<string, boolean>();
  const match = (p: number, t: number): boolean => {
    const key = `${p}:${t}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let result: boolean;
    if (p === patternTokens.length) result = t === tokens.length;
    else if (patternTokens[p] === '*') result = match(p + 1, t) || (t < tokens.length && match(p, t + 1));
    else result = t < tokens.length && tokenMatches(patternTokens[p]!, tokens[t]!, ignoreCase) && match(p + 1, t + 1);
    memo.set(key, result);
    return result;
  };
  return match(0, 0);
}
