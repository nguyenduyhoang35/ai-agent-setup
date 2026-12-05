import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { parse } from 'yaml';
import { detectProject } from '../core/project-detection';
import {
  checkCompatibility,
  foundationFacts,
  licenseDecision,
  runStandardChecks,
  selectFoundations,
  summarizeChecks,
  upgradeAdvice,
  type CheckResult,
  type EvidenceState,
  type FoundationEntry,
  type FoundationEvidence,
  type FoundationProjectFacts,
  type ImplementationEntry,
  type Selection,
  type StandardEntry,
  type UpgradeAdvice,
} from '../core/foundation';
import { newTransactionId, runTransaction, type FileChange } from '../installer/transaction';
import { STATE_DIR } from '../installer';
import type { FoundationSource } from '../quality';
import { programExists, runCommand } from '../quality/execute';
import { compareVersions } from '../registry';
import { EVIDENCE_DIR, implementationDigest, loadFoundations, readEvidence, type LoadedRegistry } from './foundation-registry';
import { readProjectFile } from '../shared/project-fs';
import { redactText } from '../shared/redact';
import { graphOf, refreshRepoIndex } from './repo-index';

export const PACKAGE_ROOT = join(__dirname, '..', '..');
export const FOUNDATIONS_DIR = join(PACKAGE_ROOT, 'foundations');
/** What a project adopted and applied, with digests of every written file (copier keeps an answers file for the same reason). */
export const FOUNDATIONS_LOCK = `${STATE_DIR}/foundations.lock.json`;

const OUTPUT_TAIL_LINES = 40;
const VERIFY_TIMEOUT_MS = 10 * 60 * 1000;

let cached: { root: string; loaded: LoadedRegistry } | null = null;

function catalogRuleIds(): Set<string> {
  const dir = join(PACKAGE_ROOT, 'catalog', 'rules');
  const ids = new Set<string>();
  for (const name of existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith('.yaml')) : []) {
    const value = parse(readFileSync(join(dir, name), 'utf8')) as { id?: unknown };
    if (typeof value?.id === 'string') ids.add(value.id);
  }
  return ids;
}

/** The registry shipped with the toolkit (or another root, for tests), loaded once per root. */
export function foundationRegistry(root = FOUNDATIONS_DIR): LoadedRegistry {
  if (cached?.root !== root) cached = { root, loaded: loadFoundations(root, PACKAGE_ROOT, catalogRuleIds()) };
  return cached.loaded;
}

/** Evidence state of an entry: implementations need a PASS recorded for their current files. */
export function evidenceState(loaded: LoadedRegistry, id: string): EvidenceState {
  const item = loaded.registry.loaded(id);
  if (!item || item.entry.kind !== 'Implementation') return 'not-applicable';
  const evidence = readEvidence(loaded.root, id);
  if (!evidence) return 'missing';
  if (evidence.digest !== implementationDigest(item.dir) || evidence.version !== item.entry.version) return 'stale';
  return evidence.status === 'PASS' ? 'pass' : evidence.status === 'FAIL' ? 'fail' : 'not-verified';
}

/**
 * Replaces machine-specific paths and the account name in recorded output, longest first, so evidence
 * committed to the registry never carries a home directory or user name.
 */
export function scrubLocalPaths(text: string, replacements: ReadonlyArray<readonly [string, string]>): string {
  return [...replacements]
    .filter(([from]) => from.length >= 3)
    .sort((a, b) => b[0].length - a[0].length)
    .reduce((out, [from, to]) => out.split(from).join(to), text);
}

function localPathReplacements(cwd: string): Array<[string, string]> {
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  let user = '';
  try {
    user = userInfo().username;
  } catch {
    // No account name to scrub on this platform.
  }
  return [
    [cwd, '<work>'],
    [real(cwd), '<work>'],
    [PACKAGE_ROOT, '<package>'],
    [real(PACKAGE_ROOT), '<package>'],
    [tmpdir(), '<tmp>'],
    [real(tmpdir()), '<tmp>'],
    [homedir(), '~'],
    [real(homedir()), '~'],
    [user, '<user>'],
  ];
}

