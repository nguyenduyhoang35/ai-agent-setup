import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { listProjectDirectory, makeProjectDirectories, readProjectEntry, readProjectFile, removeEmptyProjectDirectory, removeProjectFile, writeProjectFile } from '../shared/project-fs';
import { safeProjectPath } from '../shared/project-path';
import { sha256, STATE_DIR } from './manifest';

export interface JournalEntry {
  path: string;
  /** Hash of the content this transaction wrote. */
  sha256: string;
  /** Backup location relative to the state directory (modified files only). */
  backup?: string;
}

/** Write-ahead journal of one transaction (`.ai-agent-setup/transactions/<id>.json`). */
export interface Journal {
  id: string;
  op: string;
  status: 'pending' | 'committed' | 'rolled-back';
  startedAt: string;
  created: JournalEntry[];
  modified: JournalEntry[];
  createdDirs: string[];
}

const TRANSACTIONS_DIR = `${STATE_DIR}/transactions`;
const TRANSACTION_ID = /^txn-\d{8}T\d{6}Z(?:-\d+)?$/;
const STATUSES: readonly unknown[] = ['pending', 'committed', 'rolled-back'];

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function journalPath(id: string): string {
  if (!TRANSACTION_ID.test(id)) throw new Error(`Refusing ${JSON.stringify(id)}: not a valid transaction id`);
  return `${TRANSACTIONS_DIR}/${id}.json`;
}

function backupOf(transactionId: string, path: string): string {
  return `backups/${transactionId}/${path}`;
}

export function newTransactionId(root: string, date: Date): string {
  const base = `txn-${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  let id = base;
  for (let suffix = 1; existsSync(safeProjectPath(root, journalPath(id))); suffix += 1) id = `${base}-${suffix}`;
  return id;
}

/** Refuses a transaction, before its first write, when any file it needs would land outside the project. */
export function assertWritable(root: string, transactionId: string, paths: readonly string[]): void {
  safeProjectPath(root, journalPath(transactionId));
  for (const path of paths) {
    safeProjectPath(root, path);
    safeProjectPath(root, `${STATE_DIR}/${backupOf(transactionId, path)}`);
  }
}

export function saveJournal(root: string, journal: Journal): void {
  const file = journalPath(journal.id);
  safeProjectPath(root, file);
  writeProjectFile(root, file, `${JSON.stringify(journal, null, 2)}\n`, journal.id, { createParents: true });
}

/** Journal file names, newest first. */
export function journalNames(root: string): string[] {
  return listProjectDirectory(root, TRANSACTIONS_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .reverse();
}

function isEntry(value: unknown): value is JournalEntry {
  const entry = value as JournalEntry | null;
  return typeof entry === 'object' && entry !== null && typeof entry.path === 'string' && typeof entry.sha256 === 'string';
}

function isJournal(value: unknown, id: string): value is Journal {
  const journal = value as Journal | null;
  if (typeof journal !== 'object' || journal === null || journal.id !== id || !TRANSACTION_ID.test(id) || !STATUSES.includes(journal.status)) return false;
  const { created, modified, createdDirs } = journal as { created: unknown; modified: unknown; createdDirs: unknown };
  return (
    Array.isArray(created) &&
    created.every(isEntry) &&
    Array.isArray(modified) &&
    modified.every((entry) => isEntry(entry) && entry.backup === backupOf(id, entry.path)) &&
    Array.isArray(createdDirs) &&
    createdDirs.every((dir) => typeof dir === 'string')
  );
}

/**
 * Reads one journal. Journals are ordinary files in the project, so their content is not trusted: one
 * that the installer could not have written is refused as a whole.
 */
export function readJournal(root: string, name: string): Journal {
  const invalid = () => new Error(`${TRANSACTIONS_DIR}/${name} is not a valid transaction journal; nothing was changed. Review the file and delete it if you did not expect it`);
  let value: unknown;
  try {
    value = JSON.parse(readProjectFile(root, `${TRANSACTIONS_DIR}/${name}`)?.toString('utf8') ?? '');
  } catch {
    throw invalid();
  }
  if (!isJournal(value, name.replace(/\.json$/, ''))) throw invalid();
  return value;
}

/** Creates missing parent directories of `path`; returns the ones created, shallowest first. */
export function ensureParentDirs(root: string, path: string): string[] {
  safeProjectPath(root, path);
  const dir = dirname(path);
  return dir === '.' ? [] : makeProjectDirectories(root, dir);
}

/** Writes through a temporary file and a rename so a file is never half-written, then verifies it. */
export function atomicWrite(root: string, path: string, content: string, transactionId: string): void {
  safeProjectPath(root, path);
  writeProjectFile(root, path, content, transactionId);
  if (sha256(readProjectFile(root, path)?.toString('utf8') ?? '') !== sha256(content)) throw new Error(`Verification failed after writing ${path}`);
}

/** Copies a project file, permissions included, to its backup location in the state directory. */
export function backupFile(root: string, transactionId: string, path: string): string {
  const backup = backupOf(transactionId, path);
  safeProjectPath(root, path);
  safeProjectPath(root, `${STATE_DIR}/${backup}`);
  const source = readProjectEntry(root, path);
  if (!source) throw new Error(`Cannot back up ${path}: it is not a readable file`);
  writeProjectFile(root, `${STATE_DIR}/${backup}`, source.content, transactionId, { mode: source.mode, createParents: true });
  return backup;
}

function currentHash(root: string, path: string): string | null {
  const content = readProjectFile(root, path);
  return content === null ? null : sha256(content.toString('utf8'));
}

/** Throws, before anything is touched, when an entry of a journal is not a path in the project. */
function checkEntries(root: string, journal: Journal) {
  assertWritable(root, journal.id, []);
  for (const { path, backup } of journal.modified) {
    safeProjectPath(root, path);
    safeProjectPath(root, `${STATE_DIR}/${backup!}`);
  }
  for (const path of [...journal.created.map((entry) => entry.path), ...journal.createdDirs]) safeProjectPath(root, path);
}

/**
 * Undoes a journal: restores backups, deletes created files and empty created directories.
 * Without `force`, refuses when a file was changed after the transaction wrote it.
 */
export function restoreJournal(root: string, journal: Journal, force: boolean): { restored: string[]; removed: string[] } {
  checkEntries(root, journal);
  if (!force) {
    const changed = [...journal.created, ...journal.modified].filter((entry) => {
      const hash = currentHash(root, entry.path);
      return hash !== null && hash !== entry.sha256;
    });
    if (changed.length > 0) {
      throw new Error(
        `${changed.map((entry) => entry.path).join(', ')} modified after the transaction ${journal.id}; roll back with force to discard those changes`,
      );
    }
  }
  const restored = journal.modified.map(({ path, backup }) => {
    const saved = readProjectEntry(root, `${STATE_DIR}/${backup!}`);
    if (!saved) throw new Error(`Cannot restore ${path}: its backup ${STATE_DIR}/${backup!} is missing`);
    writeProjectFile(root, path, saved.content, journal.id, { mode: saved.mode });
    return path;
  });
  const removed = journal.created.map(({ path }) => path).filter((path) => removeProjectFile(root, path));
  for (const dir of [...journal.createdDirs].reverse()) removeEmptyProjectDirectory(root, dir);
  return { restored, removed };
}
