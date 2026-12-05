import { createHash } from 'node:crypto';
import { designInstructions, MANAGED_MARK } from '../../core/design';
import type { HostId } from './host-matrix';
import { DEFAULT_RULE_HOSTS, renderRules, type UnsupportedHost } from './host-rules';

/**
 * The design instructions in each coding agent's own rule format (see host-rules.ts). Every file
 * carries the same body and its sha256.
 */
export const DESIGN_SKILL_NAME = 'design-engineering';
const NAME = DESIGN_SKILL_NAME;
const DESCRIPTION = 'Design and build user interfaces with the project design system: tokens, components, states, accessibility and the design gates. Use for any UI, page, component, theme or styling work.';
const GLOBS = '**/*.{css,scss,html,tsx,jsx,vue,svelte,astro}';

export interface DesignRuleFile {
  agent: HostId;
  path: string;
  content: string;
  /** sha256 of the shared body. */
  bodyHash: string;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** The design rule for each host that has a rule format; hosts without one are in `unsupported`. */
export function designRules(agents: readonly HostId[] = DEFAULT_RULE_HOSTS): { files: DesignRuleFile[]; unsupported: UnsupportedHost[]; bodyHash: string } {
  const body = designInstructions();
  const bodyHash = sha(body);
  const tail = `<!-- ${MANAGED_MARK}; body sha256 ${bodyHash} -->\n\n${body}`;
  const { files, unsupported } = renderRules(agents, { name: NAME, description: DESCRIPTION, globs: GLOBS, tail });
  return { files: files.map(({ host, path, content }) => ({ agent: host, path, content, bodyHash })), unsupported, bodyHash };
}

export function designRuleFiles(agents: readonly HostId[] = DEFAULT_RULE_HOSTS): DesignRuleFile[] {
  return designRules(agents).files;
}

/** The shared body inside a written file, or null when the file is not one of ours. */
export function managedBody(content: string): { hash: string; body: string } | null {
  const match = new RegExp(`<!-- ${MANAGED_MARK}; body sha256 ([0-9a-f]{64}) -->\\n\\n`).exec(content);
  if (!match) return null;
  return { hash: match[1]!, body: content.slice(match.index + match[0].length) };
}
