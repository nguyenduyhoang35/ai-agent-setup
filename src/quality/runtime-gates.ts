import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { diffGraphql, diffJsonSchema, diffOpenApi, type ContractChange } from '../core/contract';
import { SchemaValidator } from '../registry/schema-validator';
import { listProjectDirectory, makeProjectDirectories, readProjectFile, writeProjectFile } from '../shared/project-fs';
import { safeProjectPath } from '../shared/project-path';
import { redactText } from '../shared/redact';
import { resolveBase } from './base-tree';
import { BrowserSession } from './browser-session';
import type { EvidenceSink, GateEvidenceItem, GateOutcome } from './engine';
import { killTree, type runCommand } from './execute';
import type { GateDefinition } from './gates';
import { missingEnv, runJourney, type Journey, type JourneyResult } from './journey-runner';
import { prepareReportDir, REPORT_DIR } from './report-files';
import type { GateConfig } from './resolve';
import { findBrowser } from './spec-design-gates';
import { lockedSpecs } from './spec-locks';
import { idMatcher } from './test-results';

/**
 * Runtime verification gates (P2, ADR-022 draft): the interface contracts compared with the base
 * commit, and user journeys in a real browser. Built in, opt-in, routed by id.
 */
export const RUNTIME_GATE_IDS = ['gate.contract-compat', 'gate.runtime-journey'] as const;
export const isRuntimeGate = (id: string): boolean => (RUNTIME_GATE_IDS as readonly string[]).includes(id);

/** Journeys a person wrote; a sandboxed agent can read them but not change what it is checked against. */
export const JOURNEYS_DIR = '.ai-agent-setup/journeys';
/** How long a configured server may take to answer. */
export const SERVER_READY_MS = 60_000;

const PACKAGE_ROOT = join(__dirname, '..', '..');
const JOURNEY_SCHEMA = 'urn:ai-agent-setup:contracts:v1:journey';
const LISTED = 10;
const SERVER_LOG_BYTES = 64 * 1024;
const list = (items: string[]) => `${items.slice(0, LISTED).join('; ')}${items.length > LISTED ? `; … ${items.length - LISTED} more` : ''}`;
const sha256 = (content: Buffer | string) => `sha256:${createHash('sha256').update(content).digest('hex')}`;
const result = (status: GateOutcome['status'], reason: string, command: string | null, evidence: GateEvidenceItem[] = [], checksum: string | null = null): GateOutcome => ({ status, reason, command, exitCode: null, evidence, checksum });

export interface RuntimeGatesContext {
  root: string;
  config: GateConfig;
  evidence: EvidenceSink;
  exec: typeof runCommand;
  signal?: AbortSignal;
  /** The browser to drive; found on this machine when not given. */
  browser?: string | null;
  env?: Record<string, string | undefined>;
}

export type ContractFileKind = 'openapi' | 'json-schema' | 'graphql' | 'proto' | 'other';

/** The kind of a contract file named in gates.json, from its extension and content. */
export function contractKind(path: string, content: string): ContractFileKind {
  if (/\.(graphqls?|gql)$/i.test(path)) return 'graphql';
  if (/\.proto$/i.test(path)) return 'proto';
  if (!/\.(json|ya?ml)$/i.test(path)) return 'other';
  try {
    const value = (/\.json$/i.test(path) ? JSON.parse(content) : parseYaml(content)) as Record<string, unknown> | null;
    return value && typeof value === 'object' && (typeof value.openapi === 'string' || typeof value.swagger === 'string') ? 'openapi' : 'json-schema';
  } catch {
    return 'other';
  }
}

/** Changes of one contract file between the base commit and the working tree; null when this kind is not compared. */
export function compareContract(kind: ContractFileKind, path: string, before: string, after: string): ContractChange[] | null {
  const structured = (text: string): unknown => (/\.json$/i.test(path) ? JSON.parse(text) : parseYaml(text));
  if (kind === 'openapi') return diffOpenApi(structured(before), structured(after));
  if (kind === 'json-schema') return diffJsonSchema(structured(before), structured(after));
  if (kind === 'graphql') return diffGraphql(before, after);
  return null;
}

