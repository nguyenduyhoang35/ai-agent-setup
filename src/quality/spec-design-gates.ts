import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkTokens, decodePng, diffImages, flattenTokens, isBlocking, isCheckedFile, isScannedFile, offTokenColors, scanSlop, type CritiqueArea, type CritiqueFinding, type Severity } from '../core/design';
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
/** Screenshots a person approved (design baseline); a sandboxed agent can only read them. */
export const BASELINE_DIR = '.ai-agent-setup/design-baseline';
/** Share of pixels that may change before a page counts as visually changed (anti-aliasing, caret). */
export const VISUAL_CHANGE_LIMIT = 0.002;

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
const PROBE = `<script>addEventListener('load',function(){setTimeout(function(){var d=document.documentElement,b=document.body,r={width:d.clientWidth,overflow:Math.max(d.scrollWidth,b?b.scrollWidth:0)-d.clientWidth,small:0,lang:!!d.getAttribute('lang'),issues:{}};function add(k,v){var i=r.issues[k]||(r.issues[k]={n:0,x:[]});i.n++;if(i.x.length<6&&i.x.indexOf(v)<0)i.x.push(v)}function sel(e){var s=e.tagName.toLowerCase();if(e.id)return s+'#'+e.id;var c=typeof e.className==='string'?e.className.trim().split(/\\s+/).slice(0,2).join('.'):'';return (s+(c?'.'+c:'')).slice(0,60)}function rgb(c){var m=String(c).match(/[\\d.]+/g);return m&&m.length>=3?[+m[0],+m[1],+m[2],m[3]===undefined?1:+m[3]]:null}function lum(c){var w=[0.2126,0.7152,0.0722],s=0;for(var i=0;i<3;i++){var v=c[i]/255;s+=w[i]*(v<=0.04045?v/12.92:Math.pow((v+0.055)/1.055,2.4))}return s}function bg(e){for(;e;e=e.parentElement){var s=getComputedStyle(e);if(s.backgroundImage&&s.backgroundImage!=='none')return null;var c=rgb(s.backgroundColor);if(c&&c[3]>0.99)return c;if(c&&c[3]>0.01)return null}return[255,255,255,1]}function shown(e,s){return e.getClientRects().length&&s.visibility!=='hidden'&&parseFloat(s.opacity)>0.05}function own(e){for(var n=e.firstChild;n;n=n.nextSibling)if(n.nodeType===3&&n.nodeValue.trim())return n.nodeValue.trim();return ''}var all=document.body?document.body.getElementsByTagName('*'):[];for(var i=0;i<all.length;i++){var e=all[i],s=getComputedStyle(e);if(!shown(e,s))continue;var t=own(e),fs=parseFloat(s.fontSize),tag=e.tagName;if(t){if(/^(P|LI|TD|TH|DD|DT|LABEL|A|BUTTON|SPAN)$/.test(tag)&&fs<16)r.small++;if(fs<12)add('tiny',sel(e)+' '+fs+'px');var f=rgb(s.color),g=bg(e);if(f&&g){var a=f[3],m=[f[0]*a+g[0]*(1-a),f[1]*a+g[1]*(1-a),f[2]*a+g[2]*(1-a)],l1=lum(m),l2=lum(g),q=(Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05),big=fs>=24||(fs>=18.66&&parseInt(s.fontWeight,10)>=700);if(q<(big?3:4.5))add('contrast',sel(e)+' '+(Math.floor(q*100)/100)+':1')}if(/^(P|LI|DD)$/.test(tag)&&t.length>120&&e.clientWidth/(fs*0.5)>90)add('long',sel(e))}if(/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(tag)||e.getAttribute('role')==='button'){var p=e.parentElement,inline=tag==='A'&&p&&/^(P|LI|TD|DD|SPAN)$/.test(p.tagName);var z=e.getBoundingClientRect();if(!inline&&e.type!=='hidden'&&(z.width<24||z.height<24))add('target',sel(e)+' '+Math.round(z.width)+'x'+Math.round(z.height))}if(tag==='IMG'&&!e.hasAttribute('alt'))add('alt',sel(e)+' '+String(e.getAttribute('src')||'').slice(-40));if(/^(INPUT|SELECT|TEXTAREA)$/.test(tag)&&!/^(hidden|submit|button|reset|image)$/.test(e.type)){var lab=(e.labels&&e.labels.length)||e.getAttribute('aria-label')||e.getAttribute('aria-labelledby')||e.getAttribute('title');if(!lab)add('label',sel(e))}}var hs=document.querySelectorAll('h1,h2,h3,h4,h5,h6'),prev=0;for(var j=0;j<hs.length;j++){var lv=+hs[j].tagName[1];if(prev&&lv>prev+1)add('heading','h'+prev+' → h'+lv+' '+sel(hs[j]));prev=lv}parent.postMessage('AAS-PROBE:'+btoa(unescape(encodeURIComponent(JSON.stringify(r)))),'*')},50)});</script>`;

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

