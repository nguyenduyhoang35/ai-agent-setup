import { AGENT_BODY, AGENT_DESCRIPTION, AGENT_SKILL_NAME, agentMarker, bodyDigest } from '../../core/spec';

/** Hosts that receive the spec-driven instructions: one body, four wrappers. */
export type AgentHost = 'claude-code' | 'codex' | 'cursor' | 'windsurf';
export const AGENT_HOSTS: readonly AgentHost[] = ['claude-code', 'codex', 'cursor', 'windsurf'];

export interface AgentFile {
  host: AgentHost;
  path: string;
  content: string;
}

/**
 * The same body in each host's format: Claude Code and Codex read Agent Skills (SKILL.md with name and
 * description), Cursor reads .mdc rules, Windsurf reads rules with a trigger. Only the frontmatter differs.
 */
export function agentFiles(body: string = AGENT_BODY): AgentFile[] {
  const tail = `${agentMarker(bodyDigest(body))}\n\n${body}`;
  const skill = `---\nname: ${AGENT_SKILL_NAME}\ndescription: ${AGENT_DESCRIPTION}\n---\n\n${tail}`;
  return [
    { host: 'claude-code', path: `.claude/skills/${AGENT_SKILL_NAME}/SKILL.md`, content: skill },
    { host: 'codex', path: `.agents/skills/${AGENT_SKILL_NAME}/SKILL.md`, content: skill },
    { host: 'cursor', path: `.cursor/rules/${AGENT_SKILL_NAME}.mdc`, content: `---\ndescription: ${AGENT_DESCRIPTION}\nglobs:\nalwaysApply: false\n---\n\n${tail}` },
    { host: 'windsurf', path: `.windsurf/rules/${AGENT_SKILL_NAME}.md`, content: `---\ntrigger: model_decision\ndescription: ${AGENT_DESCRIPTION}\n---\n\n${tail}` },
  ];
}