interface ContractRow {
  path: string;
  kind: ContractFileKind;
  status: 'compared' | 'new' | 'removed' | 'unreadable' | 'not-compared';
  detail: string | null;
  breaking: string[];
  accepted: string[];
  warnings: string[];
  additions: number;
}

/** Why a journey failed: its failed step, then the console errors and failed requests. */
function journeyFailure(journey: JourneyResult): string {
  const step = journey.steps.find((item) => item.status === 'FAIL');
  const parts = [step ? `step "${step.step}" failed: ${step.detail}` : '', journey.consoleErrors.length ? `console: ${list(journey.consoleErrors)}` : '', journey.failedRequests.length ? `requests: ${list(journey.failedRequests)}` : ''];
  return `${journey.id}: ${parts.filter(Boolean).join('; ')}`;
}

export class RuntimeGates {
  constructor(private readonly ctx: RuntimeGatesContext) {}

  run(definition: GateDefinition): Promise<GateOutcome> {
    return definition.id === 'gate.contract-compat' ? this.contracts(definition) : this.journeys(definition);
  }

  private entry(definition: GateDefinition) {
    return this.ctx.config.gates?.[definition.id];
  }

  /** Contracts named by locked specs, then by gates.json `files`; each path once. */
  private contractFiles(definition: GateDefinition): Array<{ path: string; kind: ContractFileKind | null }> {
    const named = new Map<string, ContractFileKind | null>();
    for (const spec of lockedSpecs(this.ctx.root).specs) for (const contract of spec.lock.contracts ?? []) named.set(contract.path, contract.kind);
    for (const path of this.entry(definition)?.files ?? []) if (!named.has(path)) named.set(path, null);
    return [...named].map(([path, kind]) => ({ path, kind }));
  }

