// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.ts.structured-logger 1.0.0 (https://github.com/nguyenduyhoang35/ai-agent-setup)

export type Level = 'debug' | 'info' | 'warn' | 'error';
const RANK: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Keys whose values never reach a log line, matched case-insensitively anywhere in the key. */
export const SENSITIVE_KEYS = ['password', 'passwd', 'secret', 'token', 'authorization', 'cookie', 'apikey', 'api_key', 'privatekey', 'private_key', 'cardnumber', 'cvv'];
const REDACTED = '[REDACTED]';
const MAX_DEPTH = 6;

export interface LoggerOptions {
  level?: Level;
  /** Fields on every line: service, version, environment. */
  base?: Record<string, unknown>;
  /** Where lines go; defaults to stdout, one JSON object per line. */
  write?: (line: string) => void;
  now?: () => Date;
  sensitiveKeys?: string[];
}

export interface Logger {
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
  /** A logger whose lines also carry `fields` (requestId, userId). */
  child(fields: Record<string, unknown>): Logger;
}

function serializeError(error: Error): Record<string, unknown> {
  return { name: error.name, message: error.message, stack: error.stack };
}

/** Copies `value` with sensitive keys replaced, errors expanded, cycles and deep nesting cut. */
export function redact(value: unknown, sensitive: readonly string[] = SENSITIVE_KEYS, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value instanceof Error) return redact(serializeError(value), sensitive, depth, seen);
  if (value === null || typeof value !== 'object') return typeof value === 'bigint' ? value.toString() : value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Truncated]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, sensitive, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const lowered = key.toLowerCase();
    out[key] = sensitive.some((word) => lowered.includes(word)) ? REDACTED : redact(item, sensitive, depth + 1, seen);
  }
  return out;
}

/** JSON-lines logger: one object per line with level, time, event and redacted fields. */
export function createLogger(options: LoggerOptions = {}, bound: Record<string, unknown> = {}): Logger {
  const threshold = RANK[options.level ?? 'info'];
  const write = options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => new Date());
  const sensitive = (options.sensitiveKeys ?? SENSITIVE_KEYS).map((key) => key.toLowerCase());
  const log = (level: Level) => (event: string, fields: Record<string, unknown> = {}) => {
    if (RANK[level] < threshold) return;
    const payload = redact({ ...options.base, ...bound, ...fields }, sensitive) as Record<string, unknown>;
    write(JSON.stringify({ level, time: now().toISOString(), event, ...payload }));
  };
  return { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error'), child: (fields) => createLogger(options, { ...bound, ...fields }) };
}