const TOOLCHAIN_PROGRAM: Record<ImplementationEntry['test']['toolchain'], string> = { node: 'npx', python: 'python3', 'java-maven': 'mvn' };

/** npx must never download a package during verification: the runner comes from the package's own dev install. */
const noInstall = (command: string) => command.replace(/^npx (?!--no-install)/, 'npx --no-install ');

/** Why the test cannot run here, or null. Node runners must already be in the package's node_modules. */
function missingTool(entry: ImplementationEntry, cwd: string): string | null {
  const program = TOOLCHAIN_PROGRAM[entry.test.toolchain];
  if (!programExists(program, cwd)) return `${program} is not installed here`;
  const runner = /^npx (?:--no-install )?([\w@./-]+)/.exec(entry.test.command)?.[1];
  if (entry.test.toolchain === 'node' && runner && !existsSync(join(PACKAGE_ROOT, 'node_modules', '.bin', runner))) return `${runner} is not installed in the package (verify from a source checkout with dev dependencies)`;
  return null;
}

/**
 * Runs an implementation's tests and returns the evidence. Python and Java run in a temporary copy so
 * build output never lands in the registry; Node tests run in place with the package's vitest. A
 * missing toolchain is NOT_VERIFIED, never PASS.
 */
export async function verifyImplementation(loaded: LoadedRegistry, id: string, now = () => new Date()): Promise<FoundationEvidence> {
  const item = loaded.registry.loaded(id);
  if (!item || item.entry.kind !== 'Implementation') throw new Error(`${id} is not an implementation in the registry`);
  const entry = item.entry;
  const digest = implementationDigest(item.dir);
  const startedAt = now();
  const environment = { platform: process.platform, arch: process.arch, node: process.version, toolchain: entry.test.toolchain };
  const base = { schemaVersion: 'foundation-evidence/v1' as const, id, version: entry.version, digest, command: entry.test.command, startedAt: startedAt.toISOString(), environment };
  const inPlace = entry.test.toolchain === 'node';
  const cwd = inPlace ? PACKAGE_ROOT : mkdtempSync(join(tmpdir(), 'foundation-verify-'));
  try {
    const missing = missingTool(entry, cwd);
    if (missing) return { ...base, status: 'NOT_VERIFIED', reason: missing, exitCode: null, durationMs: 0, output: '' };
    if (!inPlace) cpSync(item.dir, cwd, { recursive: true });
    const command = inPlace ? `${noInstall(entry.test.command)} ${posix.join('foundations', item.file.replace(/\/foundation\.yaml$/, ''))}` : entry.test.command;
    const outcome = await runCommand(command, { cwd, timeoutMs: VERIFY_TIMEOUT_MS });
    const output = scrubLocalPaths(redactText(outcome.output).text, localPathReplacements(cwd)).split('\n').slice(-OUTPUT_TAIL_LINES).join('\n');
    const durationMs = now().getTime() - startedAt.getTime();
    if (outcome.interrupted) return { ...base, command, status: 'NOT_VERIFIED', reason: `the test command did not finish (${outcome.interrupted})`, exitCode: null, durationMs, output };
    if (outcome.exitCode === 127 || outcome.exitCode === 9009) return { ...base, command, status: 'NOT_VERIFIED', reason: 'the test program was not found', exitCode: outcome.exitCode, durationMs, output };
    return { ...base, command, status: outcome.exitCode === 0 ? 'PASS' : 'FAIL', reason: outcome.exitCode === 0 ? null : `exit code ${outcome.exitCode}`, exitCode: outcome.exitCode, durationMs, output };
  } finally {
    if (!inPlace) rmSync(cwd, { recursive: true, force: true });
  }
}

export function evidencePath(loaded: LoadedRegistry, id: string): string {
  return join(loaded.root, EVIDENCE_DIR, `${id}.json`);
}

