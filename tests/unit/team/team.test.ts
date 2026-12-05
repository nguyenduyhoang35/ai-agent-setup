import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { teamPlanFor } from '../../../src/app/team';
import { foundationRegistry } from '../../../src/app/foundation';
import { COMMANDS } from '../../../src/cli/args';
import { ROLES } from '../../../src/core/spec';
import { MODES, planTeam, TEAM_ROLES, teamRole, WORKFLOW_MODES } from '../../../src/core/team';
import { GATES } from '../../../src/quality/gates';
import { loadCatalogFiles } from '../../../src/registry/loader';

const ROOT = join(__dirname, '../../..');
const catalog = new Map(loadCatalogFiles(join(ROOT, 'catalog')).raw.map((entry) => [String(entry.value.id), entry.value]));
const canonical = (id: string) => {
  const alias = catalog.get(id)?.aliasOf;
  return typeof alias === 'string' ? alias : id;
};
const roleIds = new Set(TEAM_ROLES.map((role) => role.id));
const gateIds = new Set(GATES.map((gate) => gate.id));
const isCommand = (line: string) => (COMMANDS as readonly string[]).includes(line.split(' ')[0]!);

describe('team roles', () => {
  it('has 18 distinct roles', () => {
    expect(TEAM_ROLES).toHaveLength(18);
    expect(roleIds.size).toBe(18);
  });

  it.each(TEAM_ROLES.map((role) => [role.id, role] as const))('%s is played by a canonical catalog agent and names real assets', (_id, role) => {
    expect(catalog.get(role.agent)?.kind).toBe('Agent');
    expect(catalog.get(role.agent)?.aliasOf ?? null).toBeNull();
    for (const skill of role.skills) expect(catalog.get(skill)?.kind, skill).toBe('Skill');
    for (const rule of role.rules) expect(catalog.get(rule)?.kind, rule).toBe('Rule');
    const { registry } = foundationRegistry();
    for (const standard of role.standards) expect(registry.get(standard)?.kind, standard).toBe('Standard');
    for (const tool of role.tools) expect(isCommand(tool), tool).toBe(true);
    for (const target of [...role.delegation.delegatesTo, ...role.delegation.escalatesTo, ...role.handoff.to]) expect(roleIds.has(target), target).toBe(true);
    expect(role.responsibilities.length).toBeGreaterThan(0);
    expect(role.quality.length).toBeGreaterThan(0);
    expect(role.handoff.doneWhen.length).toBeGreaterThan(0);
  });

  it('plays each spec role with the same agent the spec uses', () => {
    for (const role of TEAM_ROLES.filter((item) => item.specRole)) {
      const spec = ROLES.find((item) => item.id === role.specRole);
      expect(spec, role.id).toBeDefined();
      expect(canonical(spec!.agent), role.id).toBe(role.agent);
    }
  });

  it('finds a role by id and returns undefined otherwise', () => {
    expect(teamRole('backend-engineer')?.agent).toBe('agent.implementer');
    expect(teamRole('nobody')).toBeUndefined();
  });
});

describe('workflow modes', () => {
  it('defines every mode once', () => {
    expect(MODES.map((definition) => definition.mode).sort()).toEqual([...WORKFLOW_MODES].sort());
  });

  it.each(MODES.map((definition) => [definition.mode, definition] as const))('%s uses only existing workflows, gates, commands and roles', (_mode, definition) => {
    for (const stage of definition.stages) {
      if (stage.workflow) expect(catalog.get(stage.workflow)?.kind, stage.workflow).toBe('Workflow');
      for (const gate of stage.gates) expect(gateIds.has(gate), gate).toBe(true);
      for (const command of stage.commands) expect(isCommand(command), command).toBe(true);
      for (const role of stage.roles) expect(roleIds.has(role), role).toBe(true);
    }
    expect(definition.stages.find((stage) => stage.id === 'review')?.roles).toContain('code-reviewer');
  });

  it('reaches every role through a mode or a task signal', () => {
    const reached = new Set(MODES.flatMap((definition) => definition.stages.flatMap((stage) => stage.roles)));
    const all = planTeam('greenfield', 'mobile dashboard with login, database schema, slow ETL report, deploy to kubernetes');
    for (const role of all.roles) reached.add(role);
    const missing = [...roleIds].filter((id) => !reached.has(id) && !TEAM_ROLES.some((role) => role.handoff.to.includes(id) || role.delegation.delegatesTo.includes(id)));
    expect(missing).toEqual([]);
  });
});

describe('planTeam', () => {
  it('keeps the mode roles when the task has no signal', () => {
    const plan = planTeam('bugfix', 'fix rounding in invoice totals');
    expect(plan.added).toEqual([]);
    expect(plan.roles).toEqual(['qa-engineer', 'backend-engineer', 'frontend-engineer', 'code-reviewer']);
  });

  it('adds roles the task asks for, with the matching words, into their stages', () => {
    const plan = planTeam('feature', 'add RBAC to the orders screen');
    expect(plan.added.map((item) => item.role)).toEqual(['ui-ux-designer', 'security-engineer']);
    expect(plan.added[1]!.because).toContain('RBAC');
    expect(plan.stages.find((stage) => stage.id === 'review')!.roles).toEqual(['code-reviewer', 'security-engineer']);
    expect(plan.stages.find((stage) => stage.id === 'design')!.roles.filter((role) => role === 'ui-ux-designer')).toHaveLength(1);
  });

  it('lists an added role even when the mode has no stage for it', () => {
    const plan = planTeam('bugfix', 'deploy script fails on release');
    expect(plan.roles).toContain('devops-engineer');
    expect(plan.stages.some((stage) => stage.roles.includes('devops-engineer'))).toBe(false);
  });
});

describe('teamPlanFor', () => {
  it('gives implementers the verified implementations of their area and every role known standards', () => {
    const report = teamPlanFor(join(ROOT, 'templates/backend'), 'feature', 'add RBAC authorization to the orders REST API');
    const backend = report.briefs.find((item) => item.role === 'backend-engineer')!;
    const frontend = report.briefs.find((item) => item.role === 'frontend-engineer')!;
    const analyst = report.briefs.find((item) => item.role === 'business-analyst')!;
    expect(backend.implementations.map((item) => item.id)).toContain('impl.backend.ts.rbac');
    expect(frontend.implementations.every((item) => item.id.startsWith('impl.frontend.'))).toBe(true);
    expect(analyst.implementations).toEqual([]);
    const { registry } = foundationRegistry();
    for (const brief of report.briefs) for (const standard of brief.standards) expect(registry.get(standard)?.kind).toBe('Standard');
  });
});
