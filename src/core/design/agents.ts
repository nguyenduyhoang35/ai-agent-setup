import { SLOP_RULES } from './slop';
import { COMPONENTS, DESIGN_WORKFLOW } from './workflow';

/**
 * Design instructions for coding agents: one body, which each host adapter wraps in its own rule
 * format (src/adapters/common/design-rules.ts). The body is the same for every agent, so they follow
 * the same workflow, gates and rules. The agents only read these files; the gates decide PASS.
 */
export type AgentId = 'claude-code' | 'codex' | 'cursor' | 'windsurf';

export const AGENT_IDS: readonly AgentId[] = ['claude-code', 'codex', 'cursor', 'windsurf'];

/** Marks a file as written by this toolkit, so it is updated but a user's own file is never replaced. */
export const MANAGED_MARK = 'managed-by: create-ai-agent-setup design export';

/** The instructions every agent receives. */
export function designInstructions(): string {
  const blocking = SLOP_RULES.filter((rule) => rule.severity !== 'P3');
  const advice = SLOP_RULES.filter((rule) => rule.severity === 'P3');
  const lines = [
    '# Design engineering',
    '',
    'The design system lives in `design/`: `tokens.json` (source of truth, DTCG), `system.md` (direction, principles, components, rules, sources) and generated themes. Read `design/system.md` before UI work. If `design/` does not exist, run `npx create-ai-agent-setup design recommend "<brief>"` and ask a person to confirm before `design init`; in a project that already has styles, run `design extract` first.',
    '',
    '## Workflow',
    '',
    ...DESIGN_WORKFLOW.map((step) => `${step.n}. **${step.name}**: ${step.do}${step.evidence ? ` (\`${step.evidence}\`)` : ''}`),
    '',
    '## Rules that are checked',
    '',
    '- Colours, sizes, spacing, radius and motion come from the tokens. A literal colour fails `gate.design-system`; mark a deliberate exception on its line with `design-tokens:allow` and say why.',
    '- Text contrast at least 4.5:1 (3:1 large); body text 16px; fonts cover the content language.',
    '- Pages do not scroll sideways at 320 px; images have alt; fields have labels; controls are at least 24×24 px (`gate.design-render`).',
    `- These fail \`gate.design-slop\`: ${blocking.map((rule) => `${rule.name.toLowerCase()} (\`${rule.id}\`)`).join('; ')}.`,
    `- Reported as advice: ${advice.map((rule) => rule.name.toLowerCase()).join('; ')}.`,
    '',
    '## Components',
    '',
    ...COMPONENTS.map((component) => `- **${component.name}**: states ${component.states.join(', ')}. ${component.rules.join('. ')}.`),
    '',
    '## Done means',
    '',
    '- `npx create-ai-agent-setup design check` passes and `design critique` has no P0–P2 finding. A successful build is not enough.',
    '- Do not mark design work done from your own judgement, do not edit the gates, the baseline (`.ai-agent-setup/design-baseline/`) or the tokens to make a check pass, and do not add `design-slop:allow` to hide a finding. If a rule is wrong for this product, say so and let a person decide.',
    '- Rules marked "review" in `design/system.md` are checked by someone other than the author.',
  ];
  return `${lines.join('\n')}\n`;
}

