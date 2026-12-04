import { createHash } from 'node:crypto';

/**
 * One host-neutral instruction body for every coding agent. Adapters wrap it in each host's file
 * format; the body is the same bytes everywhere (its sha256 is written in each file), so the agents
 * cannot drift apart, and a file whose body no longer matches its hash was edited by hand.
 */
export const AGENT_SKILL_NAME = 'spec-driven';
export const AGENT_DESCRIPTION = 'Spec-driven work in this repository: specify, plan, implement task by task with checkpoints, verify through the gates, and change locked behavior only through a change proposal.';
const MARKER = /^<!-- ai-agent-setup spec-driven; body sha256:([0-9a-f]{64}); regenerate with: npx create-ai-agent-setup spec agents -->$/m;

export const AGENT_BODY = `# Spec-driven development

Use this when a request changes behavior: a feature, a fix, or a change to something already specified.
Commands are \`npx create-ai-agent-setup spec <command>\`; each prints JSON with --json.

## Start

- New project: \`spec constitution\` writes specs/constitution.md (principles every spec respects).
- Existing code: \`spec discover\` (stack, scripts, structure) and \`spec baseline\` (gate results today) before any change.
- Behavior already specified in specs/<id>/spec.md: change it only with \`spec change propose\` (below).

## Specify, then plan

1. \`spec specify "<request>" --id <id>\` drafts specs/<id>/spec.md. Ask the person only the questions whose answer changes the result; record the rest as A-xxx assumptions.
2. Write requirements (FR-xxx; NFR-xxx with numbers), each with Given/When/Then scenarios that name the test proving them, scope, out of scope, decisions (D-xxx), risks with rollback (R-xxx), contracts (C-xxx) and tasks (T-xxx with Covers, After, Files, Gates).
3. \`spec analyze <id>\` scores readiness and lists contradictions and gaps. Fix them; do not lower the bar.
4. \`spec plan <id>\` locks the spec. The lock copy under .ai-agent-setup is the authority.

## Implement

- \`spec resume <id>\` names the next ready task; \`spec context <id> <task>\` gives the minimal context for it. Read what it lists before opening other files.
- Work on one task at a time. Record progress with \`spec checkpoint <id> <task> --state in-progress|done|blocked|deferred --note "<why>"\`.
- Commit with trailers \`Spec-Task: T-xxx\` and \`Spec-Scenario: SC-xxx\`.

## Verify

- \`spec verify <id>\` runs gate.spec-trace and the gates the tasks name. Only gate records decide PASS. A task you marked done is a claim, not a result.
- FAIL or NOT_VERIFIED: fix the code or the test, never the scenario. Do not edit a locked spec, its lock, or anything under .ai-agent-setup to make a gate pass.

## Change locked behavior

1. \`spec change propose <spec> --id <change> "<why>" [--files <paths>]\` writes specs/<spec>/changes/<change>/change.md with the impact.
2. Fill ADDED / MODIFIED / REMOVED requirements by id, compatibility, migration, test plan and tasks. A refactor states "Unchanged" and names a regression gate.
3. \`spec change review\`, then \`spec change apply\` (locks the change), implement, \`spec change verify\`, and \`spec change archive\` once it passes.

## Stop and ask the person when

- a requirement contradicts another, the constitution, or the code you find;
- the work needs a decision the spec does not record;
- a gate cannot run here (it stays NOT_VERIFIED; say so, do not claim PASS).
`;

export const bodyDigest = (body: string = AGENT_BODY): string => createHash('sha256').update(body).digest('hex');

export const agentMarker = (digest: string) => `<!-- ai-agent-setup spec-driven; body sha256:${digest}; regenerate with: npx create-ai-agent-setup spec agents -->`;

export type AgentFileState = 'missing' | 'current' | 'outdated' | 'edited' | 'unmanaged';

/**
 * What is on disk: not ours (no marker), edited by hand (body differs from its own hash), outdated
 * (an older body, untouched), or current.
 */
export function agentFileState(existing: string | null, body: string = AGENT_BODY): AgentFileState {
  if (existing === null) return 'missing';
  const found = MARKER.exec(existing);
  if (!found) return 'unmanaged';
  const after = existing.slice(found.index + found[0].length).replace(/^\n\n/, '');
  if (bodyDigest(after) !== found[1]) return 'edited';
  return found[1] === bodyDigest(body) ? 'current' : 'outdated';
}

/** The body inside a generated file (for the identity check across hosts). */
export function bodyOf(content: string): string | null {
  const found = MARKER.exec(content);
  return found ? content.slice(found.index + found[0].length).replace(/^\n\n/, '') : null;
}
