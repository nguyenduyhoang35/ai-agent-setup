import { matchesAnyGlob } from '../../shared/glob';
import type { StandardCheck, StandardEntry } from './model';

export type CheckStatus = 'PASS' | 'FAIL' | 'NOT_VERIFIED';

export interface CheckFinding {
  file: string;
  line?: number;
  message: string;
}

export interface CheckResult {
  standard: string;
  check: string;
  title: string;
  type: StandardCheck['type'];
  severity: 'error' | 'warning';
  status: CheckStatus;
  reason: string;
  findings: CheckFinding[];
}

/** What the checks read: the project's files, its resolved import edges, and file text on demand. */
export interface ProjectView {
  files: readonly string[];
  imports: ReadonlyArray<{ from: string; to: string }>;
  read: (path: string) => string | null;
}

const MAX_FINDINGS = 50;
const MAX_FILE_BYTES = 512 * 1024;

function layerOf(path: string, layers: Record<string, string[]>): string | null {
  for (const [name, globs] of Object.entries(layers)) if (matchesAnyGlob(path, globs)) return name;
  return null;
}

function boundary(check: Extract<StandardCheck, { type: 'boundary' }>, view: ProjectView): Omit<CheckResult, 'standard' | 'check' | 'title' | 'type' | 'severity'> {
  const present = new Set(view.files.map((file) => layerOf(file, check.layers)).filter((layer): layer is string => layer !== null));
  if (present.size < 2) return { status: 'NOT_VERIFIED', reason: `the project has files in ${present.size} of the ${Object.keys(check.layers).length} declared layers; nothing to compare`, findings: [] };
  const findings: CheckFinding[] = [];
  let compared = 0;
  for (const { from, to } of view.imports) {
    const source = layerOf(from, check.layers);
    const target = layerOf(to, check.layers);
    if (!source || !target || source === target) continue;
    compared += 1;
    if (!(check.allow[source] ?? []).includes(target)) findings.push({ file: from, message: `${source} imports ${target} (${to})` });
  }
  if (findings.length) return { status: 'FAIL', reason: `${findings.length} import(s) cross a boundary the standard does not allow`, findings: findings.slice(0, MAX_FINDINGS) };
  return { status: 'PASS', reason: `${compared} import(s) between layers ${[...present].sort().join(', ')}, all allowed`, findings: [] };
}

function forbiddenPattern(check: Extract<StandardCheck, { type: 'forbidden-pattern' }>, view: ProjectView): Omit<CheckResult, 'standard' | 'check' | 'title' | 'type' | 'severity'> {
  const pattern = new RegExp(check.pattern);
  const files = view.files.filter((file) => matchesAnyGlob(file, check.files) && !matchesAnyGlob(file, check.exclude ?? []));
  if (!files.length) return { status: 'NOT_VERIFIED', reason: `no file matches ${check.files.join(', ')}`, findings: [] };
  const findings: CheckFinding[] = [];
  for (const file of files) {
    const text = view.read(file);
    if (text === null || text.length > MAX_FILE_BYTES) continue;
    text.split('\n').forEach((line, index) => {
      if (pattern.test(line)) findings.push({ file, line: index + 1, message: line.trim().slice(0, 160) });
    });
  }
  if (findings.length) return { status: 'FAIL', reason: `${findings.length} line(s) match a forbidden pattern in ${files.length} file(s)`, findings: findings.slice(0, MAX_FINDINGS) };
  return { status: 'PASS', reason: `${files.length} file(s) read, no line matches`, findings: [] };
}

function requiredFile(check: Extract<StandardCheck, { type: 'required-file' }>, view: ProjectView): Omit<CheckResult, 'standard' | 'check' | 'title' | 'type' | 'severity'> {
  const found = view.files.find((file) => matchesAnyGlob(file, check.anyOf));
  return found ? { status: 'PASS', reason: `${found} exists`, findings: [] } : { status: 'FAIL', reason: `none of ${check.anyOf.join(', ')} exists`, findings: [] };
}

/** Runs the machine checks of a standard. Manual checks are NOT_VERIFIED: a reviewer decides them. */
export function runStandardChecks(standard: StandardEntry, view: ProjectView): CheckResult[] {
  return standard.checks.map((check) => {
    const head = { standard: standard.id, check: check.id, title: check.title, type: check.type, severity: check.severity ?? 'error' } as const;
    switch (check.type) {
      case 'boundary':
        return { ...head, ...boundary(check, view) };
      case 'forbidden-pattern':
        return { ...head, ...forbiddenPattern(check, view) };
      case 'required-file':
        return { ...head, ...requiredFile(check, view) };
      case 'manual':
        return { ...head, status: 'NOT_VERIFIED', reason: 'a reviewer checks this point; no machine result', findings: [] };
    }
  });
}

/**
 * Overall status of check results: FAIL when an error-level check fails; PASS only when every machine
 * check passed; otherwise NOT_VERIFIED. Warnings never fail the result, and manual points never pass it.
 */
export function summarizeChecks(results: readonly CheckResult[]): { status: CheckStatus; counts: Record<CheckStatus, number> } {
  const counts: Record<CheckStatus, number> = { PASS: 0, FAIL: 0, NOT_VERIFIED: 0 };
  for (const result of results) counts[result.status] += 1;
  const failed = results.some((result) => result.status === 'FAIL' && result.severity === 'error');
  const machine = results.filter((result) => result.type !== 'manual');
  if (failed) return { status: 'FAIL', counts };
  if (machine.length && machine.every((result) => result.status === 'PASS' || (result.status === 'FAIL' && result.severity === 'warning'))) return { status: 'PASS', counts };
  return { status: 'NOT_VERIFIED', counts };
}
