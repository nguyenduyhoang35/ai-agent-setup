import { AUDIT_TOOLS } from './audits';
import { GIT_REF } from './base-tree';
import { COVERAGE_ARTIFACTS, NODE_COVERAGE_ARTIFACT, TEST_REPORT_DEFAULTS, type Ecosystem, type GateDefinition } from './gates';
import { REPORT_DIR } from './report-files';

/** gate.design-render's command when no browser is configured: the browser is looked for when the gate runs. */
export const FIND_BROWSER = 'headless-browser';

/** Gates that run the project's tests with a per-test report: they share gate.no-regression's command. */
const TEST_REPORT_CHECKS = new Set(['no-regression', 'regression-proof', 'spec-trace']);

/** What the engine needs to know about the project to find gate commands. */
export interface ProjectFacts {
  ecosystems: Ecosystem[];
  /** npm, pnpm, yarn or bun; null when there is no Node package manager. */
  nodePackageManager: string | null;
  scripts: Record<string, string>;
  /** Relative paths of lockfiles present (package-lock.json, …). */
  lockfiles: string[];
}

/** `.ai-agent-setup/gates.json`: per-gate commands and extra required gates (policy can only add). */
export interface GateEntryConfig {
  command?: string;
  timeoutMs?: number;
  artifact?: string;
  /** Regression gates: the branch or ref the work starts from (default: origin/HEAD, main, master). */
  base?: string;
  /**
   * gate.no-regression: test ids allowed to stop passing (renamed or deleted on purpose); gate.contract-compat:
   * breaking changes a person accepted (`<file>#<rule>@<where>`). `*` is a wildcard.
   */
  allow?: string[];
  /** gate.contract-compat: contract files to compare, besides those the locked specs name. */
  files?: string[];
  /** gate.runtime-journey: the address the journeys run against (and that `command` serves). */
  url?: string;
}

export interface GateConfig {
  gates?: Record<string, GateEntryConfig>;
  required?: string[];
}

export interface ResolvedCommand {
  command: string | null;
  source: 'config' | 'script' | 'default' | 'built-in' | 'none';
  timeoutMs: number;
  /** Regression gates: the per-test report the command writes. */
  artifact?: string;
  /** For `script`: the script's own text in package.json, which is what actually runs. */
  scriptBody?: string;
  /** For `default`: the stack whose default command it is. */
  ecosystem?: Ecosystem;
}

/** The coverage report a resolved coverage command writes (configuration may name another). */
export function coverageArtifact(resolved: ResolvedCommand): string {
  return (resolved.ecosystem && COVERAGE_ARTIFACTS[resolved.ecosystem]) ?? NODE_COVERAGE_ARTIFACT;
}

function scriptCommand(packageManager: string, script: string): string {
  return packageManager === 'yarn' ? `yarn ${script}` : `${packageManager} run ${script}`;
}

/** The regression gates share one test command: gate.regression-proof falls back to gate.no-regression's. */
export function gateEntry(definition: GateDefinition, config: GateConfig): GateEntryConfig | undefined {
  const own = config.gates?.[definition.id];
  if (definition.check === 'regression-proof' || definition.check === 'spec-trace') return { ...config.gates?.['gate.no-regression'], ...own };
  return own;
}

const NODE_REPORT = `${REPORT_DIR}/test-results.json`;

/** Vitest and Jest write a per-test JSON report when asked; other Node runners need a configured command. */
function nodeTestReport(facts: ProjectFacts, timeoutMs: number): ResolvedCommand | null {
  const script = ['test:unit', 'test'].find((name) => facts.scripts[name] !== undefined);
  if (!script || !facts.nodePackageManager) return null;
  const body = facts.scripts[script]!;
  const flags = /\bvitest\b/.test(body) ? `--reporter=json --outputFile=${NODE_REPORT}` : /\bjest\b/.test(body) ? `--json --outputFile=${NODE_REPORT}` : null;
  if (!flags) return null;
  const separator = facts.nodePackageManager === 'npm' ? ' --' : '';
  return { command: `${scriptCommand(facts.nodePackageManager, script)}${separator} ${flags}`, source: 'script', timeoutMs, scriptBody: body, artifact: NODE_REPORT };
}

function testReportCommand(definition: GateDefinition, facts: ProjectFacts, config: GateConfig): ResolvedCommand {
  const configured = gateEntry(definition, config);
  const timeoutMs = configured?.timeoutMs ?? definition.timeoutMs;
  if (configured?.command) return { command: configured.command, source: 'config', timeoutMs, ...(configured.artifact ? { artifact: configured.artifact } : {}) };
  const node = facts.ecosystems.includes('node') ? nodeTestReport(facts, timeoutMs) : null;
  if (node) return node;
  const ecosystem = facts.ecosystems.find((name) => TEST_REPORT_DEFAULTS[name]);
  if (ecosystem) return { ...TEST_REPORT_DEFAULTS[ecosystem]!, source: 'default', timeoutMs, ecosystem };
  return { command: null, source: 'none', timeoutMs };
}