/** Facts about a project for selection. */
export function projectFacts(root: string): FoundationProjectFacts {
  return foundationFacts(root, detectProject(root));
}

export function selectForTask(root: string, task: string, options: { allowUnverified?: boolean; limit?: number; registryRoot?: string } = {}): Selection {
  const loaded = foundationRegistry(options.registryRoot);
  return selectFoundations(loaded.registry, task, projectFacts(root), {
    evidence: (id) => evidenceState(loaded, id),
    ...(options.allowUnverified !== undefined ? { allowUnverified: options.allowUnverified } : {}),
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  });
}

// ---------------------------------------------------------------------------------------------------
// Project lock: adopted standards and applied implementations.

export interface AppliedFile {
  path: string;
  sha256: string;
}

export interface FoundationsLock {
  schemaVersion: 'foundations-lock/v1';
  standards: Array<{ id: string; version: string; adoptedAt: string }>;
  implementations: Array<{ id: string; version: string; license: string; origin: string; source: string; digest: string; target: string; appliedAt: string; files: AppliedFile[] }>;
}

const emptyLock = (): FoundationsLock => ({ schemaVersion: 'foundations-lock/v1', standards: [], implementations: [] });

export function readFoundationsLock(root: string): FoundationsLock {
  const raw = readProjectFile(root, FOUNDATIONS_LOCK)?.toString('utf8');
  if (!raw) return emptyLock();
  const value = JSON.parse(raw) as FoundationsLock;
  if (value.schemaVersion !== 'foundations-lock/v1' || !Array.isArray(value.standards) || !Array.isArray(value.implementations)) throw new Error(`${FOUNDATIONS_LOCK} is not a foundations lock (foundations-lock/v1)`);
  return value;
}

const lockText = (lock: FoundationsLock) => `${JSON.stringify(lock, null, 2)}\n`;
const sha256 = (content: string | Buffer) => `sha256:${createHash('sha256').update(content).digest('hex')}`;

/** Records standards the project follows. Their checks run in `foundation check` and `gate.foundation-standards`. */
export function adoptStandards(root: string, ids: readonly string[], now = new Date()): { adopted: string[]; already: string[] } {
  const { registry } = foundationRegistry();
  const lock = readFoundationsLock(root);
  const adopted: string[] = [];
  const already: string[] = [];
  for (const id of ids) {
    const entry = registry.get(id);
    if (entry?.kind !== 'Standard') throw new Error(`${id} is not a standard in the registry`);
    // Adopting a standard adopts what it extends: its checks assume them.
    for (const standard of registry.standardChain(id)) {
      if (lock.standards.some((item) => item.id === standard.id)) {
        if (standard.id === id) already.push(id);
        continue;
      }
      lock.standards.push({ id: standard.id, version: standard.version, adoptedAt: now.toISOString() });
      adopted.push(standard.id);
    }
  }
  lock.standards.sort((a, b) => a.id.localeCompare(b.id));
  if (adopted.length) runTransaction(root, newTransactionId(root, now), 'foundation-adopt', [{ path: FOUNDATIONS_LOCK, content: lockText(lock) }], now);
  return { adopted, already };
}

export interface ApplyPlan {
  id: string;
  order: string[];
  writes: Array<{ path: string; from: string; action: 'create' | 'same' }>;
  conflicts: string[];
  refusals: string[];
  cautions: string[];
}

