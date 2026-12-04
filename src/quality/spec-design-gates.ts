import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkTokens, isCheckedFile, offTokenColors } from '../core/design';
import { combine, requirementsStatus, traceRequirements, type RequirementsTrace, type SpecLock } from '../core/spec';
import { isRefusal, listProjectDirectory, makeProjectDirectories, readProjectFile, writeProjectFile } from '../shared/project-fs';
import { redactText } from '../shared/redact';
import type { EvidenceSink, GateEvidenceItem, GateOutcome } from './engine';
import { programExists, type runCommand } from './execute';
import type { GateDefinition } from './gates';
import { matchFiles, prepareReportDir, REPORT_DIR } from './report-files';
import { FIND_BROWSER, gateEntry, type GateConfig, type ResolvedCommand } from './resolve';
import { mergeTestResults, parseTestResults, TEST_REPORT_FORMATS, type TestResults } from './test-results';

export interface SpecDesignContext {
  root: string;
  config: GateConfig;
  evidence: EvidenceSink;
  exec: typeof runCommand;
  signal?: AbortSignal;
}

export const SPECS_DIR = 'specs';
/** Copies of the locks `spec plan` wrote, where a sandboxed agent cannot write: they are the authority. */
export const LOCK_COPIES_DIR = '.ai-agent-setup/spec-locks';
export const TOKENS_FILE = 'design/tokens.json';
export const DEFAULT_PREVIEW = 'design/preview.html';
/** Widths the page is rendered at: 320 is the WCAG 1.4.10 reflow width. */
export const RENDER_WIDTHS = [320, 768, 1280] as const;

const MAX_FILE_BYTES = 1024 * 1024;
const LISTED = 10;
const list = (items: string[]) => `${items.slice(0, LISTED).join('; ')}${items.length > LISTED ? `; … ${items.length - LISTED} more` : ''}`;
const quote = (value: string) => JSON.stringify(value);

const result = (status: GateOutcome['status'], reason: string | null, command: string | null, evidence: GateEvidenceItem[], exitCode: number | null = null, checksum: string | null = null): GateOutcome => ({ status, reason, command, exitCode, evidence, checksum });

/** A lock as the gate reads it: shape checked, never trusted further than that. */
function asLock(value: unknown, dir: string): SpecLock | null {
  const lock = value as Partial<SpecLock> | null;
  const valid = lock?.schemaVersion === 'spec-lock/v1' && lock.id === dir && typeof lock.specSha256 === 'string' && Array.isArray(lock.requirements) && Array.isArray(lock.tasks);
  return valid ? (lock as SpecLock) : null;
}

