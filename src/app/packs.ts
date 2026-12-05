import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { STATE_DIR } from '../installer/manifest';
import { newTransactionId, runTransaction, type FileChange } from '../installer/transaction';
import { catalogDigest, compareVersions, inspectPack, packDigest, packValueProblems, readRegularFile, satisfies, SchemaValidator, snapshotPack, validateCatalog, type CatalogOverlay, type PackInspection, type PackManifest, type ValidationReport } from '../registry';
import { readProjectFile, writeProjectFile } from '../shared/project-fs';
import { mac, macMatches, projectKey, readProjectKey } from './integrity';
import { ensureIgnoredDir } from './run-files';

const PACKAGE_ROOT = join(__dirname, '..', '..');
const SCHEMAS = () => new SchemaValidator(join(PACKAGE_ROOT, 'catalog', 'schemas'));
export const PACKS_DIR = `${STATE_DIR}/packs`;
export const PACKS_LOCK = `${STATE_DIR}/packs.lock.json`;
/** Registries a person configured: `{ "registries": { "<name>": "<https URL or project path of index.json>" } }`. */
export const PACKS_CONFIG = `${STATE_DIR}/packs.json`;
const GIT_TIMEOUT_MS = 120_000;
const INDEX_TIMEOUT_MS = 30_000;
const INDEX_MAX_BYTES = 5 * 1024 * 1024;
/** URLs a person may type after git+. */
const GIT_URL = /^(https:\/\/|ssh:\/\/|file:\/\/|git@[A-Za-z0-9.-]+:)/;
/**
 * Repositories a registry index may name: https only for a registry elsewhere, so it can neither use
 * the person's SSH keys nor read their local repositories; a registry on this machine may also name file://.
 */
const REMOTE_REGISTRY_GIT_URL = /^https:\/\/\S+$/;
const LOCAL_REGISTRY_GIT_URL = /^(https|file):\/\/\S+$/;
/** Approvals by a person on this machine, signed with the project key kept outside the project; not committed. */
export const PACK_APPROVALS_DIR = `${STATE_DIR}/pack-approvals`;
export const PACK_APPROVALS = `${PACK_APPROVALS_DIR}/approvals.json`;
const REGISTRY_SPEC = /^([a-z][a-z0-9-]+):([a-z0-9]+(?:-[a-z0-9]+)*)(?:@(\S+))?$/;

export type PackSource =
  | { type: 'local'; path: string }
  | { type: 'git'; url: string; ref: string | null; commit: string }
  | { type: 'registry'; registry: string; index: string; url: string; commit: string };

export interface LockedPack {
  id: string;
  version: string;
  license: string;
  source: PackSource;
  digest: string;
  grants: string[];
  installedAt: string;
  installedBy: string;
}

interface PacksLock {
  schemaVersion: 'packs-lock/v1';
  packs: LockedPack[];
}

interface IndexEntry {
  id: string;
  version: string;
  description: string;
  license: string;
  domains?: string[];
  git: { url: string; commit: string };
  digest: string;
}

const toolkitVersion = () => (JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { version: string }).version;
const packDir = (id: string) => `${PACKS_DIR}/${id}`;

