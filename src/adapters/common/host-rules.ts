import { hostById, type HostId } from './host-matrix';

export { DEFAULT_RULE_HOSTS } from './host-matrix';

/**
 * One instruction body in each host's own rule format. Every command that writes rules for several
 * hosts goes through here, so a host is added once and the formats cannot drift apart.
 *
 * - `globs` set: a scoped rule, applied to matching files.
 * - `globs` absent: an on-demand rule, loaded by its description.
 * Hosts without the mechanism get the substitute the capability matrix names; hosts with no rule format
 * at all get `unsupported` with the matrix's fallback, and nothing is written for them.
 */
export interface RuleSpec {
  name: string;
  description: string;
  /** Brace globs such as `**\/*.{css,tsx}`; absent for an on-demand rule. */
  globs?: string;
  /** Everything after the frontmatter: marker line, blank line, body. */
  tail: string;
}

export interface RuleFile {
  host: HostId;
  path: string;
  content: string;
}
export interface UnsupportedHost {
  host: HostId;
  fallback: string;
}
export type RenderedRule = RuleFile | (UnsupportedHost & { unsupported: true });

/** `a/{b,c}/*.{d,e}` → the four plain globs, for hosts that do not read braces or split on commas. */
export function expandBraces(glob: string): string[] {
  const match = /\{([^{}]*)\}/.exec(glob);
  if (!match) return [glob];
  const head = glob.slice(0, match.index);
  const rest = glob.slice(match.index + match[0].length);
  return match[1]!.split(',').flatMap((option) => expandBraces(`${head}${option}${rest}`));
}

const frontmatter = (lines: string[], tail: string) => `---\n${lines.join('\n')}\n---\n\n${tail}`;
const quoted = (text: string) => JSON.stringify(text);

function skillFile(spec: RuleSpec) {
  return frontmatter([`name: ${spec.name}`, `description: ${spec.description}`], spec.tail);
}

export function renderRule(host: HostId, spec: RuleSpec): RenderedRule {
  const { name, description, globs, tail } = spec;
  switch (host) {
    case 'claude-code':
      return { host, path: `.claude/skills/${name}/SKILL.md`, content: skillFile(spec) };
    case 'codex':
      return { host, path: `.agents/skills/${name}/SKILL.md`, content: skillFile(spec) };
    case 'opencode':
      return { host, path: `.opencode/skills/${name}/SKILL.md`, content: skillFile(spec) };
    case 'cursor':
      return { host, path: `.cursor/rules/${name}.mdc`, content: frontmatter([`description: ${description}`, globs ? `globs: ${globs}` : 'globs:', 'alwaysApply: false'], tail) };
    case 'windsurf':
      return { host, path: `.windsurf/rules/${name}.md`, content: frontmatter(globs ? ['trigger: glob', `globs: ${globs}`, `description: ${description}`] : ['trigger: model_decision', `description: ${description}`], tail) };
    case 'copilot':
      // applyTo splits on commas, so braces are expanded; "**" stands in for on-demand loading.
      return { host, path: `.github/instructions/${name}.instructions.md`, content: frontmatter([`applyTo: ${quoted(globs ? expandBraces(globs).join(',') : '**')}`, `description: ${quoted(description)}`], tail) };
    case 'cline':
      // No frontmatter means always active, Cline's nearest form of an on-demand rule.
      return { host, path: `.clinerules/${name}.md`, content: globs ? frontmatter(['paths:', ...expandBraces(globs).map((glob) => `  - ${quoted(glob)}`)], tail) : tail };
    case 'gemini-cli':
      return { host, unsupported: true, fallback: hostById(host).claims[globs ? 'scoped-rules' : 'skills'].fallback! };
  }
}

/** One rule for several hosts: the files to write, and the hosts that have no rule format. */
export function renderRules(hosts: readonly HostId[], spec: RuleSpec): { files: RuleFile[]; unsupported: UnsupportedHost[] } {
  const files: RuleFile[] = [];
  const unsupported: UnsupportedHost[] = [];
  for (const host of hosts) {
    const rule = renderRule(host, spec);
    if ('unsupported' in rule) unsupported.push({ host, fallback: rule.fallback });
    else files.push(rule);
  }
  return { files, unsupported };
}
