import { ACTOR, clarifyingGaps, FAILURE, VAGUE } from './clarify';
import { orderTasks } from './lock';
import type { Effort, Readiness, Requirement, RequirementKind, Spec, SpecProblem, SpecTask } from './model';
import { isUiRequirement, isUiTask, roleOfTask, selectRoles, type Complexity } from './roles';

/**
 * Requirement and planning intelligence: deterministic checks of what a spec says and leaves out,
 * and the plan facts that follow from its tasks. Nothing here guesses effort or invents content; a
 * value that cannot be derived is reported as unknown.
 */
export interface ReadinessCheck {
  id: string;
  label: string;
  weight: number;
  /** null = not applicable to this spec (excluded from the score). */
  ok: boolean | null;
  detail: string;
}

export interface KindSuggestion {
  id: string;
  declared: RequirementKind;
  suggested: RequirementKind;
  reason: string;
}

export interface SpecAnalysis {
  spec: string;
  /** 0–100: weighted share of the applicable checks that pass. */
  score: number;
  readiness: Readiness;
  checks: ReadinessCheck[];
  /** The failed checks, as things to add. */
  missing: string[];
  /** Contradictions, infeasible or unmeasurable statements, misclassified requirements, UI and risk gaps. */
  findings: SpecProblem[];
  kinds: KindSuggestion[];
  /** Questions that still change the outcome (the spec does not already answer them). */
  questions: string[];
  complexity: Complexity;
  roles: Array<{ id: string; agent: string; reasons: string[] }>;
}

const warning = (code: string, at: string, message: string): SpecProblem => ({ severity: 'warning', code, at, message });

const NFR_PATTERNS: Array<[string, RegExp]> = [
  ['performance', /\b(with)?in \d+(\.\d+)?\s*(ms|milliseconds?|s|seconds?)\b|\b(latency|throughput|p9[59]|response time|concurrent|load time)\b|trong (vòng )?\d+\s*(giây|ms)/i],
  ['availability', /\b(uptime|availability|failover|disaster recovery|rpo|rto|backups?)\b|sao lưu|khả dụng/i],
  ['security', /\b(encrypt\w*|tls|https only|password policy|brute.?force|rate.?limit\w*|audit log|xss|csrf|injection)\b|mã hóa|bảo mật/i],
  ['accessibility', /\b(wcag|screen readers?|accessib\w*|keyboard only|contrast ratio)\b|khả năng tiếp cận/i],
  ['scalability', /\b(scal\w+ to|\d[\d,.]*\s*(concurrent )?(users|requests|records|rows) (per|at|in))\b/i],
  ['compliance', /\b(gdpr|hipaa|pci|retention|compliance|regulation)\b|nghị định|thông tư|lưu trữ \d+ năm/i],
];
const INFEASIBLE = /\b100\s*%\s*(uptime|availability|accura\w+)|\bzero (downtime|latency|bugs|errors)\b|\bnever (fails?|goes down|loses)\b|\binstant(ly|aneous)?\b|\b0\s*ms\b|không bao giờ lỗi/i;
const MODAL = /\b(must|shall|should|will|can|may|is|are|be|do|does|did)\b|phải|được|sẽ/gi;
const NEGATION = /\b(not|never|no|cannot|can't|won't|mustn't)\b|không|chưa|cấm/i;
const NEGATION_ALL = /\b(not|never|no|cannot|can't|won't|mustn't)\b|không|chưa|cấm/gi;
const NUMBER = /\d+(?:[.,]\d+)?/g;
const HAS_NUMBER = /\d/;
const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'with', 'by', 'at', 'is', 'are', 'be', 'it', 'its', 'as', 'that', 'this', 'from', 'when', 'then', 'given', 'và', 'của', 'cho', 'các', 'là', 'có', 'một', 'những', 'trong', 'khi', 'thì']);
const API_WORDS = /\b(api|endpoints?|webhooks?|rest|graphql|grpc|events?|schemas?|payloads?)\b/i;
const RISKY_TEXT = /\b(migrat\w*|schema change|drop|delete|remove data|payment|auth\w*|permission\w*|deploy\w*|backfill)\b|xóa|di chuyển dữ liệu|phân quyền/i;
const RISKY_FILE = /(^|\/)(migrations?|db|schema|auth|security|payments?|infra|deploy)(\/|\.|$)|\.sql$|Dockerfile/i;
const UI_STATES_ERROR = /error|fail|lỗi/i;
const UI_STATES_EMPTY = /empty|loading|no data|trống|đang tải/i;