export function readPacksLock(root: string): PacksLock {
  const raw = readProjectFile(root, PACKS_LOCK)?.toString('utf8');
  if (raw === undefined) return { schemaVersion: 'packs-lock/v1', packs: [] };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${PACKS_LOCK} is not valid JSON; restore it from version control`);
  }
  const check = SCHEMAS().validate('urn:ai-agent-setup:contracts:v1:packs-lock', value);
  if (!check.valid) throw new Error(`${PACKS_LOCK} is not valid: ${check.errors.join('; ')}`);
  return value as PacksLock;
}

const serializeLock = (lock: PacksLock) => `${JSON.stringify({ ...lock, packs: [...lock.packs].sort((a, b) => a.id.localeCompare(b.id)) }, null, 2)}\n`;

export interface PackCheck {
  id: string;
  /** unapproved: the files match the lock, but no person approved this lock entry on this machine. */
  status: 'ok' | 'changed' | 'missing' | 'not-allowed' | 'unapproved';
  expected: string;
  actual: string | null;
  problems: string[];
}

interface PackApproval {
  id: string;
  digest: string;
  grants: string[];
  by: string;
  at: string;
  mac: string;
}

const grantKey = (grants: readonly string[]) => [...grants].sort().join(',');
const approvalPayload = (approval: Omit<PackApproval, 'mac'>) => ['pack-approval/v1', approval.id, approval.digest, grantKey(approval.grants), approval.by, approval.at].join('\0');

function readApprovalsText(text: string): PackApproval[] {
  try {
    const value = JSON.parse(text) as { approvals?: unknown };
    return Array.isArray(value.approvals) ? (value.approvals as PackApproval[]) : [];
  } catch {
    return [];
  }
}

const readApprovals = (root: string): PackApproval[] => readApprovalsText(readProjectFile(root, PACK_APPROVALS)?.toString('utf8') ?? '{}');

/** True when a person approved exactly this lock entry (digest and grants) on this machine. */
function approved(root: string, key: Buffer | null, pack: LockedPack): boolean {
  if (!key) return false;
  return readApprovals(root).some((approval) => approval.id === pack.id && approval.digest === pack.digest && grantKey(approval.grants) === grantKey(pack.grants) && macMatches(key, approvalPayload(approval), approval.mac));
}

/** True when a person approved this lock entry (source, digest, grants as signed) on this machine, whatever its files hold now. */
export function lockEntryApproved(root: string, pack: LockedPack): boolean {
  return approved(root, readProjectKey(root)?.key ?? null, pack);
}

/**
 * Keeps only the approvals that were there before: `rollback` may take an approval back, never give one.
 * Returns the ids whose approval rollback would have restored.
 */
export function keepApprovalsFrom(root: string, before: string | null): string[] {
  const now = readProjectFile(root, PACK_APPROVALS)?.toString('utf8') ?? null;
  if (now === null || now === before) return [];
  const known = new Set(before === null ? [] : readApprovalsText(before).map((approval) => approval.mac));
  const current = readApprovalsText(now);
  const kept = current.filter((approval) => known.has(approval.mac));
  if (kept.length === current.length) return [];
  writeProjectFile(root, PACK_APPROVALS, `${JSON.stringify({ schemaVersion: 'pack-approvals/v1', approvals: kept }, null, 2)}\n`, 'pack-approvals');
  return current.filter((approval) => !known.has(approval.mac)).map((approval) => approval.id);
}

/** The approvals file with this pack's approval replaced (or removed when `by` is null). */
function approvalsWith(root: string, pack: LockedPack, by: string | null, now: Date): string {
  const others = readApprovals(root).filter((approval) => approval.id !== pack.id);
  const record = by === null ? [] : [{ id: pack.id, digest: pack.digest, grants: [...pack.grants].sort(), by, at: now.toISOString() }].map((approval) => ({ ...approval, mac: mac(projectKey(root, now).key, approvalPayload(approval)) }));
  return `${JSON.stringify({ schemaVersion: 'pack-approvals/v1', approvals: [...others, ...record].sort((a, b) => a.id.localeCompare(b.id)) }, null, 2)}\n`;
}

/** Recomputes each installed pack's digest, checks its files again, and checks a person approved it here. */
export function verifyPacks(root: string): PackCheck[] {
  const key = readProjectKey(root)?.key ?? null;
  return readPacksLock(root).packs.map((pack) => {
    const dir = join(root, packDir(pack.id));
    if (!existsSync(dir)) return { id: pack.id, status: 'missing', expected: pack.digest, actual: null, problems: [] };
    const inspection = inspectPack(dir, pack.grants);
    if (inspection.problems.length) return { id: pack.id, status: 'not-allowed', expected: pack.digest, actual: null, problems: inspection.problems };
    const actual = packDigest(dir, inspection.files);
    if (actual !== pack.digest) return { id: pack.id, status: 'changed', expected: pack.digest, actual, problems: [] };
    return { id: pack.id, status: approved(root, key, pack) ? 'ok' : 'unapproved', expected: pack.digest, actual, problems: [] };
  });
}

const checkReason = (check: PackCheck) => {
  if (check.status === 'unapproved') return `${check.id} (not approved on this machine: read it, then pack approve ${check.id} --by "<name>")`;
  return `${check.id} (${check.status}${check.problems.length ? `: ${check.problems[0]}` : ''})`;
};

/** The installed packs, verified and approved: setup uses none of them if any fails. */
export function installedOverlays(root: string): CatalogOverlay[] {
  const failed = verifyPacks(root).filter((check) => check.status !== 'ok');
  if (failed.length) {
    throw new Error(`Installed pack(s) cannot be used: ${failed.map(checkReason).join(', ')}. Restore changed packs from version control or run pack update/remove; run pack verify for details`);
  }
  return readPacksLock(root).packs.map((pack) => ({ pack: pack.id, dir: join(root, packDir(pack.id)) }));
}

/** The bundled catalog with the project's installed packs, and the digest the install manifest records. */
export function projectCatalog(root: string, catalogDir: string): { report: ValidationReport; digest: string } {
  const overlays = installedOverlays(root);
  const base = catalogDigest(catalogDir);
  if (!overlays.length) return { report: validateCatalog(catalogDir), digest: base };
  const packs = readPacksLock(root).packs.map((pack) => `${pack.id}@${pack.version} ${pack.digest}`);
  const digest = `sha256:${createHash('sha256').update([base, ...packs].join('\n')).digest('hex')}`;
  return { report: validateCatalog(catalogDir, overlays), digest };
}

function git(args: string[], cwd?: string): string {
  // A pack is the committed bytes: the user's line-ending settings must not change its digest.
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never', '-c', 'http.followRedirects=false', '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', ...args], {
    cwd,
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' },
  });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.error?.message || '').trim().split('\n').slice(-1)[0] ?? ''}`);
  return result.stdout.trim();
}