/** Chrome or Chromium: CHROME_PATH, then the usual install places and names. */
export function findBrowser(cwd: string): string | null {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : null;
  const files: Record<string, string[]> = {
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
    win32: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'],
  };
  const file = (files[process.platform] ?? []).find((path) => existsSync(path));
  if (file) return file;
  return process.platform === 'win32' ? null : (['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find((name) => programExists(name, cwd)) ?? null);
}

/**
 * Measures horizontal overflow and small text after load and reports it to the frame around it (read
 * with --dump-dom). Headless Chrome windows are at least 500px wide, so narrow widths are an iframe.
 */
const PROBE = `<script>addEventListener('load',function(){var d=document.documentElement,b=document.body,s=0;var o=Math.max(d.scrollWidth,b?b.scrollWidth:0)-d.clientWidth;document.querySelectorAll('p,li,td,th,dd,dt,label,a,button,input,span').forEach(function(e){if(e.getClientRects().length&&parseFloat(getComputedStyle(e).fontSize)<16)s++});parent.postMessage('AAS-PROBE:'+btoa(JSON.stringify({width:d.clientWidth,overflow:o,small:s})),'*')});</script>`;

/** The frame that holds the page at the width being checked and copies the probe's message into its title. */
export function probeFrame(page: string, width: number): string {
  return `<!doctype html><html><head><title>pending</title></head><body style="margin:0"><iframe src="${page}" style="border:0;width:${width}px;height:900px"></iframe><script>addEventListener('message',function(e){if(typeof e.data==='string'&&e.data.indexOf('AAS-PROBE:')===0)document.title=e.data})</script></body></html>`;
}

/** The page with a base URL (so its relative assets load from where it lives) and the probe. */
export function probePage(html: string, baseUrl: string): string {
  const base = `<base href="${baseUrl}">`;
  const withBase = /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, (head) => `${head}${base}`) : `${base}${html}`;
  return /<\/body>/i.test(withBase) ? withBase.replace(/<\/body>/i, `${PROBE}</body>`) : `${withBase}${PROBE}`;
}

export function readProbe(dom: string): { width: number; overflow: number; small: number } | null {
  const encoded = /AAS-PROBE:([A-Za-z0-9+/=]+)/.exec(dom)?.[1];
  if (!encoded) return null;
  try {
    return JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as { width: number; overflow: number; small: number };
  } catch {
    return null;
  }
}

/**
 * Spec Core and Design Core gates (ADR-018/019 drafts), run by the Quality Gate Engine like any other
 * gate: each result rests on something this run executed or read, never on what an agent reported.
 */
export class SpecDesignGates {
  constructor(private readonly ctx: SpecDesignContext) {}

  run(definition: GateDefinition, resolved: ResolvedCommand): Promise<GateOutcome> {
    if (definition.check === 'spec-trace') return this.specTrace(definition, resolved);
    if (definition.check === 'design-system') return this.designSystem(definition, resolved);
    return this.designRender(definition, resolved);
  }

  private async logged(definition: GateDefinition, name: string, command: string, timeoutMs: number) {
    const run = await this.ctx.exec(command, { cwd: this.ctx.root, timeoutMs, ...(this.ctx.signal ? { signal: this.ctx.signal } : {}) });
    const redacted = redactText(run.output);
    const log = this.ctx.evidence.write(definition.id, `${name}.log`, `$ ${redactText(command).text}\n# exit code: ${run.exitCode ?? 'none'}${run.interrupted ? ` (${run.interrupted})` : ''}\n${redacted.text}`);
    const item: GateEvidenceItem = { type: 'artifact', artifact: log.path, checksum: log.checksum, summary: { exitCode: run.exitCode, redactions: redacted.redactions } };
    return { run, item };
  }

  /** Every `specs/<id>/spec.lock.json` with its current spec.md; unreadable locks are named, not skipped. */
  private listing(dir: string): string[] {
    try {
      return listProjectDirectory(this.ctx.root, dir);
    } catch {
      return [];
    }
  }

  private parsedLock(path: string, id: string): { raw: string | null; lock: SpecLock | null } {
    const raw = readProjectFile(this.ctx.root, path)?.toString('utf8') ?? null;
    if (raw === null) return { raw, lock: null };
    try {
      return { raw, lock: asLock(JSON.parse(raw), id) };
    } catch {
      return { raw, lock: null };
    }
  }

  /**
   * Every locked spec. The copy kept under .ai-agent-setup is the authority; a project lock that differs
   * from it, or is gone, is reported (the spec was changed after `spec plan`, for example by an agent).
   */
  private locks(): { locks: Array<{ lock: SpecLock; text: string | null; mismatch: string | null }>; bad: string[] } {
    const locks: Array<{ lock: SpecLock; text: string | null; mismatch: string | null }> = [];
    const bad: string[] = [];
    const copies = this.listing(LOCK_COPIES_DIR).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -'.json'.length));
    const ids = [...new Set([...this.listing(SPECS_DIR), ...copies])].sort();
    for (const id of ids) {
      const projectPath = `${SPECS_DIR}/${id}/spec.lock.json`;
      const copyPath = `${LOCK_COPIES_DIR}/${id}.json`;
      const project = this.parsedLock(projectPath, id);
      const copy = copies.includes(id) ? this.parsedLock(copyPath, id) : null;
      if (copy && !copy.lock) bad.push(copyPath);
      else if (!copy && project.raw !== null && !project.lock) bad.push(projectPath);
      const lock = copy?.lock ?? project.lock;
      if (!lock) continue;
      const mismatch = copy && project.raw !== copy.raw ? `${projectPath} ${project.raw === null ? 'is missing' : 'differs from the copy kept'} in ${LOCK_COPIES_DIR} by spec plan; run spec plan again if the change is intended` : null;
      locks.push({ lock, text: readProjectFile(this.ctx.root, `${SPECS_DIR}/${id}/spec.md`)?.toString('utf8') ?? null, mismatch });
    }
    return { locks, bad };
  }

  /** Requirements of every locked spec, each scenario against the named test in this run's report. */
  private async specTrace(definition: GateDefinition, resolved: ResolvedCommand): Promise<GateOutcome> {
    const command = resolved.command!;
    const { locks, bad } = this.locks();
    if (bad.length) return result('NOT_VERIFIED', `unreadable spec lock(s): ${bad.join(', ')}; run spec plan again`, command, []);
    if (!locks.length) return result('NOT_VERIFIED', `no locked spec (${SPECS_DIR}/<id>/spec.lock.json); write one with spec specify and lock it with spec plan`, command, []);
    if (!resolved.artifact) return result('NOT_VERIFIED', `set gates["${definition.id}"].artifact: the per-test report the command writes (${TEST_REPORT_FORMATS})`, command, []);
    prepareReportDir(this.ctx.root);
    const started = Date.now();
    const { run, item } = await this.logged(definition, 'tests', command, resolved.timeoutMs);
    const evidence = [item];
    if (run.exitCode === null) return result('NOT_VERIFIED', `the test command did not finish (${run.interrupted ?? run.error ?? 'unknown'})`, command, evidence);
    const files = matchFiles(this.ctx.root, resolved.artifact).filter((file) => statSync(file).mtimeMs >= started - 2000);
    if (!files.length) return result('NOT_VERIFIED', `${resolved.artifact} was not written by this run (exit code ${run.exitCode})`, command, evidence, run.exitCode);
    const checkouts = [this.ctx.root, realpathSync(this.ctx.root)];
    const parts = files.map((file) => parseTestResults(readFileSync(file, 'utf8'), checkouts));
    if (!parts.every((part): part is TestResults => part !== null)) return result('NOT_VERIFIED', `${resolved.artifact} is not a report this gate reads (${TEST_REPORT_FORMATS})`, command, evidence, run.exitCode);
    const tests = mergeTestResults(parts);
    const stored = this.ctx.evidence.write(definition.id, 'test-results.json', JSON.stringify(tests));
    evidence.push({ type: 'artifact', artifact: stored.path, checksum: stored.checksum, summary: { format: tests.format, tests: Object.keys(tests.tests).length } });
    const specs: RequirementsTrace[] = locks.map(({ lock, text, mismatch }) => {
      const part = traceRequirements(lock, text, tests.tests);
      return mismatch ? { ...part, stale: true, gaps: [{ type: 'STALE_LOCK' as const, at: lock.id, detail: mismatch }, ...part.gaps] } : part;
    });
    evidence.push({ type: 'review-note', summary: { specs } });
    const status = combine(specs.map(requirementsStatus));
    const scenarios = specs.flatMap((spec) => spec.requirements.flatMap((requirement) => requirement.scenarios));
    const gaps = specs.flatMap((spec) => spec.gaps.map((gap) => `${spec.spec} ${gap.at} ${gap.type}: ${gap.detail}`));
    const proved = scenarios.filter((scenario) => scenario.status === 'PASS').length;
    const reason = `${proved}/${scenarios.length} scenario(s) of ${specs.length} spec(s) proved by passing tests${gaps.length ? `; ${list(gaps)}` : ''}`;
    return result(status, reason, command, evidence, run.exitCode, stored.checksum);
  }

  /** Source files the listing names, skipping large, binary or refused files (counted, not hidden). */
  private sourceFiles(paths: string[]): { files: Array<{ path: string; content: string }>; skipped: string[] } {
    const files: Array<{ path: string; content: string }> = [];
    const skipped: string[] = [];
    for (const path of paths.filter(isCheckedFile)) {
      try {
        const content = readProjectFile(this.ctx.root, path);
        if (content && content.length <= MAX_FILE_BYTES) files.push({ path, content: content.toString('utf8') });
        else if (content) skipped.push(`${path} (over 1 MB)`);
      } catch (error) {
        if (!isRefusal(error)) throw error;
        skipped.push(`${path} (${(error as Error).message})`);
      }
    }
    return { files, skipped };
  }

  /** Tokens (shape, contrast, body size, script support) and source colours against the tokens. */
  private async designSystem(definition: GateDefinition, resolved: ResolvedCommand): Promise<GateOutcome> {
    const command = resolved.command!;
    const raw = readProjectFile(this.ctx.root, TOKENS_FILE);
    if (!raw) return result('NOT_VERIFIED', `no ${TOKENS_FILE}; create it with design init (or write DTCG tokens)`, command, []);
    let tokens: unknown;
    try {
      tokens = JSON.parse(raw.toString('utf8'));
    } catch (error) {
      return result('FAIL', `${TOKENS_FILE} is not valid JSON: ${(error as Error).message}`, command, []);
    }
    const check = checkTokens(tokens);
    const { run, item } = await this.logged(definition, 'files', command, resolved.timeoutMs);
    const evidence = [item];
    if (run.exitCode !== 0) return result('NOT_VERIFIED', `could not list the project files with git (exit code ${run.exitCode ?? 'none'})`, command, evidence, run.exitCode);
    const { files, skipped } = this.sourceFiles(run.output.split('\0').filter(Boolean));
    const offToken = offTokenColors(files, new Set(check.colors.values()));
    const offTokenText = offToken.map((found) => `${found.file}:${found.line} ${found.value}`);
    evidence.push({ type: 'review-note', summary: { tokens: TOKENS_FILE, contrast: check.contrast, problems: check.problems, filesChecked: files.length, skipped, offToken: offTokenText.slice(0, 50), offTokenCount: offToken.length } });
    const problems = [...check.problems, ...(offToken.length ? [`${offToken.length} colour literal(s) not in the tokens: ${list(offTokenText)} (use the token, or mark a deliberate exception with design-tokens:allow)`] : [])];
    if (problems.length) return result('FAIL', problems.join('; '), command, evidence, run.exitCode);
    const lowest = Math.min(...check.contrast.map((pair) => pair.ratio ?? 0));
    return result('PASS', `${check.contrast.length} text/surface pair(s) at least 4.5:1 (lowest ${lowest}:1); ${files.length} source file(s) use only token colours${skipped.length ? `; ${skipped.length} skipped` : ''}`, command, evidence, run.exitCode);
  }

  /** Renders each page in a real browser at three widths: no horizontal overflow, with a screenshot each. */
  private async designRender(definition: GateDefinition, resolved: ResolvedCommand): Promise<GateOutcome> {
    const browser = resolved.command === FIND_BROWSER ? findBrowser(this.ctx.root) : resolved.command;
    if (!browser) return result('NOT_VERIFIED', `no Chrome or Chromium found; set CHROME_PATH, or gates["${definition.id}"].command to the browser executable`, null, []);
    const pages = (gateEntry(definition, this.ctx.config)?.artifact ?? DEFAULT_PREVIEW).split(',').map((page) => page.trim()).filter(Boolean);
    const evidence: GateEvidenceItem[] = [];
    const problems: string[] = [];
    const unmeasured: string[] = [];
    prepareReportDir(this.ctx.root);
    makeProjectDirectories(this.ctx.root, `${REPORT_DIR}/design`);
    const profile = mkdtempSync(join(tmpdir(), 'aas-browser-'));
    try {
      for (const page of pages) {
        const html = readProjectFile(this.ctx.root, page);
        if (!html) {
          unmeasured.push(`${page} not found`);
          continue;
        }
        const baseUrl = `${pathToFileURL(dirname(join(this.ctx.root, page))).href}/`;
        for (const width of RENDER_WIDTHS) {
          const outcome = await this.renderAt(definition, { browser, profile, page, width, html: probePage(html.toString('utf8'), baseUrl), timeoutMs: resolved.timeoutMs });
          evidence.push(...outcome.evidence);
          if (outcome.problem) problems.push(outcome.problem);
          if (outcome.unmeasured) unmeasured.push(outcome.unmeasured);
        }
      }
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
    const command = `${quote(browser)} --headless=new --dump-dom / --screenshot (${RENDER_WIDTHS.join(', ')} px)`;
    if (problems.length) return result('FAIL', problems.join('; '), command, evidence);
    if (unmeasured.length) return result('NOT_VERIFIED', unmeasured.join('; '), command, evidence);
    return result('PASS', `${pages.join(', ')}: no horizontal overflow at ${RENDER_WIDTHS.join(', ')} px; screenshots stored`, command, evidence);
  }

  private async renderAt(definition: GateDefinition, job: { browser: string; profile: string; page: string; width: number; html: string; timeoutMs: number }) {
    const name = `${job.page.replace(/[^a-z0-9]+/gi, '-')}-${job.width}`;
    const wrapper = `${REPORT_DIR}/design/${name}.html`;
    writeProjectFile(this.ctx.root, `${REPORT_DIR}/design/${name}.page.html`, job.html, 'design-render');
    writeProjectFile(this.ctx.root, wrapper, probeFrame(`${name}.page.html`, job.width), 'design-render');
    const url = pathToFileURL(join(this.ctx.root, wrapper)).href;
    const flags = `--headless=new --disable-gpu --no-first-run --no-default-browser-check --hide-scrollbars --allow-file-access-from-files --user-data-dir=${quote(job.profile)} --window-size=${Math.max(job.width, 500)},900 --virtual-time-budget=3000`;
    const dump = await this.logged(definition, `${name}.dom`, `${quote(job.browser)} ${flags} --dump-dom ${quote(url)}`, job.timeoutMs);
    const evidence: GateEvidenceItem[] = [dump.item];
    const probe = dump.run.exitCode === 0 ? readProbe(dump.run.output) : null;
    if (!probe) return { evidence, problem: null, unmeasured: `${job.page} at ${job.width}px: the browser did not run the page (exit code ${dump.run.exitCode ?? 'none'})` };
    const png = `${REPORT_DIR}/design/${name}.png`;
    const shot = await this.ctx.exec(`${quote(job.browser)} ${flags} --screenshot=${quote(join(this.ctx.root, png))} ${quote(url)}`, { cwd: this.ctx.root, timeoutMs: job.timeoutMs, ...(this.ctx.signal ? { signal: this.ctx.signal } : {}) });
    const bytes = shot.exitCode === 0 ? readProjectFile(this.ctx.root, png) : null;
    if (bytes) evidence.push({ type: 'artifact', artifact: png, checksum: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, summary: { page: job.page, ...probe } });
    else evidence.push({ type: 'review-note', summary: { page: job.page, ...probe, screenshot: `not written (exit code ${shot.exitCode ?? 'none'})` } });
    if (probe.width !== job.width) return { evidence, problem: null, unmeasured: `${job.page}: the browser rendered ${probe.width}px wide instead of ${job.width}px` };
    return { evidence, problem: probe.overflow > 0 ? `${job.page} scrolls sideways at ${job.width}px (${probe.overflow}px too wide)` : null, unmeasured: null };
  }
}