const significant = (text: string): string[] => text.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1 && !STOP.has(word));
/** Light stemming so "exports" and "does not export" compare equal. */
const stem = (word: string): string => (word.length > 3 ? word.replace(/(?:es|s)$/, '') : word);
const core = (text: string): string => text.normalize('NFC').toLowerCase().replace(MODAL, ' ').replace(NEGATION_ALL, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem).join(' ');

/** Two statements that say the same thing, one negated; the same statement with different numbers; a requirement inside out of scope. */
export function contradictions(spec: Spec): SpecProblem[] {
  const found: SpecProblem[] = [];
  const reqs = spec.requirements;
  for (let i = 0; i < reqs.length; i++) {
    for (let j = i + 1; j < reqs.length; j++) {
      const [a, b] = [reqs[i]!, reqs[j]!];
      if (core(a.text) === core(b.text) && core(a.text) !== '' && NEGATION.test(a.text) !== NEGATION.test(b.text)) {
        found.push(warning('W_SPEC_CONTRADICTION', `${a.id}, ${b.id}`, `${a.id} and ${b.id} say the same thing, one of them negated`));
        continue;
      }
      const [na, nb] = [a.text.match(NUMBER)?.join(' ') ?? '', b.text.match(NUMBER)?.join(' ') ?? ''];
      if (na && nb && na !== nb && core(a.text).replace(NUMBER, '#') === core(b.text).replace(NUMBER, '#')) found.push(warning('W_SPEC_CONTRADICTION', `${a.id}, ${b.id}`, `${a.id} and ${b.id} give different numbers for the same thing (${na} vs ${nb})`));
    }
  }
  for (const item of spec.outOfScope) {
    const words = significant(item);
    if (words.length < 2) continue;
    for (const requirement of reqs) {
      const have = new Set(significant(requirement.text));
      if (words.every((word) => have.has(word))) found.push(warning('W_SPEC_CONTRADICTION', requirement.id, `${requirement.id} asks for "${item}", which is listed out of scope`));
    }
  }
  return found;
}

/** Suggested kind of each requirement: NFR patterns (performance, availability, security, …). */
export function classifyRequirement(requirement: Requirement): { kind: RequirementKind; category: string | null } {
  const category = NFR_PATTERNS.find(([, pattern]) => pattern.test(requirement.text))?.[0] ?? null;
  return { kind: category ? 'non-functional' : 'functional', category };
}

const kindOf = (requirement: Requirement): RequirementKind => requirement.kind ?? 'functional';
const scenarioIds = (requirement: Requirement) => requirement.scenarios.map((scenario) => scenario.id);

/** Requirement ids a task delivers (a scenario id counts for its requirement). */
export function requirementsOfTask(spec: Pick<Spec, 'requirements'>, task: SpecTask): string[] {
  return spec.requirements.filter((requirement) => task.covers.includes(requirement.id) || scenarioIds(requirement).some((id) => task.covers.includes(id))).map((requirement) => requirement.id);
}

/** Acceptance scenarios a task must make pass: the scenarios it names, or all of a requirement it names. */
export function acceptanceOfTask(spec: Pick<Spec, 'requirements'>, task: SpecTask): string[] {
  return spec.requirements.flatMap((requirement) => (task.covers.includes(requirement.id) ? scenarioIds(requirement) : scenarioIds(requirement).filter((id) => task.covers.includes(id))));
}

export const isRiskyTask = (task: SpecTask): boolean => RISKY_TEXT.test(task.text) || task.files.some((file) => RISKY_FILE.test(file));

function hasRollback(spec: Spec, task: SpecTask): boolean {
  if (task.rollback) return true;
  const risks = new Map((spec.risks ?? []).map((risk) => [risk.id, risk]));
  return (task.risk ?? []).some((id) => Boolean(risks.get(id)?.rollback));
}

const API_FILE = /(^|\/)(api|routes?|controllers?|endpoints?|graphql|proto)(\/|\.)/i;

/** Requirements that describe an interface, and tasks that build one (by their text or files). */
function interfaceWork(spec: Spec): string[] {
  return [...spec.requirements.filter((item) => API_WORDS.test(item.text)).map((item) => item.id), ...spec.tasks.filter((task) => API_WORDS.test(task.text) || task.files.some((file) => API_FILE.test(file))).map((task) => task.id)];
}

