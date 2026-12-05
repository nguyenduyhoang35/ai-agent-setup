import { createHash, randomBytes } from 'node:crypto';
import { excerpt, indexText, searchIndexes, type SearchHit, type TextIndex } from '../../core/context-intel';
import { redactText } from '../../shared/redact';
import { listProjectDirectory, readProjectFile, removeProjectFile, writeProjectFile } from '../../shared/project-fs';
import { runCommand } from '../../quality/execute';
import { ensureIgnoredDir } from '../run-files';
import { appendJournal } from './journal';

/**
 * Context Runtime (built-in provider): a command's output, or a large text, is kept in the project's
 * own ignored state directory instead of the agent's context. The agent gets a short summary and
 * fetches the parts it needs by search or by line range. Secrets and personal data the redaction
 * patterns know are removed before anything is written; nothing leaves the machine.
 */
export const CONTEXT_DIR = '.ai-agent-setup/context';
export const OUTPUTS_DIR = `${CONTEXT_DIR}/outputs`;
/** Every output together; the oldest go first when a new one would pass it. */
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const DEFAULT_SUMMARY_BYTES = 2 * 1024;
export const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const HEAD_LINES = 8;
const TAIL_LINES = 12;
const OUTPUT_ID = /^o-\d{8}T\d{6}-[0-9a-f]{6}$/;

export interface StoredOutput {
  schemaVersion: 'context-output/v1';
  id: string;
  label: string;
  /** The command that produced it, redacted; null for text given on stdin or read from a file. */
  command: string | null;
  exitCode: number | null;
  /** Set when the command did not run to completion (timeout, cancelled, spawn error). */
  interrupted: string | null;
  createdAt: string;
  bytes: number;
  lines: number;
  sha256: string;
  /** The capture stopped at its limit: the end of the output is missing. */
  truncated: boolean;
  redactions: Record<string, number>;
  index: TextIndex;
}

export interface OutputSummary {
  id: string;
  label: string;
  exitCode: number | null;
  interrupted: string | null;
  bytes: number;
  lines: number;
  truncated: boolean;
  redactions: number;
  /** The first and last lines, and the lines that match the intent, within the summary budget. */
  text: string;
}

const textPath = (id: string) => `${OUTPUTS_DIR}/${id}.txt`;
const metaPath = (id: string) => `${OUTPUTS_DIR}/${id}.json`;

export function assertOutputId(id: string): string {
  if (!OUTPUT_ID.test(id)) throw new Error(`"${id}" is not an output id (o-YYYYMMDDTHHMMSS-xxxxxx); context list shows them`);
  return id;
}

function newId(now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '');
  return `o-${stamp}-${randomBytes(3).toString('hex')}`;
}

export function readOutput(root: string, id: string): { meta: StoredOutput; text: string } | null {
  const raw = readProjectFile(root, metaPath(assertOutputId(id)));
  const text = readProjectFile(root, textPath(id));
  if (!raw || text === null) return null;
  const meta = JSON.parse(raw.toString('utf8')) as StoredOutput;
  if (meta.schemaVersion !== 'context-output/v1' || meta.id !== id) throw new Error(`${metaPath(id)} is not a stored output`);
  if (createHash('sha256').update(text).digest('hex') !== meta.sha256) throw new Error(`${textPath(id)} changed after it was stored`);
  return { meta, text: text.toString('utf8') };
}

/** Stored outputs, newest first; an unreadable one is listed in `problems`, never fatal. */
export function listOutputs(root: string): { outputs: StoredOutput[]; problems: string[] } {
  const outputs: StoredOutput[] = [];
  const problems: string[] = [];
  for (const name of listProjectDirectory(root, OUTPUTS_DIR)) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (!OUTPUT_ID.test(id)) continue;
    try {
      const raw = readProjectFile(root, metaPath(id));
      if (!raw) continue;
      const meta = JSON.parse(raw.toString('utf8')) as StoredOutput;
      if (meta.schemaVersion !== 'context-output/v1' || meta.id !== id || !meta.index?.chunks) throw new Error('not a stored output');
      outputs.push(meta);
    } catch (error) {
      problems.push(`${metaPath(id)}: ${(error as Error).message}; context purge --id ${id} removes it`);
    }
  }
  return { outputs: outputs.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)), problems };
}