/** Clones `url` at `ref` (a branch, tag or full commit) into a new directory; the history is moved out of the pack. */
function cloneAt(url: string, ref: string | null): { dir: string; commit: string; cleanup: () => void } {
  if (!GIT_URL.test(url)) throw new Error(`Refusing git URL ${url}: use https://, ssh://, git@host: or file://`);
  const work = mkdtempSync(join(tmpdir(), 'ai-agent-setup-pack-'));
  const cleanup = () => rmSync(work, { recursive: true, force: true });
  try {
    const dir = join(work, 'pack');
    if (ref && /^[0-9a-f]{40}$/.test(ref)) {
      git(['clone', '--quiet', '--no-checkout', '--', url, dir]);
      git(['checkout', '--quiet', ref], dir);
    } else git(['clone', '--quiet', '--depth', '1', '--no-tags', ...(ref ? ['--branch', ref] : []), '--', url, dir]);
    const commit = git(['rev-parse', 'HEAD'], dir);
    renameSync(join(dir, '.git'), join(work, 'git'));
    return { dir, commit, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function readRegistries(root: string): Record<string, string> {
  const raw = readProjectFile(root, PACKS_CONFIG)?.toString('utf8');
  if (raw === undefined) return {};
  const value = JSON.parse(raw) as { registries?: unknown };
  const registries = value.registries ?? {};
  if (typeof registries !== 'object' || registries === null || Object.values(registries).some((url) => typeof url !== 'string')) throw new Error(`${PACKS_CONFIG}: "registries" must map names to index URLs or paths`);
  return registries as Record<string, string>;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The body of a response, read up to INDEX_MAX_BYTES: a larger body is refused before it is held in memory. */
async function boundedText(response: Response, location: string): Promise<string> {
  const tooLarge = () => new Error(`Registry index ${location} is larger than ${INDEX_MAX_BYTES} bytes`);
  if (Number(response.headers.get('content-length') ?? 0) > INDEX_MAX_BYTES) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (!response.body) return '';
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > INDEX_MAX_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readIndex(root: string, location: string): Promise<IndexEntry[]> {
  let text: string;
  if (/^https?:\/\//.test(location)) {
    const url = new URL(location);
    if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname)) throw new Error(`Refusing ${location}: a registry index must be served over https (plain http only on this machine)`);
    const response = await fetch(url, { signal: AbortSignal.timeout(INDEX_TIMEOUT_MS), redirect: 'error' });
    if (!response.ok) throw new Error(`Registry index ${location} answered ${response.status}`);
    text = await boundedText(response, location);
  } else text = readRegularFile(isAbsolute(location) ? location : join(root, location), INDEX_MAX_BYTES).toString('utf8');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`Registry index ${location} is not JSON`);
  }
  const check = SCHEMAS().validate('urn:ai-agent-setup:contracts:v1:pack-index', value);
  if (!check.valid) throw new Error(`Registry index ${location} is not valid: ${check.errors.join('; ')}`);
  return (value as { packs: IndexEntry[] }).packs;
}

/** Packs a registry offers, newest version first per pack. */
export async function searchRegistry(root: string, name: string): Promise<IndexEntry[]> {
  const location = registryLocation(root, name);
  return (await readIndex(root, location)).sort((a, b) => a.id.localeCompare(b.id) || compareVersions(b.version, a.version));
}

function registryLocation(root: string, name: string): string {
  const location = readRegistries(root)[name];
  if (location) return location;
  if (name === 'official') throw new Error('No official pack registry is published yet; install from a git URL, a local directory, or a registry configured in .ai-agent-setup/packs.json');
  throw new Error(`Unknown registry "${name}": add it to ${PACKS_CONFIG}`);
}

interface Fetched {
  /** A private copy of the pack's files: every check and the install read this, never the source again. */
  dir: string;
  /** Problems found while copying (links, special files, names, sizes). */
  problems: string[];
  source: PackSource;
  /** The digest the source requires, when it publishes one (registry index). */
  expected?: { digest: string; id: string; version: string };
  cleanup: () => void;
}

/**
 * Where a pack comes from: `git+<url>[#ref]`, `<registry>:<id>[@version]`, or a local directory.
 * Nothing from the source is run; a git checkout's history is set aside before the files are read.
 */
async function fetchPack(root: string, spec: string): Promise<Fetched> {
  const fetched = await fetchSource(root, spec);
  try {
    const snapshot = snapshotPack(fetched.dir);
    return { ...fetched, dir: snapshot.dir, problems: snapshot.problems, cleanup: () => (snapshot.cleanup(), fetched.cleanup()) };
  } catch (error) {
    fetched.cleanup();
    throw error;
  }
}

async function fetchSource(root: string, spec: string): Promise<Omit<Fetched, 'problems'>> {
  if (spec.startsWith('git+')) {
    const [url = '', ref = null] = spec.slice(4).split('#') as [string, string?];
    const clone = cloneAt(url, ref);
    return { dir: clone.dir, source: { type: 'git', url, ref, commit: clone.commit }, cleanup: clone.cleanup };
  }
  const registry = REGISTRY_SPEC.exec(spec);
  // The form decides the source: a local directory with a registry-like name must be written ./name.
  if (registry) {
    const [, name = '', id = '', version] = registry;
    const index = registryLocation(root, name);
    const offered = (await readIndex(root, index)).filter((entry) => entry.id === id && (!version || entry.version === version));
    const entry = offered.sort((a, b) => compareVersions(b.version, a.version))[0];
    if (!entry) throw new Error(`Registry "${name}" has no pack ${id}${version ? `@${version}` : ''}`);
    const local = !/^https?:\/\//.test(index) || LOOPBACK.has(new URL(index).hostname);
    if (!(local ? LOCAL_REGISTRY_GIT_URL : REMOTE_REGISTRY_GIT_URL).test(entry.git.url)) throw new Error(`Registry "${name}" points ${id} at ${JSON.stringify(entry.git.url)}; a registry may only name https:// repositories${local ? ' (or file:// on this machine)' : ''}`);
    const clone = cloneAt(entry.git.url, entry.git.commit);
    return { dir: clone.dir, source: { type: 'registry', registry: name, index, url: entry.git.url, commit: clone.commit }, expected: { digest: entry.digest, id: entry.id, version: entry.version }, cleanup: clone.cleanup };
  }
  const dir = resolve(root, spec);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`No pack at ${spec}: give a directory, git+<url>[#ref] or <registry>:<id>[@version]`);
  return { dir, source: { type: 'local', path: spec }, cleanup: () => undefined };
}