function findings(spec: Spec): SpecProblem[] {
  const found = contradictions(spec);
  for (const requirement of spec.requirements) {
    if (INFEASIBLE.test(requirement.text)) found.push(warning('W_SPEC_INFEASIBLE', requirement.id, `${requirement.id} promises "${INFEASIBLE.exec(requirement.text)![0]}", which no system can prove; give a measurable target`));
    if (VAGUE.test(requirement.text) && !HAS_NUMBER.test(requirement.text)) found.push(warning('W_SPEC_VAGUE', requirement.id, `${requirement.id} says "${VAGUE.exec(requirement.text)![0]}" without a number or reference to check it against`));
    const suggested = classifyRequirement(requirement);
    if (kindOf(requirement) === 'functional' && suggested.kind === 'non-functional' && requirement.id.startsWith('FR-')) found.push(warning('W_SPEC_KIND', requirement.id, `${requirement.id} reads as a ${suggested.category} requirement; consider NFR-…`));
    if (isUiRequirement(requirement)) {
      const states = requirement.ui?.states.join(' ') ?? '';
      if (!UI_STATES_ERROR.test(states) || !UI_STATES_EMPTY.test(states)) found.push(warning('W_SPEC_UI_STATES', requirement.id, `${requirement.id} has a user interface; list its states (loading or empty, and error) with "  - States: …"`));
      if (!requirement.ui?.roles.length) found.push(warning('W_SPEC_UI_ROLES', requirement.id, `${requirement.id} has a user interface; name who may use it with "  - Roles: …"`));
    }
  }
  const uiRequirements = new Set(spec.requirements.filter(isUiRequirement).map((requirement) => requirement.id));
  for (const task of spec.tasks) {
    const ui = isUiTask(task) || requirementsOfTask(spec, task).some((id) => uiRequirements.has(id));
    if (ui && !task.gates.some((gate) => gate.startsWith('gate.design-'))) found.push(warning('W_SPEC_UI_NO_DESIGN_GATE', task.id, `${task.id} changes a user interface but names no design gate (gate.design-system, gate.design-render)`));
    if (isRiskyTask(task) && !hasRollback(spec, task)) found.push(warning('W_SPEC_NO_ROLLBACK', task.id, `${task.id} touches data, auth, payment or deployment but has no rollback (Rollback: … or a risk with one)`));
  }
  for (const note of (spec.assumptions ?? []).filter((item) => !item.confirmed)) found.push(warning('W_SPEC_ASSUMPTION_OPEN', note.id, `${note.id} is not confirmed; it counts as an open question until "  - Confirmed: <who>"`));
  if (!spec.contracts?.length) for (const item of interfaceWork(spec)) found.push(warning('W_SPEC_NO_CONTRACT', item, `${item} describes or builds an interface but the spec names no contract file (## Contracts: - C-001: openapi <path>)`));
  return found;
}

/** Gaps of the request that the spec has not answered elsewhere. */
function openQuestions(spec: Spec): string[] {
  const allText = [spec.request, ...spec.requirements.map((requirement) => requirement.text), ...spec.requirements.flatMap((requirement) => requirement.scenarios.map((scenario) => scenario.text))].join('\n');
  const answered = new Set<string>();
  if (spec.outOfScope.length || spec.scope?.length) answered.add('boundary');
  if (ACTOR.test(allText) || spec.requirements.some((requirement) => requirement.ui?.roles.length)) answered.add('actor');
  if (spec.requirements.some((requirement) => requirement.scenarios.some((scenario) => FAILURE.test(scenario.text)))) answered.add('failure');
  if (spec.requirements.some((requirement) => kindOf(requirement) === 'non-functional' && /\d/.test(requirement.text))) answered.add('volume');
  if (!spec.requirements.some((requirement) => VAGUE.test(requirement.text))) answered.add('measurable');
  if (spec.requirements.some((requirement) => requirement.scenarios.length)) answered.add('reproduction');
  const gaps = clarifyingGaps(spec.request).filter((gap) => !answered.has(gap.id)).map((gap) => gap.question);
  return [...spec.questions.filter((question) => !question.answer).map((question) => `${question.id}: ${question.text}`), ...gaps];
}