function removeOutput(root: string, id: string): boolean {
  const removed = removeProjectFile(root, metaPath(id));
  return removeProjectFile(root, textPath(id)) || removed;
}

/** Removes the oldest outputs until `incoming` more bytes fit under the total. */
function makeRoom(root: string, incoming: number, limit: number): string[] {
  const { outputs } = listOutputs(root);
  let total = outputs.reduce((sum, output) => sum + output.bytes, 0) + incoming;
  const evicted: string[] = [];
  for (const output of [...outputs].reverse()) {
    if (total <= limit) break;
    removeOutput(root, output.id);
    total -= output.bytes;
    evicted.push(output.id);
  }
  return evicted;
}

export interface StoreInput {
  label: string;
  text: string;
  command?: string | null;
  exitCode?: number | null;
  interrupted?: string | null;
  truncated?: boolean;
  now?: Date;
  /** Total bytes kept for all outputs; MAX_TOTAL_BYTES unless a test sets it. */
  limitBytes?: number;
}

/** Redacts, indexes and stores a text; returns what was stored and the outputs evicted to make room. */
export function storeOutput(root: string, input: StoreInput): { meta: StoredOutput; evicted: string[] } {
  const now = input.now ?? new Date();
  const { text, redactions } = redactText(input.text);
  const command = input.command ? redactText(input.command).text : null;
  const bytes = Buffer.byteLength(text);
  const limit = input.limitBytes ?? MAX_TOTAL_BYTES;
  if (bytes > limit) throw new Error(`the output has ${bytes} bytes, more than the ${limit} bytes kept for all outputs`);
  ensureIgnoredDir(root, CONTEXT_DIR);
  ensureIgnoredDir(root, OUTPUTS_DIR);
  const evicted = makeRoom(root, bytes, limit);
  const id = newId(now);
  const meta: StoredOutput = {
    schemaVersion: 'context-output/v1',
    id,
    label: redactText(input.label).text,
    command,
    exitCode: input.exitCode ?? null,
    interrupted: input.interrupted ?? null,
    createdAt: now.toISOString(),
    bytes,
    lines: text.length ? text.split('\n').length : 0,
    sha256: createHash('sha256').update(text).digest('hex'),
    truncated: input.truncated ?? false,
    redactions,
    index: indexText(text),
  };
  // Text first: a meta file is only ever written next to the text it describes.
  writeProjectFile(root, textPath(id), text, 'context-output', { mode: 0o600 });
  writeProjectFile(root, metaPath(id), `${JSON.stringify(meta)}\n`, 'context-output', { mode: 0o600 });
  return { meta, evicted };
}

const lineBlock = (lines: string[], from: number) => lines.map((line, index) => `${from + index}: ${line}`).join('\n');

/** First lines, last lines and the lines matching `intent`, within `maxBytes`. */
export function summarize(meta: StoredOutput, text: string, intent: string | null, maxBytes = DEFAULT_SUMMARY_BYTES): OutputSummary {
  const lines = text.split('\n');
  const parts: string[] = [];
  let left = maxBytes;
  const add = (part: string) => {
    if (!part || left <= 0) return;
    const cut = Buffer.byteLength(part) > left ? `${Buffer.from(part).subarray(0, Math.max(0, left - 2)).toString('utf8').replace(/�$/, '')}…` : part;
    parts.push(cut);
    left -= Buffer.byteLength(cut) + 1;
  };
  if (lines.length <= HEAD_LINES + TAIL_LINES) add(lineBlock(lines, 1));
  else {
    if (intent) {
      const hits = searchIndexes([{ doc: meta.id, index: meta.index }], intent, 3);
      for (const hit of hits) add(`[matches "${intent}" at line ${hit.line}]\n${excerpt(text, hit, Math.floor(maxBytes / 3))}`);
    }
    add(`[first ${HEAD_LINES} lines]\n${lineBlock(lines.slice(0, HEAD_LINES), 1)}`);
    add(`[last ${TAIL_LINES} lines]\n${lineBlock(lines.slice(-TAIL_LINES), lines.length - TAIL_LINES + 1)}`);
  }
  const redactions = Object.values(meta.redactions).reduce((sum, count) => sum + count, 0);
  return { id: meta.id, label: meta.label, exitCode: meta.exitCode, interrupted: meta.interrupted, bytes: meta.bytes, lines: meta.lines, truncated: meta.truncated, redactions, text: parts.join('\n') };
}

