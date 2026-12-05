import { planTeam, TEAM_ROLES, teamRole, type TeamPlan, type WorkflowMode } from '../core/team';
import type { Candidate, Selection } from '../core/foundation';
import { foundationRegistry, selectForTask } from './foundation';

/** Which implementations a role receives: by the implementation's id prefix (impl.<area>.…). */
const AREAS_BY_ROLE: Record<string, string[]> = {
  'frontend-engineer': ['frontend'],
  'mobile-engineer': ['frontend'],
  'backend-engineer': ['backend'],
  'database-engineer': ['backend'],
  'data-engineer': ['backend'],
  'fullstack-engineer': ['frontend', 'backend'],
  'software-architect': ['frontend', 'backend'],
  'security-engineer': ['backend', 'frontend'],
  'code-reviewer': ['frontend', 'backend'],
};

export interface RoleBrief {
  role: string;
  agent: string;
  /** Standards the role follows: its own plus the task's, those the registry has. */
  standards: string[];
  /** Verified implementations selected for the task that are in the role's area. */
  implementations: Array<Pick<Candidate, 'id' | 'version' | 'score' | 'cautions'>>;
}

export interface TeamPlanReport extends TeamPlan {
  foundation: Pick<Selection, 'recommended' | 'standards' | 'rejected'>;
  briefs: RoleBrief[];
}

const area = (id: string) => id.split('.')[1] ?? '';

/**
 * The foundation one role works from for a task. A role without an area (analyst, designer, QA…) gets
 * its own standards only; an engineering role also gets the task's standards and the verified
 * implementations of its area. No role: everything the selection recommends.
 */
export function foundationForRole(roleId: string | undefined, selection: Selection, known: (id: string) => boolean): Omit<RoleBrief, 'role' | 'agent'> {
  const role = roleId ? teamRole(roleId) : undefined;
  if (roleId && !role) throw new Error(`unknown role "${roleId}"; roles: ${TEAM_ROLES.map((item) => item.id).join(', ')}`);
  const areas = role ? (AREAS_BY_ROLE[role.id] ?? []) : null;
  const taskStandards = !areas || areas.length ? selection.standards.map((candidate) => candidate.id) : [];
  return {
    standards: [...new Set([...(role?.standards ?? []), ...taskStandards])].filter(known),
    implementations: selection.recommended
      .filter((candidate) => candidate.kind === 'Implementation' && (!areas || areas.includes(area(candidate.id))))
      .map(({ id, version, score, cautions }) => ({ id, version, score, cautions })),
  };
}

const registryKnows = () => {
  const { registry } = foundationRegistry();
  return (id: string) => registry.get(id) !== undefined;
};

/** A delivery plan for a task: stages and roles of the mode, and the foundation each role works from. */
export function teamPlanFor(root: string, mode: WorkflowMode, task: string): TeamPlanReport {
  const plan = planTeam(mode, task);
  const selection = selectForTask(root, task);
  const known = registryKnows();
  const briefs = plan.roles.map((id) => ({ role: id, agent: teamRole(id)!.agent, ...foundationForRole(id, selection, known) }));
  return { ...plan, foundation: { recommended: selection.recommended, standards: selection.standards, rejected: selection.rejected }, briefs };
}

/** The foundation for a task, narrowed to one role when given: what a context pack hands that agent. */
export function roleFoundation(root: string, task: string, roleId?: string): Omit<RoleBrief, 'role' | 'agent'> & { selection: Selection } {
  const selection = selectForTask(root, task);
  return { ...foundationForRole(roleId, selection, registryKnows()), selection };
}
