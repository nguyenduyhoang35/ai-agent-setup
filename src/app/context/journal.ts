import { redactText } from '../../shared/redact';
import { appendProjectFile, readProjectFile, writeProjectFile } from '../../shared/project-fs';
import { ensureIgnoredDir } from '../run-files';

/**
 * Session journal: one line per event worth resuming from (a command and its output, a search, a
 * note, a handoff). Append-only JSON lines in the project's ignored state directory; redacted before
 * it is written. When it passes its size limit, the older half is dropped.
 */
export const JOURNAL = '.ai-agent-setup/context/journal.jsonl';
const JOURNAL_DIR = '.ai-agent-setup/context';
export const MAX_JOURNAL_BYTES = 1024 * 1024;

export type JournalKind = 'command' | 'search' | 'note' | 'handoff' | 'pack';

export interface JournalEvent {
  at: string;
  kind: JournalKind;
  [field: string]: unknown;
}

function compact(root: string): void {
  const raw = readProjectFile(root, JOURNAL)?.toString('utf8') ?? '';
  if (Buffer.byteLength(raw) <= MAX_JOURNAL_BYTES) return;
  const lines = raw.split('\n').filter(Boolean);
  writeProjectFile(root, JOURNAL, `${lines.slice(Math.floor(lines.length / 2)).join('\n')}\n`, 'journal', { mode: 0o600 });
}

/** Each string redacted on its own, before the line is serialised: redacting JSON text could cut a quote. */
const redactValues = (value: unknown): unknown => {
  if (typeof value === 'string') return redactText(value).text;
  if (Array.isArray(value)) return value.map(redactValues);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactValues(item)]));
  return value;
};

export function appendJournal(root: string, event: Omit<JournalEvent, 'at'> & { kind: JournalKind }, now = new Date()): void {
  ensureIgnoredDir(root, JOURNAL_DIR);
  const line = JSON.stringify(redactValues({ at: now.toISOString(), ...event }));
  appendProjectFile(root, JOURNAL, `${line}\n`);
  compact(root);
}

/** A field of an event as text; anything that is not a string or a number reads as empty. */
export const fieldText = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '');

/** The last `limit` events, oldest first; a line that is not JSON is skipped and counted. */
export function readJournal(root: string, limit = 50): { events: JournalEvent[]; unreadable: number } {
  const raw = readProjectFile(root, JOURNAL)?.toString('utf8') ?? '';
  const events: JournalEvent[] = [];
  let unreadable = 0;
  for (const line of raw.split('\n').filter(Boolean)) {
    try {
      const value = JSON.parse(line) as JournalEvent;
      if (typeof value.at === 'string' && typeof value.kind === 'string') events.push(value);
      else unreadable += 1;
    } catch {
      unreadable += 1;
    }
  }
  return { events: events.slice(-limit), unreadable };
}