export interface RunOptions {
  intent?: string | null;
  timeoutMs?: number;
  summaryBytes?: number;
  signal?: AbortSignal;
  now?: Date;
}

/**
 * `context run -- <command>`: runs a command in the project, keeps its whole output out of the
 * context and returns a summary. The agent's own shell tool runs this line, so the host's permission
 * prompts and the toolkit's policy hook see the command inside it.
 */
export async function runAndStore(root: string, command: string, options: RunOptions = {}): Promise<{ summary: OutputSummary; evicted: string[] }> {
  if (!command.trim()) throw new Error('context run needs a command after --');
  const outcome = await runCommand(command, { cwd: root, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS, ...(options.signal ? { signal: options.signal } : {}) });
  const { meta, evicted } = storeOutput(root, {
    label: command.length > 80 ? `${command.slice(0, 77)}…` : command,
    text: outcome.output + (outcome.error ? `\n${outcome.error}` : ''),
    command,
    exitCode: outcome.exitCode,
    interrupted: outcome.interrupted,
    truncated: outcome.truncated,
    ...(options.now ? { now: options.now } : {}),
  });
  const summary = summarize(meta, readOutput(root, meta.id)!.text, options.intent ?? null, options.summaryBytes);
  appendJournal(root, { kind: 'command', output: meta.id, command: meta.command, exitCode: meta.exitCode, interrupted: meta.interrupted, bytes: meta.bytes }, options.now);
  return { summary, evicted };
}

export interface OutputHit extends SearchHit {
  label: string;
  excerpt: string;
}

/** Searches every stored output; each hit carries an excerpt cut to `maxBytes / limit`. */
export function searchOutputs(root: string, query: string, options: { limit?: number; maxBytes?: number } = {}): { hits: OutputHit[]; problems: string[] } {
  const limit = options.limit ?? 5;
  const { outputs, problems } = listOutputs(root);
  const hits = searchIndexes(outputs.map((output) => ({ doc: output.id, index: output.index })), query, limit);
  const share = Math.max(256, Math.floor((options.maxBytes ?? DEFAULT_SUMMARY_BYTES * 2) / Math.max(1, hits.length)));
  const found: OutputHit[] = [];
  for (const hit of hits) {
    try {
      const stored = readOutput(root, hit.doc);
      if (stored) found.push({ ...hit, label: stored.meta.label, excerpt: excerpt(stored.text, hit, share) });
    } catch (error) {
      problems.push((error as Error).message);
    }
  }
  return { hits: found, problems };
}

/** Lines `from`–`to` (1-based, inclusive) of a stored output. */
export function outputLines(root: string, id: string, from = 1, to?: number): { meta: StoredOutput; text: string } {
  const stored = readOutput(root, id);
  if (!stored) throw new Error(`No stored output ${id}; context list shows them`);
  const lines = stored.text.split('\n');
  const last = Math.min(to ?? lines.length, lines.length);
  if (!Number.isInteger(from) || from < 1 || from > Math.max(1, last)) throw new Error(`lines must be within 1-${lines.length}`);
  return { meta: stored.meta, text: lineBlock(lines.slice(from - 1, last), from) };
}

/** Removes outputs: one id, those older than a number of days, or all. */
export function purgeOutputs(root: string, which: { id?: string; olderThanDays?: number; all?: boolean }, now = new Date()): string[] {
  if (which.id) return removeOutput(root, assertOutputId(which.id)) ? [which.id] : [];
  const cutoff = which.all ? Infinity : now.getTime() - (which.olderThanDays ?? Infinity) * 24 * 60 * 60 * 1000;
  const names = listProjectDirectory(root, OUTPUTS_DIR).filter((name) => /\.(json|txt)$/.test(name)).map((name) => name.replace(/\.(json|txt)$/, ''));
  const removed: string[] = [];
  for (const id of [...new Set(names)].filter((name) => OUTPUT_ID.test(name))) {
    const raw = readProjectFile(root, metaPath(id));
    let created = 0;
    try {
      created = raw ? Date.parse((JSON.parse(raw.toString('utf8')) as StoredOutput).createdAt) || 0 : 0;
    } catch {
      // An unreadable meta file counts as old.
    }
    if (which.all || created < cutoff) if (removeOutput(root, id)) removed.push(id);
  }
  return removed.sort();
}