export interface PackPreview {
  manifest: PackManifest | null;
  source: PackSource;
  digest: string;
  inspection: PackInspection;
  /** Reasons not to install; empty when it may be installed. */
  problems: string[];
  /** Warnings that do not block. */
  notes: string[];
  replaces: LockedPack | null;
  /** Compared with the installed version, for an update. */
  changes: { added: string[]; changed: string[]; removed: string[] };
  /** Files to copy, read before the source is cleaned up. */
  files: Array<{ path: string; content: string }>;
  grants: string[];
}

function readManifest(dir: string, problems: string[]): PackManifest | null {
  let value: unknown;
  try {
    value = parse(readRegularFile(join(dir, 'pack.yaml')).toString('utf8'));
  } catch (error) {
    problems.push(`pack.yaml: ${(error as Error).message.split('\n')[0]}`);
    return null;
  }
  const text = packValueProblems('pack.yaml', value);
  if (text.length) {
    problems.push(...text);
    return null;
  }
  const check = SCHEMAS().validate('urn:ai-agent-setup:contracts:v1:pack', value);
  if (!check.valid) {
    problems.push(...check.errors.map((message) => `pack.yaml ${message}`));
    return null;
  }
  return value as PackManifest;
}

/**
 * Fetches and checks a pack without installing it: manifest, file rules, permission ceiling,
 * toolkit compatibility, dependencies, digest pin, and the catalog with the pack added.
 */