const targetPath = (target: string, file: string) => posix.normalize(posix.join(target, file)).replace(/^\.\//, '');

/**
 * What `foundation apply` would write. It refuses when the implementation has no passing evidence for
 * its current files, when a license is not allowed, when the stack does not fit, or when a file
 * already exists with other content. Nothing in the applied code runs during apply.
 */
export function planApply(root: string, id: string, options: { target?: string; allowUnverified?: boolean; force?: boolean } = {}): ApplyPlan {
  const loaded = foundationRegistry();
  const { registry } = loaded;
  const entry = registry.get(id);
  if (entry?.kind !== 'Implementation') throw new Error(`${id} is not an implementation in the registry`);
  const { order, missing } = registry.resolveDependencies(id);
  const plan: ApplyPlan = { id, order, writes: [], conflicts: [], refusals: missing.map((dependency) => `dependency ${dependency} is not in the registry`), cautions: [] };
  const facts = projectFacts(root);
  for (const current of order) {
    const implementation = registry.get(current);
    if (implementation?.kind !== 'Implementation') continue;
    const state = evidenceState(loaded, current);
    if (state !== 'pass') (options.allowUnverified ? plan.cautions : plan.refusals).push(`${current}: no passing test evidence for its current files (${state})`);
    for (const license of [implementation.license, ...implementation.dependencies.runtime.map((dependency) => dependency.license)]) {
      const decision = licenseDecision(license);
      if (decision.decision === 'deny') plan.refusals.push(`${current}: ${decision.reason}`);
      else if (decision.decision === 'review') plan.cautions.push(`${current}: ${decision.reason}`);
    }
    if (implementation.lifecycle === 'deprecated') plan.refusals.push(`${current} is deprecated: ${implementation.deprecation?.reason}`);
    const fit = checkCompatibility(implementation, facts);
    if (!fit.compatible) (options.force ? plan.cautions : plan.refusals).push(`${current} does not fit this project: ${fit.problems.join('; ')}`);
    if (fit.unverified.length) plan.cautions.push(...fit.unverified.map((note) => `${current}: ${note}`));
    const target = current === id && options.target ? options.target : implementation.target;
    const dir = registry.loaded(current)!.dir;
    for (const file of implementation.files) {
      const path = targetPath(target, file);
      if (path.startsWith('..') || posix.isAbsolute(path)) {
        plan.refusals.push(`${path} is outside the project`);
        continue;
      }
      const content = readFileSync(join(dir, file));
      const existing = readProjectFile(root, path);
      if (existing === null) plan.writes.push({ path, from: `${current}/${file}`, action: 'create' });
      else if (existing.equals(content)) plan.writes.push({ path, from: `${current}/${file}`, action: 'same' });
      else plan.conflicts.push(path);
    }
  }
  return plan;
}

/** Applies a plan with no refusal and no conflict, and adopts the standards it depends on, as one journaled transaction (rollback undoes it). */
export function applyFoundation(root: string, plan: ApplyPlan, now = new Date()): { transactionId: string; written: string[] } {
  if (plan.refusals.length || plan.conflicts.length) throw new Error(`apply refused: ${[...plan.refusals, ...plan.conflicts.map((path) => `${path} exists with other content`)].join('; ')}`);
  const { registry, root: registryRoot } = foundationRegistry();
  const lock = readFoundationsLock(root);
  const changes: FileChange[] = [];
  for (const current of plan.order) {
    const entry = registry.get(current);
    // Standards an implementation depends on are adopted with it, so `foundation check` covers them.
    if (entry?.kind === 'Standard') {
      for (const standard of registry.standardChain(current)) if (!lock.standards.some((item) => item.id === standard.id)) lock.standards.push({ id: standard.id, version: standard.version, adoptedAt: now.toISOString() });
      continue;
    }
    if (entry?.kind !== 'Implementation') continue;
    const dir = registry.loaded(current)!.dir;
    const files: AppliedFile[] = [];
    for (const write of plan.writes.filter((item) => item.from.startsWith(`${current}/`))) {
      const content = readFileSync(join(dir, write.from.slice(current.length + 1)), 'utf8');
      files.push({ path: write.path, sha256: sha256(content) });
      if (write.action === 'create') changes.push({ path: write.path, content });
    }
    const evidence = readEvidence(registryRoot, current);
    lock.implementations = lock.implementations.filter((item) => item.id !== current);
    lock.implementations.push({ id: current, version: entry.version, license: entry.license, origin: entry.provenance.origin, source: entry.provenance.source, digest: evidence?.digest ?? implementationDigest(dir), target: files[0] ? posix.dirname(files[0].path) : entry.target, appliedAt: now.toISOString(), files });
  }
  lock.implementations.sort((a, b) => a.id.localeCompare(b.id));
  lock.standards.sort((a, b) => a.id.localeCompare(b.id));
  changes.push({ path: FOUNDATIONS_LOCK, content: lockText(lock) });
  const journal = runTransaction(root, newTransactionId(root, now), 'foundation-apply', changes, now);
  return { transactionId: journal.id, written: changes.map((change) => change.path) };
}

/** Upgrade, replace or remove advice for what the project applied. */
export function projectUpgrades(root: string): UpgradeAdvice[] {
  return upgradeAdvice(foundationRegistry().registry, readFoundationsLock(root).implementations, compareVersions);
}

export interface StandardsCheck {
  standards: string[];
  results: CheckResult[];
  status: 'PASS' | 'FAIL' | 'NOT_VERIFIED';
  counts: Record<'PASS' | 'FAIL' | 'NOT_VERIFIED', number>;
}

/** Runs the machine checks of the given standards, or of those the project adopted, on the project as it is now. */
export function checkStandards(root: string, ids?: readonly string[]): StandardsCheck {
  const { registry } = foundationRegistry();
  const wanted = ids?.length ? [...ids] : readFoundationsLock(root).standards.map((item) => item.id);
  const standards: StandardEntry[] = [];
  for (const id of wanted) {
    const entry = registry.get(id);
    if (entry?.kind !== 'Standard') throw new Error(`${id} is not a standard in the registry`);
    standards.push(entry);
  }
  if (!standards.length) return { standards: [], results: [], status: 'NOT_VERIFIED', counts: { PASS: 0, FAIL: 0, NOT_VERIFIED: 0 } };
  const { index } = refreshRepoIndex(root);
  const graph = graphOf(root, index);
  const imports = [...graph.files.values()].flatMap((file) => file.imports.map((to) => ({ from: file.path, to })));
  const view = { files: index.paths, imports, read: (path: string) => readProjectFile(root, path)?.toString('utf8') ?? null };
  const results = standards.flatMap((standard) => runStandardChecks(standard, view));
  return { standards: standards.map((standard) => standard.id), results, ...summarizeChecks(results) };
}

/** Changes to applied files since apply: edited (digest differs) or missing. Edits are allowed but must be visible. */
export interface Drift {
  id: string;
  path: string;
  state: 'edited' | 'missing';
}

export function appliedDrift(root: string): Drift[] {
  const drift: Drift[] = [];
  for (const item of readFoundationsLock(root).implementations) {
    for (const file of item.files) {
      const content = readProjectFile(root, file.path);
      if (content === null) drift.push({ id: item.id, path: file.path, state: 'missing' });
      else if (sha256(content) !== file.sha256) drift.push({ id: item.id, path: file.path, state: 'edited' });
    }
  }
  return drift;
}

/**
 * The foundation gates' view of a project. Evidence counts only for the code that was applied: when the
 * lock's digest differs from the registry's current source, the applied code was never verified as is.
 */
export const foundationSource: FoundationSource = {
  checkAdopted: (root) => checkStandards(root),
  applied: (root) => {
    const loaded = foundationRegistry();
    const drift = appliedDrift(root);
    return readFoundationsLock(root).implementations.map((item) => {
      const present = loaded.registry.loaded(item.id);
      const state = present ? evidenceState(loaded, item.id) : 'missing';
      const evidence = present && state === 'pass' && implementationDigest(present.dir) !== item.digest ? 'stale' : state;
      return { id: item.id, version: item.version, license: item.license, inRegistry: Boolean(present), evidence, drift: drift.filter((entry) => entry.id === item.id).map(({ path, state: change }) => ({ path, state: change })) };
    });
  },
};

export const entryLocation = (loaded: LoadedRegistry, entry: FoundationEntry) => resolve(loaded.registry.loaded(entry.id)!.dir);
