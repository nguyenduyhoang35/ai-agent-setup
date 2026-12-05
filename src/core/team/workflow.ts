import { teamRole, type TeamRole } from './roles';

/**
 * Delivery modes as maps over what already runs: catalog workflows (wf.*), toolkit commands and gates.
 * This is not a workflow engine: a plan says who does which stage with which command, and which gates
 * decide that the stage is done. Spec, plan, run and gates execute it.
 */
export const WORKFLOW_MODES = ['greenfield', 'brownfield', 'feature', 'change', 'bugfix', 'refactor', 'perf', 'security'] as const;
export type WorkflowMode = (typeof WORKFLOW_MODES)[number];

export interface Stage {
  id: string;
  title: string;
  roles: string[];
  /** Catalog workflow that guides the stage, when one fits. */
  workflow: string | null;
  /** Toolkit commands the stage runs (`ai-agent-setup <command> …`). */
  commands: string[];
  /** Gates whose result closes the stage; NOT_VERIFIED keeps it open. */
  gates: string[];
  exit: string;
}

export interface ModeDefinition {
  mode: WorkflowMode;
  when: string;
  stages: Stage[];
}

const stage = (id: string, title: string, roles: string[], workflow: string | null, commands: string[], gates: string[], exit: string): Stage => ({ id, title, roles, workflow, commands, gates, exit });

const REVIEW = stage('review', 'Independent review', ['code-reviewer'], 'wf.review', ['foundation status', 'gates run'], ['gate.foundation-provenance'], 'No blocking review note; applied foundation code unchanged or its edits explained');
const VERIFY = (extra: string[] = []) => stage('verify', 'Verify with evidence', ['qa-engineer'], 'wf.test', ['spec verify', 'gates run'], ['gate.build', 'gate.unit-tests', 'gate.lint', 'gate.typecheck', ...extra], 'Every listed gate PASS; NOT_VERIFIED is reported, never counted as done');