export async function previewPack(root: string, spec: string, options: { grants?: string[]; digest?: string; update?: string; catalogDir?: string } = {}): Promise<PackPreview> {
  const catalogDir = options.catalogDir ?? join(PACKAGE_ROOT, 'catalog');
  const lock = readPacksLock(root);
  const fetched = await fetchPack(root, spec);
  try {
    const problems: string[] = [];
    const notes: string[] = [];
    const replaces = options.update ? (lock.packs.find((pack) => pack.id === options.update) ?? null) : null;
    // Grants carry over only from a lock entry a person approved here; an edited lock grants nothing.
    const inherited = replaces && lockEntryApproved(root, replaces) ? replaces.grants : [];
    if (replaces && replaces.grants.length && !inherited.length) notes.push(`the lock entry of ${replaces.id} is not approved on this machine, so its grants (${replaces.grants.join(', ')}) were not kept; give --grant again if the pack needs them`);
    const grants = [...new Set([...inherited, ...(options.grants ?? [])])];
    const inspection = inspectPack(fetched.dir, grants);
    problems.push(...fetched.problems, ...inspection.problems);
    const manifest = problems.length ? null : readManifest(fetched.dir, problems);
    const digest = problems.length ? 'sha256:-' : packDigest(fetched.dir, inspection.files);
    if (options.digest && options.digest !== digest) problems.push(`digest ${digest} is not the pinned ${options.digest}`);
    if (fetched.expected) {
      if (fetched.expected.digest !== digest) problems.push(`digest ${digest} is not the ${fetched.expected.digest} the registry published: the repository changed or the index is wrong`);
      if (manifest && (manifest.id !== fetched.expected.id || manifest.version !== fetched.expected.version)) problems.push(`pack.yaml says ${manifest.id}@${manifest.version}, the registry ${fetched.expected.id}@${fetched.expected.version}`);
    }
    if (manifest) {
      const installed = lock.packs.find((pack) => pack.id === manifest.id);
      if (options.update && manifest.id !== options.update) problems.push(`the source now holds pack ${manifest.id}, not ${options.update}`);
      if (!options.update && installed) problems.push(`${manifest.id} ${installed.version} is already installed; use pack update ${manifest.id}`);
      if (!satisfies(toolkitVersion(), manifest.compatibility.toolkit)) problems.push(`needs toolkit ${manifest.compatibility.toolkit}; this is ${toolkitVersion()}`);
      for (const dependency of manifest.dependencies ?? []) {
        const present = lock.packs.find((pack) => pack.id === dependency.id);
        if (!present) problems.push(`needs pack ${dependency.id} ${dependency.version}: install it first`);
        else if (!satisfies(present.version, dependency.version)) problems.push(`needs pack ${dependency.id} ${dependency.version}; ${present.version} is installed`);
      }
      if (replaces && compareVersions(manifest.version, replaces.version) < 0) notes.push(`${manifest.version} is older than the installed ${replaces.version}`);
      if (!inspection.problems.length) {
        // Only installed packs that pass verify are read: an unverified one may hold links or special files.
        const verified = new Set(verifyPacks(root).filter((check) => check.status === 'ok').map((check) => check.id));
        const others = lock.packs.filter((pack) => pack.id !== manifest.id && verified.has(pack.id)).map((pack) => ({ pack: pack.id, dir: join(root, packDir(pack.id)) }));
        const report = validateCatalog(catalogDir, [...others, { pack: manifest.id, dir: fetched.dir }]);
        const mine = report.diagnostics.filter((diagnostic) => diagnostic.severity === 'error' && diagnostic.file?.startsWith(fetched.dir));
        problems.push(...mine.map((diagnostic) => `${diagnostic.code} ${diagnostic.entryId ?? ''} ${diagnostic.message.split('\n')[0]}`.replace(/\s+/g, ' ')));
      }
    }
    const files = problems.length ? [] : inspection.files.map((path) => ({ path, content: readRegularFile(join(fetched.dir, path)).toString('utf8') }));
    const before = replaces ? installedFiles(root, replaces.id) : new Map<string, string>();
    const after = new Map(files.map((file) => [file.path, file.content]));
    const changes = {
      added: [...after.keys()].filter((path) => !before.has(path)),
      changed: [...after.keys()].filter((path) => before.has(path) && before.get(path) !== after.get(path)),
      removed: [...before.keys()].filter((path) => !after.has(path)),
    };
    return { manifest, source: fetched.source, digest, inspection, problems, notes, replaces, changes, files, grants };
  } finally {
    fetched.cleanup();
  }
}

