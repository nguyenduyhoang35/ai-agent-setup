import { randomBytes } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
  const file = safeProjectPath(root, journalPath(journal.id));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(journal, null, 2)}\n`);
}

/** Journal file names, newest first. */
export function journalNames(root: string): string[] {
  const dir = join(root, TRANSACTIONS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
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
    value = JSON.parse(readFileSync(join(root, TRANSACTIONS_DIR, name), 'utf8'));
  } catch {
    throw invalid();
  }
  if (!isJournal(value, name.replace(/\.json$/, ''))) throw invalid();
  return value;
}

/** Creates missing parent directories of `path`; returns the ones created, shallowest first. */
export function ensureParentDirs(root: string, path: string): string[] {
  safeProjectPath(root, path);
  const missing: string[] = [];
  for (let dir = dirname(path); dir !== '.' && !existsSync(join(root, dir)); dir = dirname(dir)) missing.unshift(dir);
  if (missing.length > 0) mkdirSync(join(root, missing.at(-1)!), { recursive: true });
  return missing;
}

/**
 * Puts a file in place through a temporary one and a rename, so it is never half-written. The
 * temporary name cannot be guessed and `fill` must create it exclusively, so nothing planted at that
 * name is ever followed or overwritten.
 */
function replaceFile(full: string, transactionId: string, fill: (temporary: string) => void): void {
  const temporary = `${full}.ai-agent-setup.tmp-${transactionId}-${randomBytes(8).toString('hex')}`;
  try {
    fill(temporary);
    renameSync(temporary, full);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Writes through a temporary file and a rename so a file is never half-written. */
export function atomicWrite(root: string, path: string, content: string, transactionId: string): void {
  const full = safeProjectPath(root, path);
  replaceFile(full, transactionId, (temporary) => writeFileSync(temporary, content, { flag: 'wx' }));
  if (sha256(readFileSync(full, 'utf8')) !== sha256(content)) throw new Error(`Verification failed after writing ${path}`);
}

export function backupFile(root: string, transactionId: string, path: string): string {
  const backup = backupOf(transactionId, path);
  const source = safeProjectPath(root, path);
  const target = safeProjectPath(root, `${STATE_DIR}/${backup}`);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  return backup;
}

function currentHash(root: string, path: string): string | null {
  const full = join(root, path);
  return existsSync(full) ? sha256(readFileSync(full, 'utf8')) : null;
}

/** Where a journal's entries are in the project; throws, before anything is touched, when one is not. */
function locateEntries(root: string, journal: Journal) {
  assertWritable(root, journal.id, []);
  return {
    modified: journal.modified.map(({ path, backup }) => ({ path, full: safeProjectPath(root, path), backup: safeProjectPath(root, `${STATE_DIR}/${backup!}`) })),
    created: journal.created.map(({ path }) => ({ path, full: safeProjectPath(root, path) })),
    createdDirs: journal.createdDirs.map((dir) => safeProjectPath(root, dir)),
  };
}

/**
 * Undoes a journal: restores backups, deletes created files and empty created directories.
 * Without `force`, refuses when a file was changed after the transaction wrote it.
 */
export function restoreJournal(root: string, journal: Journal, force: boolean): { restored: string[]; removed: string[] } {
  const located = locateEntries(root, journal);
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
  const restored = located.modified.map(({ path, full, backup }) => {
    replaceFile(full, journal.id, (temporary) => copyFileSync(backup, temporary, constants.COPYFILE_EXCL));
    return path;
  });
  const removed = located.created.filter(({ full }) => existsSync(full)).map(({ path, full }) => {
    rmSync(full);
    return path;
  });
  for (const full of located.createdDirs.reverse()) {
    if (existsSync(full) && readdirSync(full).length === 0) rmdirSync(full);
  }
  return { restored, removed };
}
