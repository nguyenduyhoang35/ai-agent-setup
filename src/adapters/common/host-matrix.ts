/**
 * Host capability matrix (P3, ADR-023 draft), kept with the adapters because it names host file formats: what this toolkit does with each coding agent, by what
 * mechanism, and how it knows. Data only: adapters format files from it and hold no logic of their own.
 *
 * `support` is the toolkit's support, not the host's feature list: `native` uses the host's own
 * mechanism, `emulated` uses a substitute (named in `fallback`), `unsupported` does nothing and
 * `fallback` says what a person can do instead.
 */
export const HOST_IDS = ['claude-code', 'codex', 'cursor', 'windsurf', 'copilot', 'gemini-cli', 'opencode', 'cline'] as const;
export type HostId = (typeof HOST_IDS)[number];

/** Hosts that commands writing rules use when none are named: the four supported before the matrix. */
export const DEFAULT_RULE_HOSTS: readonly HostId[] = ['claude-code', 'codex', 'cursor', 'windsurf'];

export const CAPABILITIES = ['instructions', 'scoped-rules', 'skills', 'policy-hook', 'mcp', 'headless-delivery', 'structured-events', 'token-usage'] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const CAPABILITY_TITLES: Record<Capability, string> = {
  instructions: 'Project instructions read on every task',
  'scoped-rules': 'Rules that apply to matching files only',
  skills: 'Instructions loaded on demand by their description',
  'policy-hook': 'Blocking hook before a tool call',
  mcp: 'MCP server configuration',
  'headless-delivery': 'Plan delivered to a non-interactive CLI (run deliver)',
  'structured-events': 'Run start, end and failure read from structured output',
  'token-usage': 'Token usage read from the host output',
};

export type HostSupport = 'native' | 'emulated' | 'unsupported';

/**
 * How the claim is known, strongest first:
 * - `real-host`: observed on an installed host (version in `note`);
 * - `partial-real-host`: part of it observed on an installed host;
 * - `generated`: the toolkit writes the file and tests its content; that the host reads it is per `source`;
 * - `fixture`: parsing tested on sample output, not on the host;
 * - `documented`: the host's documentation only;
 * - `none`: nothing to know (unsupported).
 */
export type Evidence = 'real-host' | 'partial-real-host' | 'generated' | 'fixture' | 'documented' | 'none';

export interface Claim {
  support: HostSupport;
  /** What the toolkit uses, or would need. */
  mechanism: string;
  /** Required for `emulated` and `unsupported`: the substitute, or what a person can do. */
  fallback?: string;
  evidence: Evidence;
  /** Documentation or repository evidence; required unless evidence is `none`. */
  source?: string;
  note?: string;
}

export interface HostProfile {
  id: HostId;
  name: string;
  /** The program looked for on PATH by `hosts check`; null for editor-only hosts. */
  executable: string | null;
  /** Where the host's instruction files and rules live, for `hosts check`. */
  configPaths: string[];
  claims: Record<Capability, Claim>;
}

const RELEASE_CHECK = 'docs/v2/13-release-checklist.md (S5)';
const GATES_FALLBACK = 'run the gates outside the host (gates run); they decide PASS whatever the host reports';
const DELIVERY_FALLBACK = 'deliver with claude-code or codex, or let a person run the plan in this host and then run the gates (gates run)';

const none = (mechanism: string, fallback: string, note?: string): Claim => ({ support: 'unsupported', mechanism, fallback, evidence: 'none', ...(note ? { note } : {}) });
const noDelivery = (note?: string): Pick<Record<Capability, Claim>, 'headless-delivery' | 'structured-events' | 'token-usage'> => ({
  'headless-delivery': none('no delivery adapter in this toolkit', DELIVERY_FALLBACK, note),
  'structured-events': none('no delivery adapter', GATES_FALLBACK),
  'token-usage': none('no delivery adapter', 'not measured: reports show NOT_VERIFIED for this host'),
});