/** Files of an installed pack, as a person should read them before approving it. */
export function installedPackFiles(root: string, id: string): string[] {
  const dir = join(root, packDir(id));
  return existsSync(dir) ? inspectPack(dir).files : [];
}

function installedFiles(root: string, id: string): Map<string, string> {
  const dir = join(root, packDir(id));
  if (!existsSync(dir)) return new Map();
  return new Map(inspectPack(dir).files.map((path) => [path, readRegularFile(join(dir, path)).toString('utf8')]));
}

/** Installs or updates a previewed pack as one transaction; `rollback` undoes it. */
export function installPack(root: string, preview: PackPreview, installedBy: string, now = new Date()): { transactionId: string; pack: LockedPack } {
  if (preview.problems.length || !preview.manifest) throw new Error(`Pack not installed: ${preview.problems.join('; ')}`);
  const { manifest } = preview;
  const lock = readPacksLock(root);
  const pack: LockedPack = { id: manifest.id, version: manifest.version, license: manifest.license, source: preview.source, digest: preview.digest, grants: preview.grants, installedAt: now.toISOString(), installedBy };
  ensureIgnoredDir(root, PACK_APPROVALS_DIR);
  const changes: FileChange[] = [
    ...preview.files.map((file) => ({ path: `${packDir(manifest.id)}/${file.path}`, content: file.content })),
    ...preview.changes.removed.map((path) => ({ path: `${packDir(manifest.id)}/${path}`, content: null })),
    { path: PACKS_LOCK, content: serializeLock({ ...lock, packs: [...lock.packs.filter((item) => item.id !== manifest.id), pack] }) },
    { path: PACK_APPROVALS, content: approvalsWith(root, pack, installedBy, now) },
  ];
  const transactionId = newTransactionId(root, now);
  runTransaction(root, transactionId, preview.replaces ? 'pack-update' : 'pack-add', changes, now);
  return { transactionId, pack };
}