/** What the probe measured on one page at one width. */
export interface ProbeResult {
  width: number;
  overflow: number;
  small: number;
  lang?: boolean;
  /** Issue kind → count and up to six examples (element and value). */
  issues?: Record<string, { n: number; x: string[] }>;
}

export function readProbe(dom: string): ProbeResult | null {
  const encoded = /AAS-PROBE:([A-Za-z0-9+/=]+)/.exec(dom)?.[1];
  if (!encoded) return null;
  try {
    return JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as ProbeResult;
  } catch {
    return null;
  }
}

/** How each probe issue is judged: area, severity, what it means and how to fix it. */
const PROBE_ISSUES: Record<string, { area: CritiqueArea; severity: Severity; detail: string; fix: string }> = {
  contrast: { area: 'accessibility', severity: 'P1', detail: 'rendered text below 4.5:1 (3:1 for large text)', fix: 'use foreground tokens that pass on this surface' },
  alt: { area: 'accessibility', severity: 'P1', detail: 'image without alt', fix: 'add alt text, or alt="" when decorative' },
  label: { area: 'accessibility', severity: 'P1', detail: 'form field without a label', fix: 'add a <label for>, or aria-label when no visible label fits' },
  target: { area: 'accessibility', severity: 'P2', detail: 'control smaller than 24×24 px', fix: 'use size.control-height, or add padding' },
  tiny: { area: 'typography', severity: 'P2', detail: 'text smaller than 12px', fix: 'use the font-size tokens (14px minimum, 16px body)' },
  long: { area: 'typography', severity: 'P3', detail: 'line longer than about 90 characters', fix: 'limit the measure with size.measure-max' },
  heading: { area: 'accessibility', severity: 'P3', detail: 'heading level skipped', fix: 'use the next heading level' },
};

