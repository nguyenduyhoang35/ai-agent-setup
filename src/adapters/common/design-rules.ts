import { createHash } from 'node:crypto';
import { AGENT_IDS, designInstructions, MANAGED_MARK, type DesignAgentId } from '../../core/design';

/**
 * The design instructions in each coding agent's own rule format: a skill for Claude Code and Codex,
 * a rule file for Cursor and Windsurf. Every file carries the same body and its sha256.
 */
const NAME = 'design-engineering';
const DESCRIPTION = 'Design and build user interfaces with the project design system: tokens, components, states, accessibility and the design gates. Use for any UI, page, component, theme or styling work.';
const GLOBS = '**/*.{css,scss,html,tsx,jsx,vue,svelte,astro}';

export interface DesignRuleFile {
  agent: DesignAgentId;
  path: string;
  content: string;
  /** sha256 of the shared body. */
  bodyHash: string;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export function designRuleFiles(agents: readonly DesignAgentId[] = AGENT_IDS): DesignRuleFile[] {
  const body = designInstructions();
  const bodyHash = sha(body);
  const stamp = `<!-- ${MANAGED_MARK}; body sha256 ${bodyHash} -->`;
  const skill = `---\nname: ${NAME}\ndescription: ${DESCRIPTION}\n---\n\n${stamp}\n\n${body}`;
  const wrap: Record<DesignAgentId, Omit<DesignRuleFile, 'agent' | 'bodyHash'>> = {
    'claude-code': { path: `.claude/skills/${NAME}/SKILL.md`, content: skill },
    codex: { path: `.agents/skills/${NAME}/SKILL.md`, content: skill },
    cursor: { path: `.cursor/rules/${NAME}.mdc`, content: `---\ndescription: ${DESCRIPTION}\nglobs: ${GLOBS}\nalwaysApply: false\n---\n\n${stamp}\n\n${body}` },
    windsurf: { path: `.windsurf/rules/${NAME}.md`, content: `---\ntrigger: glob\nglobs: ${GLOBS}\ndescription: ${DESCRIPTION}\n---\n\n${stamp}\n\n${body}` },
  };
  return agents.map((agent) => ({ agent, bodyHash, ...wrap[agent] }));
}

/** The shared body inside a written file, or null when the file is not one of ours. */
export function managedBody(content: string): { hash: string; body: string } | null {
  const match = new RegExp(`<!-- ${MANAGED_MARK}; body sha256 ([0-9a-f]{64}) -->\\n\\n`).exec(content);
  if (!match) return null;
  return { hash: match[1]!, body: content.slice(match.index + match[0].length) };
}