/** Readiness of a spec before planning, with each check and the reason it failed. */
export function analyzeSpec(spec: Spec, errors: SpecProblem[] = []): SpecAnalysis {
  const scenarios = spec.requirements.flatMap((requirement) => requirement.scenarios);
  const covered = new Set(spec.tasks.flatMap((task) => task.covers));
  const allText = [spec.request, ...spec.requirements.map((requirement) => requirement.text)].join('\n');
  const found = findings(spec);
  const has = (code: string) => found.some((finding) => finding.code === code);
  const apiWork = interfaceWork(spec);
  const uiRequirements = spec.requirements.filter(isUiRequirement);
  const risky = spec.tasks.filter(isRiskyTask);
  const check = (id: string, label: string, weight: number, ok: boolean | null, detail: string): ReadinessCheck => ({ id, label, weight, ok, detail });
  const checks: ReadinessCheck[] = [
    check('requirements', 'Requirements stated', 10, spec.requirements.length > 0, `${spec.requirements.length} requirement(s)`),
    check('scenarios', 'Every requirement has an acceptance scenario', 10, spec.requirements.length > 0 && spec.requirements.every((requirement) => requirement.scenarios.length > 0), `${spec.requirements.filter((requirement) => requirement.scenarios.length === 0).map((requirement) => requirement.id).join(', ') || 'all'} ${spec.requirements.every((requirement) => requirement.scenarios.length > 0) ? 'have scenarios' : 'without a scenario'}`),
    check('tests', 'Every scenario names the test that proves it', 10, scenarios.length > 0 && scenarios.every((scenario) => scenario.test), `${scenarios.filter((scenario) => !scenario.test).length} scenario(s) without a test`),
    check('failure-path', 'A failure or invalid-input scenario', 8, scenarios.some((scenario) => FAILURE.test(scenario.text)), scenarios.some((scenario) => FAILURE.test(scenario.text)) ? 'present' : 'no scenario covers an error, invalid input or denial'),
    check('actor', 'Who uses it is named', 6, ACTOR.test(allText) || uiRequirements.some((requirement) => requirement.ui?.roles.length), ACTOR.test(allText) ? 'named' : 'no user or role named'),
    check('nfr', 'Non-functional requirements stated', 6, spec.requirements.some((requirement) => kindOf(requirement) === 'non-functional'), `${spec.requirements.filter((requirement) => kindOf(requirement) === 'non-functional').length} NFR(s)`),
    check('measurable', 'Requirements are measurable', 8, !has('W_SPEC_VAGUE') && !has('W_SPEC_INFEASIBLE'), has('W_SPEC_VAGUE') || has('W_SPEC_INFEASIBLE') ? 'vague or infeasible wording' : 'no vague wording'),
    check('boundary', 'Scope boundary (out of scope) stated', 6, spec.outOfScope.length > 0, `${spec.outOfScope.length} out-of-scope item(s)`),
    check('questions', 'No open question', 10, spec.questions.every((question) => question.answer), `${spec.questions.filter((question) => !question.answer).length} open`),
    check('assumptions', 'Assumptions are confirmed', 4, spec.assumptions?.length ? spec.assumptions.every((note) => note.confirmed) : null, spec.assumptions?.length ? `${spec.assumptions.filter((note) => !note.confirmed).map((note) => note.id).join(', ') || 'all'} ${spec.assumptions.every((note) => note.confirmed) ? 'confirmed' : 'unconfirmed'}` : 'no assumption'),
    check('consistent', 'No contradiction', 10, !has('W_SPEC_CONTRADICTION'), has('W_SPEC_CONTRADICTION') ? 'contradictions found' : 'none found'),
    check('coverage', 'Tasks cover every scenario', 6, spec.tasks.length > 0 && scenarios.every((scenario) => covered.has(scenario.id) || spec.requirements.some((requirement) => covered.has(requirement.id) && requirement.scenarios.includes(scenario))), spec.tasks.length ? 'checked' : 'no task'),
    check('files', 'Every task names the files it changes', 4, spec.tasks.length > 0 ? spec.tasks.every((task) => task.files.length > 0) : null, `${spec.tasks.filter((task) => task.files.length === 0).map((task) => task.id).join(', ') || 'all name files'}`),
    check('rollback', 'Risky tasks have a rollback', 6, risky.length ? !has('W_SPEC_NO_ROLLBACK') : null, risky.length ? `${risky.length} risky task(s)` : 'no risky task'),
    check('contracts', 'Interfaces have a contract file', 5, apiWork.length ? (spec.contracts?.length ?? 0) > 0 : null, apiWork.length ? `${apiWork.join(', ')} describe or build an interface` : 'no interface requirement or task'),
    check('ui', 'UI requirements list states and roles', 5, uiRequirements.length ? !has('W_SPEC_UI_STATES') && !has('W_SPEC_UI_ROLES') && !has('W_SPEC_UI_NO_DESIGN_GATE') : null, uiRequirements.length ? `${uiRequirements.length} UI requirement(s)` : 'no UI requirement'),
  ];
  const applicable = checks.filter((item) => item.ok !== null);
  const total = applicable.reduce((sum, item) => sum + item.weight, 0);
  const score = Math.round((100 * applicable.filter((item) => item.ok).reduce((sum, item) => sum + item.weight, 0)) / Math.max(1, total));
  const readiness: Readiness = errors.some((problem) => problem.severity === 'error') ? 'not-ready' : score >= 80 && !has('W_SPEC_CONTRADICTION') ? 'ready' : 'needs-work';
  const kinds = spec.requirements.flatMap((requirement) => {
    const suggested = classifyRequirement(requirement);
    return suggested.kind !== kindOf(requirement) ? [{ id: requirement.id, declared: kindOf(requirement), suggested: suggested.kind, reason: suggested.category ?? 'no non-functional pattern' }] : [];
  });
  const selection = selectRoles(spec);
  return {
    spec: spec.id,
    score,
    readiness,
    checks,
    missing: applicable.filter((item) => !item.ok).map((item) => `${item.label}: ${item.detail}`),
    findings: found,
    kinds,
    questions: openQuestions(spec),
    complexity: selection.complexity,
    roles: selection.roles.map((item) => ({ id: item.role.id, agent: item.role.agent, reasons: item.reasons })),
  };
}

