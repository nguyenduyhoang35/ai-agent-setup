import type { Spec, SpecTask } from './model';

/**
 * Roles that work on or review a spec. Each maps to an agent of the bundled catalog (catalog/agents),
 * so no new agent is invented. A role is selected only when the spec gives a reason for it.
 */
export interface Role {
  id: string;
  name: string;
  /** Catalog agent that plays the role. */
  agent: string;
  responsibility: string;
  inputs: string[];
  outputs: string[];
  /** What a reviewer checks in the role's output. */
  criteria: string[];
}

export const ROLES: readonly Role[] = [
  { id: 'analyst', name: 'Product manager / business analyst', agent: 'agent.analyst', responsibility: 'Owns the requirements: actors, scope, acceptance scenarios, open questions and assumptions.', inputs: ['request', 'constitution', 'stakeholder answers'], outputs: ['spec.md requirements and scenarios', 'questions and assumptions'], criteria: ['Every requirement has a Given/When/Then scenario', 'Out of scope is stated', 'No open question changes the outcome'] },
  { id: 'architect', name: 'Solution architect', agent: 'agent.architect', responsibility: 'Decides the structure: components, contracts, data, non-functional targets, and records decisions.', inputs: ['spec.md', 'project discovery', 'impact report'], outputs: ['decisions (D-xxx, ADR)', 'contracts (C-xxx)', 'risks with rollback'], criteria: ['Each decision names the alternative rejected', 'NFRs have numbers', 'Contracts exist as files'] },
  { id: 'ux', name: 'UX/UI designer', agent: 'agent.designer', responsibility: 'Designs journeys, screens, states and interactions for UI requirements.', inputs: ['UI requirements (screens, states, roles)', 'design/tokens.json'], outputs: ['screen and state list per requirement', 'design gates configured'], criteria: ['Loading, empty and error states exist', 'Roles see only what they may use', 'Design gates pass'] },
  { id: 'security', name: 'Security engineer', agent: 'agent.security-auditor', responsibility: 'Threats, permissions and data protection of the change.', inputs: ['spec.md', 'impact report', 'roles and permissions'], outputs: ['security NFRs and scenarios', 'review notes'], criteria: ['Every protected action has a denied scenario', 'Secrets and personal data are not logged'] },
  { id: 'backend', name: 'Backend engineer', agent: 'agent.backend', responsibility: 'Implements services, APIs and data changes.', inputs: ['task context package', 'contracts'], outputs: ['code and tests named by the scenarios'], criteria: ['Named tests pass', 'Contracts unchanged unless a delta says so'] },
  { id: 'frontend', name: 'Frontend engineer', agent: 'agent.frontend', responsibility: 'Implements screens and client logic.', inputs: ['task context package', 'design tokens', 'UI states'], outputs: ['components and tests'], criteria: ['Every UI state is reachable', 'Design gates pass'] },
  { id: 'qa', name: 'QA engineer', agent: 'agent.qa', responsibility: 'Turns scenarios into tests and checks that each test proves its scenario.', inputs: ['scenarios', 'test report'], outputs: ['tests bound to SC ids', 'regression checks'], criteria: ['Each scenario names a test', 'Failure paths are tested'] },
  { id: 'devops', name: 'DevOps engineer', agent: 'agent.operator', responsibility: 'Deployment, migration, configuration and rollback.', inputs: ['risks', 'migration plan'], outputs: ['migration and rollback steps', 'pipeline changes'], criteria: ['Rollback tested or written for every risky task'] },
  { id: 'reviewer', name: 'Technical reviewer', agent: 'agent.reviewer', responsibility: 'Independent review of the diff against the spec before delivery.', inputs: ['diff', 'trace'], outputs: ['review notes'], criteria: ['The diff does only what the tasks say', 'Tests were not weakened to pass'] },
];

export type Complexity = 'low' | 'medium' | 'high';

export interface RoleSelection {
  role: Role;
  reasons: string[];
}

const UI_WORDS = /\b(screens?|pages?|forms?|buttons?|dialogs?|modals?|ui|ux|views?|dashboards?|layouts?)\b|màn hình|giao diện|biểu mẫu|\bnút\b/i;
const UI_FILES = /\.(tsx|jsx|vue|svelte|astro|html|css|scss)$|(^|\/)(components|pages|views|screens|app)\//i;
const SECURITY_WORDS = /\b(auth\w*|login|password|permissions?|roles?|tokens?|secrets?|encrypt\w*|personal data|pii|gdpr|payment|audit)\b|phân quyền|đăng nhập|mật khẩu|bảo mật|mã hóa/i;
const BACKEND_WORDS = /\b(api|endpoints?|database|db|tables?|queries|query|migrations?|services?|jobs?|queues?|webhooks?|server)\b|cơ sở dữ liệu|bảng dữ liệu/i;
const BACKEND_FILES = /\.(sql|java|kt|go|py|rb|php|cs|rs)$|(^|\/)(api|server|services?|repositories?|db|migrations?|routes?|controllers?)\//i;
const OPS_WORDS = /\b(deploy\w*|ci|cd|pipelines?|docker|kubernetes|k8s|infrastructure|migrations?|rollouts?|backups?|environments?)\b|triển khai/i;
const OPS_FILES = /(^|\/)(\.github|\.gitlab-ci|docker|deploy|infra|k8s|helm|terraform)|Dockerfile|\.ya?ml$/i;
const ARCHITECTURE_WORDS = /\b(scal\w*|throughput|latency|availability|architecture|integrat\w*|contracts?|events?|microservices?)\b|kiến trúc|tích hợp/i;