/** Finds the command for a gate: configuration first, then a known script, then a stack default. */
export function resolveCommand(definition: GateDefinition, facts: ProjectFacts, config: GateConfig): ResolvedCommand {
  if (TEST_REPORT_CHECKS.has(definition.check ?? '')) return testReportCommand(definition, facts, config);
  const configured = config.gates?.[definition.id];
  const timeoutMs = configured?.timeoutMs ?? definition.timeoutMs;
  if (configured?.command) return { command: configured.command, source: 'config', timeoutMs };
  const script = facts.nodePackageManager ? definition.scripts.find((name) => facts.scripts[name] !== undefined) : undefined;
  if (script && facts.nodePackageManager) return { command: scriptCommand(facts.nodePackageManager, script), source: 'script', timeoutMs, scriptBody: facts.scripts[script]! };
  if (definition.check === 'secret-scan') return { command: 'git diff HEAD --no-color --unified=0', source: 'built-in', timeoutMs };
  if (definition.check === 'design-system' || definition.check === 'design-slop') return { command: 'git ls-files --cached --others --exclude-standard -z', source: 'built-in', timeoutMs };
  if (definition.check === 'design-render') return { command: FIND_BROWSER, source: 'built-in', timeoutMs };
  if (definition.check === 'dependency-audit') {
    if (facts.lockfiles.includes('package-lock.json')) return { command: 'npm audit --json', source: 'built-in', timeoutMs };
    const tool = AUDIT_TOOLS.find((item) => facts.ecosystems.includes(item.ecosystem));
    if (tool) return { command: tool.command, source: 'built-in', timeoutMs };
  }
  const ecosystem = facts.ecosystems.find((name) => definition.defaults[name]);
  if (ecosystem) return { command: definition.defaults[ecosystem]!, source: 'default', timeoutMs, ecosystem };
  return { command: null, source: 'none', timeoutMs };
}

const NODE_RUNNER_HINTS: Array<[RegExp, string]> = [
  [/\bnode\b.*--test\b/, `node --test --test-reporter=junit --test-reporter-destination=${REPORT_DIR}/junit.xml`],
  [/\bmocha\b/, `npx mocha --reporter xunit --reporter-option output=${REPORT_DIR}/junit.xml`],
];

/** Why a regression gate has no test command, with the exact setting to add. */
function testReportReason(definition: GateDefinition, facts?: ProjectFacts): string {
  const body = facts?.scripts['test:unit'] ?? facts?.scripts.test ?? '';
  const hint = NODE_RUNNER_HINTS.find(([pattern]) => pattern.test(body))?.[1];
  const example = hint ? `{ "command": "${hint}", "artifact": "${REPORT_DIR}/junit.xml" }` : '{ "command": "<test command that writes a report>", "artifact": "<report path>" }';
  return `no test command that writes a per-test report for this stack; set gates["${definition.id}"] = ${example} in .ai-agent-setup/gates.json (formats read: JUnit XML, TRX, Jest/Vitest JSON, RSpec JSON, go test -json, cargo test output, Dart/Flutter JSON)`;
}

/** Why a gate has no command, with the fix. */
export function missingCommandReason(definition: GateDefinition, facts?: ProjectFacts): string {
  if (TEST_REPORT_CHECKS.has(definition.check ?? '')) return testReportReason(definition, facts);
  const scripts = definition.scripts.length ? `add a "${definition.scripts[0]}" script or ` : '';
  if (definition.check === 'dependency-audit') return `no dependency audit for this stack (npm needs package-lock.json; Go: govulncheck, Python: pip-audit, Rust: cargo-audit, Ruby: bundler-audit, PHP: composer audit, .NET: dotnet list package); ${scripts}set gates["${definition.id}"].command in .ai-agent-setup/gates.json`;
  return `no command found; ${scripts}set gates["${definition.id}"].command in .ai-agent-setup/gates.json`;
}

/** Validates the shape of gates.json; returns problems instead of guessing. */
export function validateGateConfig(value: unknown): { config: GateConfig; problems: string[] } {
  const problems: string[] = [];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { config: {}, problems: ['gates.json must be an object'] };
  const raw = value as Record<string, unknown>;
  const config: GateConfig = {};
  for (const key of Object.keys(raw)) if (key !== 'gates' && key !== 'required') problems.push(`unknown key "${key}"`);
  if (raw.required !== undefined) {
    if (Array.isArray(raw.required) && raw.required.every((item) => typeof item === 'string')) config.required = raw.required;
    else problems.push('"required" must be a list of gate ids');
  }
  if (raw.gates !== undefined) {
    if (typeof raw.gates !== 'object' || raw.gates === null) problems.push('"gates" must be an object');
    else {
      config.gates = {};
      for (const [id, entry] of Object.entries(raw.gates as Record<string, unknown>)) {
        const item = (entry ?? {}) as Record<string, unknown>;
        const ok =
          (item.command === undefined || (typeof item.command === 'string' && item.command.trim() !== '')) &&
          (item.timeoutMs === undefined || (Number.isInteger(item.timeoutMs) && (item.timeoutMs as number) > 0)) &&
          (item.artifact === undefined || typeof item.artifact === 'string') &&
          (item.base === undefined || (typeof item.base === 'string' && GIT_REF.test(item.base))) &&
          (item.allow === undefined || (Array.isArray(item.allow) && item.allow.every((entry) => typeof entry === 'string' && entry !== ''))) &&
          (item.files === undefined || (Array.isArray(item.files) && item.files.every((entry) => typeof entry === 'string' && entry !== ''))) &&
          (item.url === undefined || (typeof item.url === 'string' && /^https?:\/\/[^\s]+$/i.test(item.url)));
        if (!ok) problems.push(`gates["${id}"]: command must be a non-empty string, timeoutMs a positive integer, artifact a path, base a git ref, allow a list of ids, files a list of paths, url an http(s) address`);
        else config.gates[id] = item;
      }
    }
  }
  return { config, problems };
}