/** Removes an installed pack as one transaction; refuses while another installed pack needs it. */
export function removePack(root: string, id: string, now = new Date()): { transactionId: string; removed: string[] } {
  const lock = readPacksLock(root);
  if (!lock.packs.some((pack) => pack.id === id)) throw new Error(`Pack ${id} is not installed`);
  const dependents = lock.packs.filter((pack) => pack.id !== id && dependenciesOf(root, pack.id).includes(id)).map((pack) => pack.id);
  if (dependents.length) throw new Error(`${dependents.join(', ')} need(s) ${id}; remove them first`);
  const removed = [...installedFiles(root, id).keys()].map((path) => `${packDir(id)}/${path}`);
  const transactionId = newTransactionId(root, now);
  const locked = lock.packs.find((pack) => pack.id === id)!;
  const approvals = readProjectFile(root, PACK_APPROVALS) ? [{ path: PACK_APPROVALS, content: approvalsWith(root, locked, null, now) }] : [];
  runTransaction(root, transactionId, 'pack-remove', [...removed.map((path) => ({ path, content: null })), { path: PACKS_LOCK, content: serializeLock({ ...lock, packs: lock.packs.filter((pack) => pack.id !== id) }) }, ...approvals], now);
  return { transactionId, removed };
}

/**
 * Records that a person approved an installed pack on this machine (for a lock that came from version
 * control or another machine). The files must match the lock and pass the content rules first.
 */
export function approvePack(root: string, id: string, by: string, shown: { digest: string; grants: readonly string[] }, now = new Date()): { transactionId: string; pack: LockedPack } {
  const pack = readPacksLock(root).packs.find((item) => item.id === id);
  if (!pack) throw new Error(`Pack ${id} is not installed`);
  if (pack.digest !== shown.digest || grantKey(pack.grants) !== grantKey(shown.grants)) throw new Error(`Pack ${id} changed while you were deciding (now ${pack.digest}, grants ${pack.grants.join(', ') || 'none'}); nothing was approved. Run pack approve again`);
  const check = verifyPacks(root).find((item) => item.id === id)!;
  if (check.status !== 'ok' && check.status !== 'unapproved') throw new Error(`Pack ${id} cannot be approved: ${checkReason(check)}`);
  ensureIgnoredDir(root, PACK_APPROVALS_DIR);
  const transactionId = newTransactionId(root, now);
  runTransaction(root, transactionId, 'pack-approve', [{ path: PACK_APPROVALS, content: approvalsWith(root, pack, by, now) }], now);
  return { transactionId, pack };
}

function dependenciesOf(root: string, id: string): string[] {
  try {
    const manifest = parse(readRegularFile(join(root, packDir(id), 'pack.yaml')).toString('utf8')) as PackManifest;
    return (manifest.dependencies ?? []).map((dependency) => dependency.id);
  } catch {
    return [];
  }
}

/** The source spec to fetch an installed pack again, newest version for a registry. */
export function updateSpec(pack: LockedPack): string {
  switch (pack.source.type) {
    case 'local':
      return pack.source.path;
    case 'git':
      return `git+${pack.source.url}${pack.source.ref ? `#${pack.source.ref}` : ''}`;
    case 'registry':
      return `${pack.source.registry}:${pack.id}`;
  }
}

/** Writes a registry index entry for a pack directory (for those who publish a company registry). */
export function indexEntry(source: string, git: { url: string; commit: string }): IndexEntry {
  const snapshot = snapshotPack(source);
  try {
    const inspection = inspectPack(snapshot.dir);
    const problems = [...snapshot.problems, ...inspection.problems];
    const manifest = problems.length ? null : readManifest(snapshot.dir, problems);
    if (!manifest) throw new Error(problems.join('; '));
    return { id: manifest.id, version: manifest.version, description: manifest.description, license: manifest.license, git, digest: packDigest(snapshot.dir, inspection.files) };
  } finally {
    snapshot.cleanup();
  }
}