  private baseVersion(sha: string, path: string): string | null {
    const shown = spawnSync('git', ['show', `${sha}:${path}`], { cwd: this.ctx.root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    return shown.status === 0 ? shown.stdout : null;
  }

  private async contracts(definition: GateDefinition): Promise<GateOutcome> {
    const entry = this.entry(definition);
    const files = this.contractFiles(definition);
    const command = 'built-in: contract compatibility against the base commit';
    if (!files.length) return result('NOT_VERIFIED', `no contract to compare: name it in a locked spec (## Contracts) or in gates["${definition.id}"].files`, command);
    const base = await resolveBase(this.ctx.exec, this.ctx.root, entry?.base);
    if ('error' in base) return result('NOT_VERIFIED', base.error, command);
    const accepted = idMatcher(entry?.allow ?? []);
    const rows: ContractRow[] = files.map(({ path, kind: named }) => {
      const row = (status: ContractRow['status'], kind: ContractFileKind, detail: string | null, changes: ContractChange[] = []): ContractRow => {
        const key = (change: ContractChange) => `${path}#${change.rule}@${change.where}`;
        const breaking = changes.filter((change) => change.severity === 'breaking');
        return {
          path,
          kind,
          status,
          detail,
          breaking: breaking.filter((change) => !accepted(key(change))).map((change) => `${change.where}: ${change.detail} (${change.rule})`),
          accepted: breaking.filter((change) => accepted(key(change))).map(key),
          warnings: changes.filter((change) => change.severity === 'warning').map((change) => `${change.where}: ${change.detail}`),
          additions: changes.filter((change) => change.severity === 'info').length,
        };
      };
      let current: string | null;
      try {
        safeProjectPath(this.ctx.root, path);
        current = readProjectFile(this.ctx.root, path)?.toString('utf8') ?? null;
      } catch (error) {
        return row('unreadable', named ?? 'other', (error as Error).message);
      }
      const before = this.baseVersion(base.sha, path);
      // The kind the contract had at the base decides how a broken current version is read.
      const atBase = before === null ? 'other' : contractKind(path, before);
      const kind = named ?? (atBase !== 'other' ? atBase : contractKind(path, current ?? ''));
      if (current === null) return before === null ? row('unreadable', kind, 'missing here and at the base') : row('removed', kind, 'contract removed', [{ severity: 'breaking', rule: 'contract.removed', where: path, detail: 'the whole contract was removed' }]);
      if (before === null) return row('new', kind, 'no version at the base: nothing to compare');
      try {
        const changes = compareContract(kind, path, before, current);
        return changes === null ? row('not-compared', kind, `${kind} contracts are not compared`) : row('compared', kind, null, changes);
      } catch (error) {
        return row('unreadable', kind, `does not parse: ${(error as Error).message.split('\n')[0]}`);
      }
    });
    const stored = this.ctx.evidence.write(definition.id, 'contracts.json', JSON.stringify({ base: { ref: base.ref, sha: base.sha }, contracts: rows }, null, 2));
    const evidence: GateEvidenceItem[] = [{ type: 'artifact', artifact: stored.path, checksum: stored.checksum, summary: { contracts: rows.length, base: base.sha.slice(0, 12) } }];
    const against = `${base.ref} (${base.sha.slice(0, 12)})`;
    const breaking = rows.flatMap((row) => row.breaking.map((item) => `${row.path} ${item}`));
    const unreadable = rows.filter((row) => row.status === 'unreadable').map((row) => `${row.path}: ${row.detail}`);
    if (breaking.length || unreadable.length) {
      const hint = breaking.length ? `; keep the old behaviour, or have a person accept it in gates["${definition.id}"].allow` : '';
      return result('FAIL', `${[...unreadable, ...breaking.slice(0, LISTED)].join('; ')}${breaking.length > LISTED ? `; … ${breaking.length - LISTED} more` : ''}${hint} (compared with ${against})`, command, evidence, stored.checksum);
    }
    const notCompared = rows.filter((row) => row.status === 'not-compared');
    if (notCompared.length) return result('NOT_VERIFIED', `${notCompared.map((row) => `${row.path}: ${row.detail}`).join('; ')}; remove them from the gate's files or check them another way`, command, evidence, stored.checksum);
    const warnings = rows.flatMap((row) => row.warnings);
    const acceptedCount = rows.reduce((sum, row) => sum + row.accepted.length, 0);
    const compared = rows.filter((row) => row.status === 'compared').length;
    const fresh = rows.length - compared;
    const notes = [warnings.length ? `${warnings.length} warning(s): ${list(warnings)}` : '', acceptedCount ? `${acceptedCount} breaking change(s) accepted in gates.json` : '', fresh ? `${fresh} new contract(s) without a base version` : ''].filter(Boolean);
    return result('PASS', `${compared} contract(s) compared with ${against}: no breaking change${notes.length ? `; ${notes.join('; ')}` : ''}`, command, evidence, stored.checksum);
  }

  /** Valid journeys and the problems of the files that are not. */
  private readJourneys(): { journeys: Journey[]; problems: string[] } {
    const validator = new SchemaValidator(join(PACKAGE_ROOT, 'catalog', 'schemas'));
    const journeys: Journey[] = [];
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const name of listProjectDirectory(this.ctx.root, JOURNEYS_DIR).filter((item) => item.endsWith('.json')).sort()) {
      const path = `${JOURNEYS_DIR}/${name}`;
      let value: unknown;
      try {
        value = JSON.parse(readProjectFile(this.ctx.root, path)?.toString('utf8') ?? '');
      } catch {
        problems.push(`${path}: not valid JSON`);
        continue;
      }
      const check = validator.validate(JOURNEY_SCHEMA, value);
      if (!check.valid) {
        problems.push(`${path}: ${check.errors.slice(0, 3).join('; ')}`);
        continue;
      }
      const journey = value as Journey;
      const badPattern = [...(journey.allowConsole ?? []), ...(journey.allowRequests ?? [])].find((pattern) => {
        try {
          new RegExp(pattern);
          return false;
        } catch {
          return true;
        }
      });
      if (badPattern !== undefined) problems.push(`${path}: allow pattern ${JSON.stringify(badPattern)} is not a regular expression`);
      else if (seen.has(journey.id)) problems.push(`${path}: journey id ${journey.id} is used twice`);
      else {
        seen.add(journey.id);
        journeys.push(journey);
      }
    }
    return { journeys, problems };
  }

  /** `goto` targets: http(s) URLs, paths under the configured url, or project files when no url is configured. */
  private urlResolver(baseUrl: string | undefined): (target: string) => string {
    return (target) => {
      if (/^https?:\/\//i.test(target)) return target;
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) throw new Error(`${target.split(':')[0]}: addresses are not opened; use http(s) or a project file`);
      if (baseUrl) return new URL(target, baseUrl).href;
      const file = safeProjectPath(this.ctx.root, target.replace(/^\/+/, ''));
      if (readProjectFile(this.ctx.root, target.replace(/^\/+/, '')) === null) throw new Error(`${target} is not a file of the project; set gates["gate.runtime-journey"].url to test a server`);
      return pathToFileURL(file).href;
    };
  }

  private async journeys(definition: GateDefinition): Promise<GateOutcome> {
    const entry = this.entry(definition);
    const timeoutMs = entry?.timeoutMs ?? definition.timeoutMs;
    const deadline = Date.now() + timeoutMs;
    const { journeys, problems } = this.readJourneys();
    const command = `built-in: ${journeys.length} journey(s) in a headless browser${entry?.command ? ` against ${entry.url ?? '?'} started with the configured command` : ''}`;
    if (!journeys.length) return result('NOT_VERIFIED', problems.length ? `no valid journey: ${list(problems)}` : `no journey in ${JOURNEYS_DIR}/ (a person writes them: see docs/guides/runtime-verification.md)`, command);
    if (entry?.command && !entry.url) return result('NOT_VERIFIED', `gates["${definition.id}"] starts a server but names no url to wait for`, command);
    const env = this.ctx.env ?? process.env;
    const needs = new Map(journeys.map((journey) => [journey.id, missingEnv(journey, env)]));
    const runnable = journeys.filter((journey) => !needs.get(journey.id)!.length);
    const skipped = journeys.filter((journey) => needs.get(journey.id)!.length).map((journey) => `${journey.id} needs ${needs.get(journey.id)!.join(', ')}`);
    const browser = this.ctx.browser === undefined ? findBrowser(this.ctx.root) : this.ctx.browser;
    if (!browser) return result('NOT_VERIFIED', 'no Chrome or Chromium found; install one or set CHROME_PATH', command);

    const evidence: GateEvidenceItem[] = [];
    const server = entry?.command ? await this.startServer(definition, entry.command, entry.url!, Math.min(SERVER_READY_MS, timeoutMs), evidence) : null;
    if (server && 'outcome' in server) return { ...server.outcome, command, evidence };
    const profile = mkdtempSync(join(tmpdir(), 'ai-agent-setup-journey-'));
    const results: JourneyResult[] = [];
    const errors: string[] = [];
    try {
      const session = BrowserSession.launch(browser, profile);
      try {
        for (const journey of runnable) {
          if (this.ctx.signal?.aborted || Date.now() >= deadline) {
            errors.push(`${journey.id}: not run (${this.ctx.signal?.aborted ? 'cancelled' : `the gate ran out of time after ${timeoutMs} ms`})`);
            continue;
          }
          try {
            results.push(await runJourney(session, journey, { resolveUrl: this.urlResolver(entry?.url), env, deadline, ...(this.ctx.signal ? { signal: this.ctx.signal } : {}) }));
          } catch (error) {
            errors.push(`${journey.id}: the browser could not run it (${(error as Error).message})`);
          }
        }
      } finally {
        await session.close();
      }
    } finally {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      if (server && 'stop' in server) await server.stop();
    }

    evidence.push(...this.storeJourneys(definition, results));
    const failures = results.filter((journey) => journey.status === 'FAIL').map(journeyFailure);
    if (failures.length) return result('FAIL', failures.join(' | '), command, evidence);
    const unverified = [...problems, ...skipped, ...errors];
    if (unverified.length) return result('NOT_VERIFIED', `${list(unverified)}${results.length ? `; ${results.length} other journey(s) passed` : ''}`, command, evidence);
    const steps = results.reduce((sum, journey) => sum + journey.steps.length, 0);
    const allowed = results.reduce((sum, journey) => sum + journey.allowed.length, 0);
    return result('PASS', `${results.length} journey(s), ${steps} step(s) passed in ${browser.split(/[\\/]/).pop()}; no console error, uncaught exception or failed request${allowed ? ` (${allowed} accepted by allow patterns)` : ''}`, command, evidence);
  }

  /** Each journey's summary as evidence, and its screenshots in the report folder. */
  private storeJourneys(definition: GateDefinition, results: JourneyResult[]): GateEvidenceItem[] {
    prepareReportDir(this.ctx.root);
    makeProjectDirectories(this.ctx.root, `${REPORT_DIR}/journeys`);
    return results.flatMap((journey) => {
      const shots = journey.screenshots.map(({ name, png }) => {
        const artifact = `${REPORT_DIR}/journeys/${journey.id}-${name}.png`;
        writeProjectFile(this.ctx.root, artifact, png, 'runtime-journey');
        return { artifact, checksum: sha256(png) };
      });
      const { screenshots: _images, ...summary } = journey;
      const stored = this.ctx.evidence.write(definition.id, `${journey.id}.json`, JSON.stringify({ ...summary, screenshots: shots }, null, 2));
      const counts = { journey: journey.id, status: journey.status, steps: journey.steps.length, consoleErrors: journey.consoleErrors.length, failedRequests: journey.failedRequests.length };
      return [{ type: 'artifact' as const, artifact: stored.path, checksum: stored.checksum, summary: counts }, ...shots.map((shot) => ({ type: 'artifact' as const, ...shot, summary: { journey: journey.id } }))];
    });
  }

  /** Starts the configured server and waits until the url answers; refuses when something already answers there. */
  private async startServer(definition: GateDefinition, command: string, url: string, readyMs: number, evidence: GateEvidenceItem[]): Promise<{ stop: () => Promise<void> } | { outcome: GateOutcome }> {
    const answers = async () => {
      try {
        await fetch(url, { signal: AbortSignal.timeout(2_000), redirect: 'manual' });
        return true;
      } catch {
        return false;
      }
    };
    if (await answers()) return { outcome: result('NOT_VERIFIED', `something already answers at ${url} before the server was started; stop it, or use another port, so the journey tests this code`, command) };
    const child = spawn(command, { cwd: this.ctx.root, shell: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    const collect = (chunk: Buffer) => void (log.length < SERVER_LOG_BYTES && (log += chunk.toString('utf8')));
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    let exit = null as string | null;
    const exited = new Promise<void>((resolve) => child.on('exit', (code, signal) => ((exit = signal ?? `exit code ${code}`), resolve())));
    child.on('error', (error) => void (exit = error.message));
    const keepLog = () => {
      const stored = this.ctx.evidence.write(definition.id, 'server.log', `$ ${redactText(command).text}\n${redactText(log).text}`);
      evidence.push({ type: 'artifact', artifact: stored.path, checksum: stored.checksum, summary: { server: url, exit } });
    };
    const stop = async () => {
      if (exit === null && child.pid !== undefined) {
        killTree(child.pid, 'SIGTERM');
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3_000))]);
        if (exit === null) killTree(child.pid, 'SIGKILL');
      }
      keepLog();
    };
    const end = Date.now() + readyMs;
    while (Date.now() < end && exit === null && !this.ctx.signal?.aborted) {
      if (await answers()) return { stop };
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const stoppedBy = exit;
    await stop();
    if (stoppedBy !== null) return { outcome: result('FAIL', `the server stopped before it answered at ${url} (${stoppedBy}); see server.log`, command) };
    return { outcome: result('NOT_VERIFIED', this.ctx.signal?.aborted ? 'cancelled' : `the server did not answer at ${url} within ${readyMs} ms`, command) };
  }
}