/** Findings of one probe; duplicates across widths are merged by the caller. */
export function probeFindings(page: string, width: number, probe: ProbeResult): CritiqueFinding[] {
  const findings: CritiqueFinding[] = [];
  if (probe.overflow > 0) findings.push({ area: 'responsive', rule: 'render.overflow', severity: 'P1', where: page, detail: `scrolls sideways at ${width}px (${probe.overflow}px too wide)`, fix: 'let content wrap or shrink; tables scroll inside their own container', gate: 'gate.design-render' });
  for (const [kind, issue] of Object.entries(probe.issues ?? {})) {
    const judged = PROBE_ISSUES[kind];
    if (judged) findings.push({ area: judged.area, rule: `render.${kind}`, severity: judged.severity, where: page, detail: `${issue.n}× ${judged.detail}: ${issue.x.join('; ')}`, fix: judged.fix, gate: 'gate.design-render' });
  }
  if (probe.lang === false) findings.push({ area: 'accessibility', rule: 'render.lang', severity: 'P3', where: page, detail: '<html> has no lang attribute', fix: 'set <html lang="…"> so screen readers pronounce the text', gate: 'gate.design-render' });
  return findings;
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
    if (definition.check === 'design-slop') return this.designSlop(definition, resolved);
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
    const findings: CritiqueFinding[] = [
      ...check.problems.map((problem): CritiqueFinding => ({ area: /contrast/.test(problem) ? 'accessibility' : /font|subset|font-size/.test(problem) ? 'typography' : 'consistency', rule: 'tokens', severity: 'P1', where: TOKENS_FILE, detail: problem, fix: 'correct the token value', gate: definition.id })),
      ...offToken.slice(0, 50).map((found): CritiqueFinding => ({ area: 'consistency', rule: 'tokens.only', severity: 'P2', where: `${found.file}:${found.line}`, detail: `colour ${found.value} is not a token`, fix: 'use the token, or mark a deliberate exception with design-tokens:allow', gate: definition.id })),
    ];
    evidence.push({ type: 'review-note', summary: { tokens: TOKENS_FILE, contrast: check.contrast, problems: check.problems, filesChecked: files.length, skipped, offToken: offTokenText.slice(0, 50), offTokenCount: offToken.length, findings, measured: ['accessibility', 'consistency', 'typography'] } });
    const problems = [...check.problems, ...(offToken.length ? [`${offToken.length} colour literal(s) not in the tokens: ${list(offTokenText)} (use the token, or mark a deliberate exception with design-tokens:allow)`] : [])];
    if (problems.length) return result('FAIL', problems.join('; '), command, evidence, run.exitCode);
    const lowest = Math.min(...check.contrast.map((pair) => pair.ratio ?? 0));
    return result('PASS', `${check.contrast.length} text/surface pair(s) at least 4.5:1 (lowest ${lowest}:1); ${files.length} source file(s) use only token colours${skipped.length ? `; ${skipped.length} skipped` : ''}`, command, evidence, run.exitCode);
  }

  /** Generic generated-UI patterns and accessibility barriers in the product's source files. */
  private async designSlop(definition: GateDefinition, resolved: ResolvedCommand): Promise<GateOutcome> {
    const command = resolved.command!;
    const { run, item } = await this.logged(definition, 'files', command, resolved.timeoutMs);
    const evidence = [item];
    if (run.exitCode !== 0) return result('NOT_VERIFIED', `could not list the project files with git (exit code ${run.exitCode ?? 'none'})`, command, evidence, run.exitCode);
    const { files, skipped } = this.sourceFiles(run.output.split('\0').filter(Boolean).filter(isScannedFile));
    const scan = scanSlop(files, { allowedFonts: this.tokenFonts() });
    const blocking = scan.findings.filter(isBlocking);
    const area = (category: string): CritiqueArea => (category === 'slop' ? 'anti-slop' : category === 'accessibility' ? 'accessibility' : /tiny|justified/.test(category) ? 'typography' : 'consistency');
    const findings: CritiqueFinding[] = scan.findings.slice(0, 200).map((found) => ({ area: found.rule.startsWith('quality.') ? area(found.rule) : area(found.category), rule: found.rule, severity: found.severity, where: `${found.file}:${found.line}`, detail: found.excerpt, fix: found.fix, gate: definition.id }));
    const byRule = Object.fromEntries([...new Set(scan.findings.map((found) => found.rule))].map((rule) => [rule, scan.findings.filter((found) => found.rule === rule).length]));
    evidence.push({ type: 'review-note', summary: { filesChecked: scan.filesChecked, skipped, byRule, allowed: scan.allowed.map((found) => `${found.rule} ${found.file}:${found.line}`), findings, measured: ['anti-slop', 'accessibility'] } });
    const text = (items: typeof scan.findings) => list(items.map((found) => `${found.severity} ${found.rule} ${found.file}:${found.line}`));
    if (blocking.length) return result('FAIL', `${blocking.length} blocking finding(s): ${text(blocking)}${scan.findings.length > blocking.length ? `; ${scan.findings.length - blocking.length} advisory` : ''} (fix them, or mark a deliberate exception with design-slop:allow <rule>)`, command, evidence, run.exitCode);
    const advisory = scan.findings.length ? `; ${scan.findings.length} advisory: ${text(scan.findings)}` : '';
    return result('PASS', `${scan.filesChecked} source file(s): no blocking pattern${advisory}${scan.allowed.length ? `; ${scan.allowed.length} marked allowed` : ''}`, command, evidence, run.exitCode);
  }

  /** Font families declared in the tokens: a deliberate choice, so not reported as a default font. */
  private tokenFonts(): Set<string> {
    const raw = readProjectFile(this.ctx.root, TOKENS_FILE);
    if (!raw) return new Set();
    try {
      const families = flattenTokens(JSON.parse(raw.toString('utf8')) as Record<string, unknown>).filter((token) => token.type === 'fontFamily').map((token): unknown => (Array.isArray(token.value) ? (token.value as unknown[])[0] : token.value));
      return new Set(families.filter((family): family is string => typeof family === 'string'));
    } catch {
      return new Set();
    }
  }

  /**
   * Renders each page in a real browser at three widths and measures what a person would see:
   * overflow, contrast of the rendered text, labels, alt text, target and text sizes. Compares each
   * screenshot with the approved baseline when there is one. Screenshots and measurements are evidence.
   */
  private async designRender(definition: GateDefinition, resolved: ResolvedCommand): Promise<GateOutcome> {
    const browser = resolved.command === FIND_BROWSER ? findBrowser(this.ctx.root) : resolved.command;
    if (!browser) return result('NOT_VERIFIED', `no Chrome or Chromium found; set CHROME_PATH, or gates["${definition.id}"].command to the browser executable`, null, []);
    const pages = renderPages(gateEntry(definition, this.ctx.config)?.artifact);
    const evidence: GateEvidenceItem[] = [];
    const found = new Map<string, CritiqueFinding>();
    const unmeasured: string[] = [];
    let compared = 0;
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
          for (const finding of outcome.findings) found.set(`${finding.rule} ${finding.where} ${finding.detail}`, finding);
          if (outcome.unmeasured) unmeasured.push(outcome.unmeasured);
          if (outcome.compared) compared++;
        }
      }
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
    const findings = [...found.values()];
    const measured: CritiqueArea[] = ['responsive', 'accessibility', 'typography', ...(compared ? (['regression'] as const) : [])];
    evidence.push({ type: 'review-note', summary: { pages, widths: RENDER_WIDTHS, findings, measured, baselineCompared: compared } });
    const command = `${quote(browser)} --headless=new --dump-dom / --screenshot (${RENDER_WIDTHS.join(', ')} px)`;
    const blocking = findings.filter(isBlocking);
    if (blocking.length) return result('FAIL', blocking.map((finding) => `${finding.where} ${finding.detail}`).join('; '), command, evidence);
    if (unmeasured.length) return result('NOT_VERIFIED', unmeasured.join('; '), command, evidence);
    const advisory = findings.length ? `; ${findings.length} advisory: ${list(findings.map((finding) => `${finding.rule} ${finding.where}`))}` : '';
    return result('PASS', `${pages.join(', ')}: no horizontal overflow, contrast, label, alt or size problem at ${RENDER_WIDTHS.join(', ')} px; screenshots stored${compared ? `; ${compared} screenshot(s) match the baseline` : ''}${advisory}`, command, evidence);
  }

  private async renderAt(definition: GateDefinition, job: { browser: string; profile: string; page: string; width: number; html: string; timeoutMs: number }) {
    const name = screenshotName(job.page, job.width);
    const wrapper = `${REPORT_DIR}/design/${name}.html`;
    writeProjectFile(this.ctx.root, `${REPORT_DIR}/design/${name}.page.html`, job.html, 'design-render');
    writeProjectFile(this.ctx.root, wrapper, probeFrame(`${name}.page.html`, job.width), 'design-render');
    const url = pathToFileURL(join(this.ctx.root, wrapper)).href;
    const flags = `--headless=new --disable-gpu --no-first-run --no-default-browser-check --hide-scrollbars --allow-file-access-from-files --user-data-dir=${quote(job.profile)} --window-size=${Math.max(job.width, 500)},900 --virtual-time-budget=3000`;
    const dump = await this.logged(definition, `${name}.dom`, `${quote(job.browser)} ${flags} --dump-dom ${quote(url)}`, job.timeoutMs);
    const evidence: GateEvidenceItem[] = [dump.item];
    const probe = dump.run.exitCode === 0 ? readProbe(dump.run.output) : null;
    if (!probe) return { evidence, findings: [], compared: false, unmeasured: `${job.page} at ${job.width}px: the browser did not run the page (exit code ${dump.run.exitCode ?? 'none'})` };
    const png = `${REPORT_DIR}/design/${name}.png`;
    const shot = await this.ctx.exec(`${quote(job.browser)} ${flags} --screenshot=${quote(join(this.ctx.root, png))} ${quote(url)}`, { cwd: this.ctx.root, timeoutMs: job.timeoutMs, ...(this.ctx.signal ? { signal: this.ctx.signal } : {}) });
    const bytes = shot.exitCode === 0 ? readProjectFile(this.ctx.root, png) : null;
    const summary = { page: job.page, width: probe.width, overflow: probe.overflow, small: probe.small, issues: probe.issues ?? {} };
    if (bytes) evidence.push({ type: 'artifact', artifact: png, checksum: sha256(bytes), summary });
    else evidence.push({ type: 'review-note', summary: { ...summary, screenshot: `not written (exit code ${shot.exitCode ?? 'none'})` } });
    if (probe.width !== job.width) return { evidence, findings: [], compared: false, unmeasured: `${job.page}: the browser rendered ${probe.width}px wide instead of ${job.width}px` };
    const findings = probeFindings(job.page, job.width, probe);
    const baseline = this.compareBaseline(name, job, bytes, evidence);
    if (baseline.finding) findings.push(baseline.finding);
    return { evidence, findings, compared: baseline.compared, unmeasured: baseline.unmeasured };
  }

  /** The screenshot against the approved one; no baseline means nothing to compare (not a failure). */
  private compareBaseline(name: string, job: { page: string; width: number }, bytes: Buffer | null, evidence: GateEvidenceItem[]): { compared: boolean; finding: CritiqueFinding | null; unmeasured: string | null } {
    const approved = readProjectFile(this.ctx.root, `${BASELINE_DIR}/${name}.png`);
    if (!approved) return { compared: false, finding: null, unmeasured: null };
    const where = `${job.page} @${job.width}px`;
    const before = decodePng(approved);
    const after = bytes ? decodePng(bytes) : null;
    if (!before || !after) return { compared: false, finding: null, unmeasured: `${where}: cannot compare with the baseline (screenshot missing or not an 8-bit PNG)` };
    const diff = diffImages(before, after);
    evidence.push({ type: 'review-note', summary: { baseline: `${BASELINE_DIR}/${name}.png`, baselineChecksum: sha256(approved), ...diff, limit: VISUAL_CHANGE_LIMIT } });
    if (!diff.sameSize) return { compared: true, unmeasured: null, finding: { area: 'regression', rule: 'render.visual-change', severity: 'P1', where, detail: `page size changed from ${before.width}×${before.height} to ${after.width}×${after.height} since the baseline`, fix: 'fix the change, or have a person approve it with design baseline', gate: 'gate.design-render' } };
    if (diff.ratio <= VISUAL_CHANGE_LIMIT) return { compared: true, finding: null, unmeasured: null };
    const box = diff.box ? ` in ${diff.box.width}×${diff.box.height} at ${diff.box.x},${diff.box.y}` : '';
    return { compared: true, unmeasured: null, finding: { area: 'regression', rule: 'render.visual-change', severity: 'P2', where, detail: `${(diff.ratio * 100).toFixed(2)}% of pixels changed since the baseline${box}`, fix: 'fix the change, or have a person approve it with design baseline', gate: 'gate.design-render' } };
  }
}

const sha256 = (bytes: Buffer) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/** Pages the render gate opens: the gate's artifact setting, or the design preview. */
export function renderPages(artifact: string | undefined): string[] {
  return (artifact ?? DEFAULT_PREVIEW).split(',').map((page) => page.trim()).filter(Boolean);
}

/** File name (without extension) of a page's screenshot at one width, in the report and the baseline. */
export function screenshotName(page: string, width: number): string {
  return `${page.replace(/[^a-z0-9]+/gi, '-')}-${width}`;
}