const EFFORT: Record<Effort, number> = { S: 1, M: 2, L: 3 };

export interface PlannedTask {
  id: string;
  text: string;
  requirements: string[];
  acceptance: string[];
  after: string[];
  /** 0 = can start now; tasks of the same wave can run in parallel. */
  wave: number;
  effort: Effort | null;
  risk: { risky: boolean; declared: string[]; rollback: string | null };
  role: string | null;
  agent: string | null;
  gates: string[];
}

export interface WorkPackage {
  id: string;
  requirement: string;
  tasks: string[];
}

export interface WorkPlan {
  spec: string;
  tasks: PlannedTask[];
  packages: WorkPackage[];
  waves: string[][];
  /** Longest dependency chain: weighted by effort only when every task on the graph has one. */
  criticalPath: { tasks: string[]; length: number; weighted: boolean };
  cycle: string[];
}

/** Work packages, waves, critical path and per-task acceptance, risk and role, from the spec's tasks. */
export function planWork(spec: Spec): WorkPlan {
  const { ordered, cycle } = orderTasks(spec.tasks);
  const wave = new Map<string, number>();
  for (const task of ordered) wave.set(task.id, Math.max(-1, ...task.after.filter((id) => wave.has(id)).map((id) => wave.get(id)!)) + 1);
  const weighted = spec.tasks.length > 0 && spec.tasks.every((task) => task.effort);
  const weight = (task: SpecTask) => (weighted ? EFFORT[task.effort!] : 1);
  const best = new Map<string, { length: number; path: string[] }>();
  for (const task of ordered) {
    const previous = task.after.map((id) => best.get(id)).filter((item): item is { length: number; path: string[] } => item !== undefined).sort((a, b) => b.length - a.length)[0];
    best.set(task.id, { length: (previous?.length ?? 0) + weight(task), path: [...(previous?.path ?? []), task.id] });
  }
  const longest = [...best.values()].sort((a, b) => b.length - a.length || a.path.join().localeCompare(b.path.join()))[0] ?? { length: 0, path: [] };
  const tasks: PlannedTask[] = ordered.map((task) => {
    const role = roleOfTask(task);
    return {
      id: task.id,
      text: task.text,
      requirements: requirementsOfTask(spec, task),
      acceptance: acceptanceOfTask(spec, task),
      after: task.after,
      wave: wave.get(task.id) ?? 0,
      effort: task.effort ?? null,
      risk: { risky: isRiskyTask(task), declared: task.risk ?? [], rollback: task.rollback ?? (spec.risks ?? []).find((risk) => task.risk?.includes(risk.id) && risk.rollback)?.rollback ?? null },
      role: role?.id ?? null,
      agent: task.agent ?? role?.agent ?? null,
      gates: task.gates,
    };
  });
  const packages = new Map<string, WorkPackage>();
  for (const task of tasks) {
    for (const requirement of task.requirements.length ? task.requirements : ['unlinked']) {
      const item = packages.get(requirement) ?? { id: `WP-${requirement}`, requirement, tasks: [] };
      item.tasks.push(task.id);
      packages.set(requirement, item);
    }
  }
  const waves: string[][] = [];
  for (const task of tasks) (waves[task.wave] ??= []).push(task.id);
  return { spec: spec.id, tasks, packages: [...packages.values()], waves, criticalPath: { tasks: longest.path, length: longest.length, weighted }, cycle };
}