/** Complexity from what the spec says, not from a guess at effort. */
export function specComplexity(spec: Spec): Complexity {
  const nfr = spec.requirements.filter((requirement) => requirement.kind === 'non-functional').length;
  const risks = spec.risks?.length ?? 0;
  if (spec.tasks.length >= 8 || spec.requirements.length >= 8 || risks >= 3 || (nfr >= 2 && spec.tasks.length >= 4)) return 'high';
  if (spec.tasks.length >= 4 || spec.requirements.length >= 3 || nfr > 0 || risks > 0) return 'medium';
  return 'low';
}

const text = (spec: Spec) => [spec.request, ...spec.requirements.flatMap((requirement) => [requirement.text, ...requirement.scenarios.map((scenario) => scenario.text)]), ...spec.tasks.map((task) => task.text)].join('\n');
const files = (tasks: SpecTask[]) => tasks.flatMap((task) => task.files);

export const isUiRequirement = (requirement: Spec['requirements'][number]): boolean => Boolean(requirement.ui) || UI_WORDS.test(requirement.text);
export const isUiTask = (task: SpecTask): boolean => UI_WORDS.test(task.text) || task.files.some((file) => UI_FILES.test(file));

/** Roles the spec needs, each with the evidence that selected it. */
export function selectRoles(spec: Spec): { complexity: Complexity; roles: RoleSelection[] } {
  const complexity = specComplexity(spec);
  const all = text(spec);
  const paths = files(spec.tasks);
  const reasons = new Map<string, string[]>();
  const add = (id: string, reason: string) => reasons.set(id, [...(reasons.get(id) ?? []), reason]);
  const open = spec.questions.filter((question) => !question.answer).length;
  if (open) add('analyst', `${open} open question(s)`);
  if (complexity !== 'low') add('analyst', `${complexity} complexity: requirements need an owner`);
  if (complexity === 'high') add('architect', 'high complexity');
  if ((spec.contracts?.length ?? 0) > 0) add('architect', 'contracts to keep consistent');
  if ((spec.decisions?.length ?? 0) > 0) add('architect', 'decisions to record');
  if (ARCHITECTURE_WORDS.test(all)) add('architect', `"${ARCHITECTURE_WORDS.exec(all)![0]}" in the spec`);
  if (spec.requirements.some(isUiRequirement)) add('ux', 'requirements with a user interface');
  if (SECURITY_WORDS.test(all)) add('security', `"${SECURITY_WORDS.exec(all)![0]}" in the spec`);
  if (spec.requirements.some((requirement) => requirement.ui?.roles.length)) add('security', 'screens restricted to roles');
  if (BACKEND_WORDS.test(all)) add('backend', `"${BACKEND_WORDS.exec(all)![0]}" in the spec`);
  if (paths.some((path) => BACKEND_FILES.test(path))) add('backend', 'tasks change server or data files');
  if (spec.tasks.some(isUiTask)) add('frontend', 'tasks change UI files or screens');
  const untested = spec.requirements.flatMap((requirement) => requirement.scenarios).filter((scenario) => !scenario.test).length;
  if (untested) add('qa', `${untested} scenario(s) without a test`);
  if (complexity !== 'low') add('qa', `${complexity} complexity: regression to check`);
  if (OPS_WORDS.test(all) || paths.some((path) => OPS_FILES.test(path))) add('devops', 'deployment, migration or pipeline work');
  if (complexity !== 'low' || (spec.risks?.length ?? 0) > 0) add('reviewer', 'independent review before delivery');
  const roles = ROLES.filter((role) => reasons.has(role.id)).map((role) => ({ role, reasons: reasons.get(role.id)! }));
  return { complexity, roles };
}

/** The role best placed to do a task (frontend, backend or devops), from its text and files. */
export function roleOfTask(task: SpecTask): Role | null {
  if (isUiTask(task)) return ROLES.find((role) => role.id === 'frontend')!;
  if (task.files.some((path) => OPS_FILES.test(path)) || OPS_WORDS.test(task.text)) return ROLES.find((role) => role.id === 'devops')!;
  if (task.files.some((path) => BACKEND_FILES.test(path)) || BACKEND_WORDS.test(task.text)) return ROLES.find((role) => role.id === 'backend')!;
  return null;
}
