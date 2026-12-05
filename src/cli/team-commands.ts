import { resolve } from 'node:path';
import { teamPlanFor } from '../app/team';
import { modeDefinition, MODES, TEAM_ROLES, teamRole, WORKFLOW_MODES, type WorkflowMode } from '../core/team';
import { single, UsageError, type ParsedArgs } from './args';

interface IO {
  cwd: string;
  write: (text: string) => void;
}

export const TEAM_USAGE = `team list|show <role>|modes|plan --mode <${WORKFLOW_MODES.join('|')}> --task "…"   (--json, --project dir)`;

const json = (io: IO, value: unknown) => io.write(`${JSON.stringify(value, null, 2)}\n`);
function bullet(io: IO, label: string, items: string[]): void {
  if (items.length) io.write(`${label}:\n${items.map((item) => `  - ${item}\n`).join('')}`);
}

/** `team`: the engineering roles over the catalog agents, delivery modes, and a plan for a task. */
export function commandTeam(args: ParsedArgs, io: IO): number {
  const asJson = args.switches.has('json');
  const [action, ...rest] = args.positionals;
  switch (action) {
    case 'list': {
      if (asJson) return (json(io, TEAM_ROLES.map(({ id, name, agent, specRole }) => ({ id, name, agent, specRole }))), 0);
      for (const role of TEAM_ROLES) io.write(`${role.id.padEnd(26)} ${role.agent.padEnd(24)} ${role.name}\n`);
      io.write(`${TEAM_ROLES.length} roles over ${new Set(TEAM_ROLES.map((role) => role.agent)).size} catalog agents\n`);
      return 0;
    }
    case 'show': {
      const role = rest[0] ? teamRole(rest[0]) : undefined;
      if (!role) throw new UsageError(`Usage: team show <role>; roles: ${TEAM_ROLES.map((item) => item.id).join(', ')}`);
      if (asJson) return (json(io, role), 0);
      io.write(`${role.name} (${role.id}) — played by ${role.agent}\n${role.mission}\n`);
      bullet(io, 'Responsibilities', role.responsibilities);
      bullet(io, 'Inputs', role.inputs);
      bullet(io, 'Outputs', role.outputs);
      io.write(`Tools: ${role.tools.join(', ')}\nSkills: ${role.skills.join(', ') || '—'}\nRules: ${role.rules.join(', ')}\nStandards: ${role.standards.join(', ')}\n`);
      bullet(io, 'Constraints', role.constraints);
      io.write(`Delegates to: ${role.delegation.delegatesTo.join(', ') || '—'}; escalates to: ${role.delegation.escalatesTo.join(', ') || '—'}\n`);
      bullet(io, 'Quality', role.quality);
      io.write(`Hands off to ${role.handoff.to.join(', ')}: ${role.handoff.delivers.join(', ')}\n`);
      bullet(io, 'Done when', role.handoff.doneWhen);
      return 0;
    }
    case 'modes': {
      if (asJson) return (json(io, MODES), 0);
      for (const definition of MODES) io.write(`${definition.mode.padEnd(11)} ${definition.when}\n            ${definition.stages.map((stage) => stage.id).join(' → ')}\n`);
      return 0;
    }
    case 'plan': {
      const mode = single(args, 'mode');
      const task = single(args, 'task') ?? rest.join(' ');
      if (!mode || !modeDefinition(mode)) throw new UsageError(`Usage: ${TEAM_USAGE}`);
      if (!task.trim()) throw new UsageError('team plan needs --task "what to deliver"');
      const report = teamPlanFor(resolve(io.cwd, single(args, 'project') ?? '.'), mode as WorkflowMode, task);
      if (asJson) return (json(io, report), 0);
      io.write(`Mode ${report.mode}: ${task}\n`);
      for (const item of report.added) io.write(`  + ${item.role} (${item.because})\n`);
      report.stages.forEach((stage, index) => {
        io.write(`\n${index + 1}. ${stage.title} [${stage.id}] — ${stage.roles.join(', ')}\n`);
        if (stage.workflow) io.write(`   workflow ${stage.workflow}\n`);
        if (stage.commands.length) io.write(`   run: ${stage.commands.join('; ')}\n`);
        if (stage.gates.length) io.write(`   gates: ${stage.gates.join(', ')}\n`);
        io.write(`   exit: ${stage.exit}\n`);
      });
      io.write('\nFoundation per role:\n');
      for (const item of report.briefs) io.write(`  ${item.role} (${item.agent}): standards ${item.standards.join(', ') || '—'}${item.implementations.length ? `; reuse ${item.implementations.map((impl) => impl.id).join(', ')}` : ''}\n`);
      if (!report.foundation.recommended.length) io.write('  No verified implementation fits this task: build it, following the standards.\n');
      return 0;
    }
    default:
      throw new UsageError(`Usage: ${TEAM_USAGE}`);
  }
}