export const HOSTS: readonly HostProfile[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    executable: 'claude',
    configPaths: ['.claude/CLAUDE.md', '.claude/settings.json', '.claude/skills', '.mcp.json'],
    claims: {
      instructions: { support: 'native', mechanism: '.claude/CLAUDE.md managed section', evidence: 'generated', source: 'src/adapters/claude-code/generate.ts' },
      'scoped-rules': { support: 'emulated', mechanism: '.claude/skills/<name>/SKILL.md', fallback: 'a skill loaded by its description instead of by file pattern', evidence: 'generated', source: 'src/adapters/common/host-rules.ts' },
      skills: { support: 'native', mechanism: '.claude/skills/<name>/SKILL.md', evidence: 'generated', source: 'src/adapters/common/host-rules.ts' },
      'policy-hook': { support: 'native', mechanism: 'PreToolUse hook in .claude/settings.json', evidence: 'generated', source: 'src/adapters/claude-code/generate.ts' },
      mcp: { support: 'native', mechanism: '.mcp.json (opt-in per server)', evidence: 'generated', source: 'src/adapters/claude-code/generate.ts' },
      'headless-delivery': { support: 'native', mechanism: 'claude -p --output-format stream-json --verbose', evidence: 'real-host', source: RELEASE_CHECK, note: 'Claude Code 2.1.332, 2026-11-25' },
      'structured-events': { support: 'native', mechanism: 'stream-json system/result events', evidence: 'real-host', source: RELEASE_CHECK, note: 'Claude Code 2.1.332' },
      'token-usage': { support: 'native', mechanism: 'usage of the result event', evidence: 'real-host', source: RELEASE_CHECK, note: 'Claude Code 2.1.332' },
    },
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    executable: 'codex',
    configPaths: ['AGENTS.md', '.codex/config.toml', '.codex/hooks.json', '.agents/skills'],
    claims: {
      instructions: { support: 'native', mechanism: 'AGENTS.md managed section', evidence: 'generated', source: 'src/adapters/codex/generate.ts' },
      'scoped-rules': { support: 'emulated', mechanism: '.agents/skills/<name>/SKILL.md', fallback: 'a skill loaded by its description instead of by file pattern', evidence: 'generated', source: 'src/adapters/common/host-rules.ts' },
      skills: { support: 'native', mechanism: '.agents/skills/<name>/SKILL.md', evidence: 'generated', source: 'src/adapters/common/host-rules.ts' },
      'policy-hook': { support: 'native', mechanism: '.codex/hooks.json', evidence: 'generated', source: 'src/adapters/codex/generate.ts' },
      mcp: { support: 'native', mechanism: 'mcp_servers in .codex/config.toml (opt-in per server)', evidence: 'generated', source: 'src/adapters/codex/generate.ts' },
      'headless-delivery': { support: 'native', mechanism: 'codex exec --json', evidence: 'partial-real-host', source: RELEASE_CHECK, note: 'Codex 0.172.0 without an account: start, failure, timeout, Ctrl-C, transcript; no completed run' },
      'structured-events': { support: 'native', mechanism: 'exec --json thread/turn events', evidence: 'partial-real-host', source: RELEASE_CHECK, note: 'Codex 0.172.0: start and failure observed' },
      'token-usage': { support: 'native', mechanism: 'turn.completed usage', evidence: 'fixture', source: 'src/adapters/codex/delivery.ts', note: 'not observed: no signed-in run' },
    },
  },
  {
    id: 'cursor',
    name: 'Cursor',
    executable: 'cursor-agent',
    configPaths: ['.cursor/rules', 'AGENTS.md'],
    claims: {
      instructions: { support: 'native', mechanism: 'AGENTS.md (written by the codex adapter when it is selected)', evidence: 'documented', source: 'https://cursor.com/docs/cli/using' },
      'scoped-rules': { support: 'native', mechanism: '.cursor/rules/<name>.mdc with globs', evidence: 'generated', source: 'https://cursor.com/docs/cli/using' },
      skills: { support: 'emulated', mechanism: '.cursor/rules/<name>.mdc, alwaysApply false', fallback: 'a rule the agent applies by its description', evidence: 'generated', source: 'https://cursor.com/docs/cli/using' },
      'policy-hook': none('no hook adapter', GATES_FALLBACK, 'no official hook documentation was found when this matrix was written'),
      mcp: none('not generated', 'configure MCP servers in Cursor yourself'),
      ...noDelivery('Cursor documents a headless mode (cursor-agent -p --output-format stream-json, https://cursor.com/docs/cli/headless); no adapter is built or verified'),
    },
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    executable: null,
    configPaths: ['.windsurf/rules', 'AGENTS.md'],
    claims: {
      instructions: { support: 'native', mechanism: 'AGENTS.md (written by the codex adapter when it is selected)', evidence: 'documented', source: 'https://docs.windsurf.com/windsurf/cascade/agents-md' },
      'scoped-rules': { support: 'native', mechanism: '.windsurf/rules/<name>.md, trigger: glob', evidence: 'generated', source: 'https://docs.windsurf.com/windsurf/cascade/memories' },
      skills: { support: 'emulated', mechanism: '.windsurf/rules/<name>.md, trigger: model_decision', fallback: 'a rule Cascade loads when its description is relevant', evidence: 'generated', source: 'https://docs.windsurf.com/windsurf/cascade/memories' },
      'policy-hook': none('no hook adapter', GATES_FALLBACK),
      mcp: none('not generated', 'configure MCP servers in Windsurf yourself'),
      ...noDelivery(),
    },
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot',
    executable: 'copilot',
    configPaths: ['.github/instructions', '.github/copilot-instructions.md', 'AGENTS.md'],
    claims: {
      instructions: { support: 'native', mechanism: 'AGENTS.md (written by the codex adapter when it is selected); .github/copilot-instructions.md is yours and is not written', evidence: 'documented', source: 'https://docs.github.com/en/copilot/concepts/prompting-and-context/custom-instructions' },
      'scoped-rules': { support: 'native', mechanism: '.github/instructions/<name>.instructions.md with applyTo', evidence: 'generated', source: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions' },
      skills: { support: 'emulated', mechanism: '.github/instructions/<name>.instructions.md, applyTo "**"', fallback: 'always loaded instead of on demand: it costs context on every task', evidence: 'generated', source: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions' },
      'policy-hook': none('no hook adapter', GATES_FALLBACK),
      mcp: none('not generated', 'configure MCP servers for Copilot yourself'),
      ...noDelivery(),
    },
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    executable: 'gemini',
    configPaths: ['GEMINI.md', '.gemini/settings.json', 'AGENTS.md'],
    claims: {
      instructions: none('GEMINI.md is read by default; it is yours and is not written', 'set "context": { "fileName": ["AGENTS.md", "GEMINI.md"] } in .gemini/settings.json so Gemini CLI also reads the AGENTS.md section', 'source: https://geminicli.com/docs/get-started/configuration'),
      'scoped-rules': none('no per-file rule format found', 'put the rule in a GEMINI.md inside the folder it applies to (context files are read per directory)'),
      skills: none('no on-demand instruction format found', 'copy the instruction body into GEMINI.md, or read it from AGENTS.md as above'),
      'policy-hook': none('no hook adapter', GATES_FALLBACK, 'Gemini CLI has hooks in .gemini/settings.json since January 2026 (https://developers.googleblog.com/tailor-gemini-cli-to-your-workflow-with-hooks/); no adapter is built'),
      mcp: none('not generated', 'configure mcpServers in .gemini/settings.json yourself'),
      ...noDelivery('Gemini CLI documents gemini -p --output-format json|stream-json (https://github.com/google-gemini/gemini-cli); no adapter is built or verified'),
    },
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    executable: 'opencode',
    configPaths: ['AGENTS.md', '.opencode/skills', 'opencode.json'],
    claims: {
      instructions: { support: 'native', mechanism: 'AGENTS.md (written by the codex adapter when it is selected)', evidence: 'documented', source: 'https://opencode.ai/docs/rules/' },
      'scoped-rules': { support: 'emulated', mechanism: '.opencode/skills/<name>/SKILL.md', fallback: 'a skill loaded by its description instead of by file pattern', evidence: 'generated', source: 'https://opencode.ai/docs/skills' },
      skills: { support: 'native', mechanism: '.opencode/skills/<name>/SKILL.md', evidence: 'generated', source: 'https://opencode.ai/docs/skills' },
      'policy-hook': none('no hook adapter', GATES_FALLBACK),
      mcp: none('not generated', 'configure MCP servers in opencode.json yourself'),
      ...noDelivery('opencode run exists; its JSON output was not checked against official documentation'),
    },
  },
  {
    id: 'cline',
    name: 'Cline',
    executable: null,
    configPaths: ['.clinerules', 'AGENTS.md'],
    claims: {
      instructions: { support: 'native', mechanism: 'AGENTS.md (written by the codex adapter when it is selected)', evidence: 'documented', source: 'https://docs.cline.bot/customization/cline-rules' },
      'scoped-rules': { support: 'native', mechanism: '.clinerules/<name>.md with paths', evidence: 'generated', source: 'https://docs.cline.bot/features/cline-rules/conditional-rules' },
      skills: { support: 'emulated', mechanism: '.clinerules/<name>.md without conditions', fallback: 'always active instead of on demand: it costs context on every task', evidence: 'generated', source: 'https://docs.cline.bot/features/cline-rules/conditional-rules' },
      'policy-hook': none('no hook adapter', GATES_FALLBACK),
      mcp: none('not generated', 'configure MCP servers in Cline yourself'),
      ...noDelivery(),
    },
  },
];

export const isHostId = (value: string): value is HostId => (HOST_IDS as readonly string[]).includes(value);

export function hostById(id: HostId): HostProfile {
  return HOSTS.find((host) => host.id === id)!;
}

/** Problems that make a claim untrustworthy; the matrix test requires none. */
export function claimProblems(host: HostProfile, capability: Capability, claim: Claim): string[] {
  const at = `${host.id}.${capability}`;
  const problems: string[] = [];
  if (claim.support !== 'native' && !claim.fallback) problems.push(`${at}: ${claim.support} needs a fallback`);
  if (claim.support === 'unsupported' && claim.evidence !== 'none') problems.push(`${at}: unsupported cannot claim evidence`);
  if (claim.support !== 'unsupported' && claim.evidence === 'none') problems.push(`${at}: ${claim.support} needs evidence`);
  if (claim.evidence !== 'none' && !claim.source) problems.push(`${at}: evidence ${claim.evidence} needs a source`);
  if ((claim.evidence === 'real-host' || claim.evidence === 'partial-real-host') && !/\d+\.\d+/.test(claim.note ?? '')) problems.push(`${at}: ${claim.evidence} needs the host version in its note`);
  return problems;
}

const CELL: Record<HostSupport, string> = { native: 'native', emulated: 'emulated', unsupported: 'UNSUPPORTED' };
const STRENGTH: Record<Evidence, string> = { 'real-host': 'verified', 'partial-real-host': 'partial', generated: 'generated', fixture: 'fixture', documented: 'docs', none: '' };

/** The matrix as a Markdown table: hosts as rows, capabilities as columns, evidence in brackets. */
export function matrixMarkdown(): string {
  const header = `| Host | ${CAPABILITIES.join(' | ')} |`;
  const rule = `|---|${CAPABILITIES.map(() => '---').join('|')}|`;
  const rows = HOSTS.map((host) => `| ${host.name} | ${CAPABILITIES.map((capability) => {
    const claim = host.claims[capability];
    return claim.evidence === 'none' ? CELL[claim.support] : `${CELL[claim.support]} (${STRENGTH[claim.evidence]})`;
  }).join(' | ')} |`);
  return [header, rule, ...rows].join('\n');
}