export const MODES: readonly ModeDefinition[] = [
  {
    mode: 'greenfield',
    when: 'A new project or service: no code yet.',
    stages: [
      stage('analyse', 'Requirements and scenarios', ['project-manager', 'business-analyst'], 'wf.spec', ['spec new', 'spec check'], ['gate.spec-quality'], 'Spec locked with scenarios for every requirement'),
      stage('design', 'Architecture and standards', ['solution-architect', 'software-architect', 'ui-ux-designer'], null, ['foundation select', 'foundation adopt'], ['gate.spec-contracts'], 'Decisions recorded; standards adopted; contracts parse'),
      stage('scaffold', 'Start from a template', ['software-architect'], null, ['foundation list --kind template', 'create'], [], 'Project created from a registry template, or the reason none fits recorded'),
      stage('plan', 'Plan vertical slices', ['project-manager', 'software-architect'], 'wf.plan', ['plan'], ['gate.spec-tasks'], 'Every task has a role, files and an exit condition'),
      stage('implement', 'Build slices, reusing verified foundation code', ['backend-engineer', 'frontend-engineer', 'fullstack-engineer', 'mobile-engineer'], 'wf.build', ['foundation apply', 'run'], ['gate.foundation-standards'], 'Slices built; adopted standards checked'),
      VERIFY(['gate.license-compliance']),
      REVIEW,
      stage('deliver', 'Release and document', ['devops-engineer', 'technical-writer'], 'wf.deploy', ['gates run', 'report'], ['gate.deployment-readiness', 'gate.documentation'], 'Staging release verified; docs match the code'),
    ],
  },
  {
    mode: 'brownfield',
    when: 'Bringing the foundation to an existing codebase without rewriting it.',
    stages: [
      stage('discover', 'Read the codebase as it is', ['software-architect'], null, ['repo', 'foundation facts', 'foundation check std.coding.dependency-boundaries std.testing std.security'], [], 'Stack, architecture guess and current check results recorded as the baseline'),
      stage('adopt', 'Adopt standards that fit', ['solution-architect', 'software-architect'], null, ['foundation select', 'foundation adopt'], [], 'Adopted standards listed with the checks that already fail as known debt'),
      stage('plan', 'Plan the first improvements', ['project-manager'], 'wf.plan', ['plan'], [], 'Each failing check has a task or a recorded exception'),
      stage('implement', 'Fix in small steps', ['backend-engineer', 'frontend-engineer'], 'wf.build', ['run'], ['gate.no-regression'], 'No test that passed before fails'),
      VERIFY(['gate.foundation-standards']),
      REVIEW,
    ],
  },
  {
    mode: 'feature',
    when: 'A new capability in an existing product.',
    stages: [
      stage('analyse', 'Requirements and scenarios', ['business-analyst'], 'wf.spec', ['spec new', 'spec check'], ['gate.spec-quality'], 'Spec locked'),
      stage('design', 'Design and foundation selection', ['software-architect', 'ui-ux-designer'], null, ['impact', 'foundation select'], ['gate.spec-contracts'], 'Chosen implementations and standards recorded with reasons'),
      stage('plan', 'Plan slices', ['project-manager'], 'wf.plan', ['plan'], ['gate.spec-tasks'], 'Tasks with roles and files'),
      stage('implement', 'Build', ['backend-engineer', 'frontend-engineer'], 'wf.build', ['foundation apply', 'run'], ['gate.foundation-standards'], 'Slices built'),
      VERIFY(['gate.integration-tests', 'gate.spec-trace']),
      REVIEW,
    ],
  },
  {
    mode: 'change',
    when: 'A change to behaviour that a locked spec already describes.',
    stages: [
      stage('propose', 'Write the change against the living spec', ['business-analyst'], 'wf.spec', ['spec change new', 'spec change review'], ['gate.spec-change'], 'Change proposal passes review'),
      stage('impact', 'Measure what the change touches', ['software-architect'], null, ['impact'], [], 'Affected files, contracts and owners listed'),
      stage('implement', 'Apply the change', ['backend-engineer', 'frontend-engineer'], 'wf.build', ['run'], ['gate.contract-compat'], 'No unannounced breaking contract change'),
      VERIFY(['gate.no-regression']),
      REVIEW,
    ],
  },
  {
    mode: 'bugfix',
    when: 'A defect with a reproduction or a report.',
    stages: [
      stage('reproduce', 'Reproduce with a failing test', ['qa-engineer'], 'wf.debug', ['context run'], [], 'A test fails for the reported reason'),
      stage('fix', 'Fix the root cause and sweep for the same defect', ['backend-engineer', 'frontend-engineer'], 'wf.fix-issue', ['impact', 'run'], ['gate.regression-proof'], 'The new test passes and failed before the fix'),
      VERIFY(['gate.no-regression']),
      REVIEW,
    ],
  },
  {
    mode: 'refactor',
    when: 'Structure changes with no behaviour change.',
    stages: [
      stage('baseline', 'Record behaviour and checks before', ['software-architect'], null, ['foundation check', 'gates run'], ['gate.unit-tests'], 'Tests pass and check results recorded before any edit'),
      stage('refactor', 'Change structure in small steps', ['software-architect', 'backend-engineer', 'frontend-engineer'], 'wf.simplify', ['run'], ['gate.no-regression', 'gate.coverage-no-drop'], 'Same tests pass; coverage did not drop'),
      VERIFY(['gate.foundation-standards']),
      REVIEW,
    ],
  },
  {
    mode: 'perf',
    when: 'Something is too slow and must get faster with the same results.',
    stages: [
      stage('measure', 'Measure three runs on realistic data', ['performance-engineer'], null, ['context run'], [], 'Before numbers recorded with data size and environment'),
      stage('diagnose', 'Find the cause', ['performance-engineer', 'database-engineer'], 'wf.debug', ['impact'], [], 'One cause named with evidence (plan, profile or trace)'),
      stage('fix', 'Smallest change that meets the target', ['backend-engineer', 'database-engineer', 'frontend-engineer'], 'wf.build', ['run'], ['gate.no-regression'], 'Results identical to before'),
      stage('remeasure', 'Measure again the same way', ['performance-engineer'], null, ['context run', 'gates run'], ['gate.performance'], 'After numbers meet the target on the same data'),
      REVIEW,
    ],
  },
  {
    mode: 'security',
    when: 'A security review, a reported vulnerability or hardening work.',
    stages: [
      stage('threat-model', 'Model threats for protected actions', ['security-engineer'], null, ['impact', 'repo'], [], 'Protected actions and their denied paths listed'),
      stage('audit', 'Scan code, dependencies, licenses and reused code', ['security-engineer'], 'wf.review', ['gates run', 'foundation status'], ['gate.security-scan', 'gate.dependency-audit', 'gate.license-compliance', 'gate.foundation-provenance'], 'Findings with severity; nothing published before a fix'),
      stage('fix', 'Fix with a denied-path test', ['backend-engineer'], 'wf.fix-issue', ['run'], ['gate.regression-proof'], 'Each fix has a test that failed before it'),
      VERIFY(['gate.foundation-standards']),
      REVIEW,
    ],
  },
];

export function modeDefinition(mode: string): ModeDefinition | undefined {
  return MODES.find((definition) => definition.mode === mode);
}

/** Roles a task brings in on top of the mode's roles: the words that select each, and the stages it joins. */
const TASK_SIGNALS: Array<{ role: string; pattern: RegExp; joins: string[] }> = [
  { role: 'ui-ux-designer', pattern: /\b(screens?|pages?|forms?|ui|ux|layout|dashboard|design)\b|màn hình|giao diện/i, joins: ['design'] },
  { role: 'security-engineer', pattern: /\b(auth\w*|login|permissions?|rbac|roles?|tokens?|secrets?|payment|pii|personal data)\b|phân quyền|bảo mật/i, joins: ['design', 'review'] },
  { role: 'database-engineer', pattern: /\b(database|schema|migrations?|tables?|index(es)?|sql|queries|query)\b|cơ sở dữ liệu/i, joins: ['design', 'diagnose', 'implement', 'fix'] },
  { role: 'performance-engineer', pattern: /\b(slow|latency|performance|timeout|throughput)\b|chậm|hiệu năng/i, joins: ['verify', 'review'] },
  { role: 'mobile-engineer', pattern: /\b(mobile|ios|android|react native|expo)\b/i, joins: ['implement', 'fix'] },
  { role: 'data-engineer', pattern: /\b(etl|pipeline|report(ing)?|metrics?|warehouse)\b|báo cáo|thống kê/i, joins: ['implement'] },
  { role: 'devops-engineer', pattern: /\b(deploy\w*|ci|docker|kubernetes|release)\b|triển khai/i, joins: ['deliver'] },
];

export interface PlannedStage extends Stage {
  roleDetails: TeamRole[];
}

export interface TeamPlan {
  mode: WorkflowMode;
  task: string;
  stages: PlannedStage[];
  /** Roles the task's words added, with the matching words. */
  added: Array<{ role: string; because: string }>;
  /** Every role of the plan; an added role whose stages this mode lacks is still listed. */
  roles: string[];
}

/** A mode's stages for one task: the mode's roles plus those the task needs, without inventing agents. */
export function planTeam(mode: WorkflowMode, task: string): TeamPlan {
  const definition = modeDefinition(mode)!;
  const signals = TASK_SIGNALS.flatMap((signal) => {
    const match = signal.pattern.exec(task);
    return match ? [{ ...signal, because: `"${match[0]}" in the task` }] : [];
  });
  const stages = definition.stages.map((item) => {
    const roles = [...item.roles, ...signals.filter((signal) => signal.joins.includes(item.id) && !item.roles.includes(signal.role)).map((signal) => signal.role)];
    return { ...item, roles, roleDetails: roles.map((id) => teamRole(id)!) };
  });
  const roles = [...new Set([...stages.flatMap((item) => item.roles), ...signals.map((signal) => signal.role)])];
  return { mode, task, stages, added: signals.map(({ role, because }) => ({ role, because })), roles };
}
