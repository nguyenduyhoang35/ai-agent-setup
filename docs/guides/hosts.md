# Coding agent hosts (preview)

This toolkit writes instructions, rules and hooks for several coding agents ("hosts") and can hand an
approved run to some of them. What it does for each host, and how each claim is known, is kept in one
place: the capability matrix in `src/adapters/common/host-matrix.ts`. Commands read it; there is no per-host
logic elsewhere. This is a preview and not part of 2.1.2.

```bash
npx create-ai-agent-setup hosts list            # the table below
npx create-ai-agent-setup hosts show copilot    # mechanism, fallback, evidence and source per capability
npx create-ai-agent-setup hosts check           # host programs on PATH and host files in this project
```

All three only read. `hosts check` looks for the program on PATH and for the host's files in the
project; finding them does not show that the host reads them.

## Matrix

Each cell is the toolkit's support, not the host's feature list, with how it is known in brackets.

| Host | instructions | scoped-rules | skills | policy-hook | mcp | headless-delivery | structured-events | token-usage |
|---|---|---|---|---|---|---|---|---|
| Claude Code | native (generated) | emulated (generated) | native (generated) | native (generated) | native (generated) | native (verified) | native (verified) | native (verified) |
| Codex CLI | native (generated) | emulated (generated) | native (generated) | native (generated) | native (generated) | native (partial) | native (partial) | native (fixture) |
| Cursor | native (docs) | native (generated) | emulated (generated) | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED |
| Windsurf | native (docs) | native (generated) | emulated (generated) | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED |
| GitHub Copilot | native (docs) | native (generated) | emulated (generated) | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED |
| Gemini CLI | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED |
| OpenCode | native (docs) | emulated (generated) | native (generated) | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED |
| Cline | native (docs) | native (generated) | emulated (generated) | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED |

| Support | Meaning |
|---|---|
| native | The toolkit uses the host's own mechanism |
| emulated | The toolkit uses a substitute; `hosts show` names it and what is lost |
| UNSUPPORTED | Nothing is written or run for this host; `hosts show` says what a person can do instead |

| Evidence | Meaning |
|---|---|
| verified | Observed on the installed host (version recorded in the claim) |
| partial | Part of it observed on the installed host |
| generated | Written by the toolkit and covered by its tests; that the host reads it rests on the host's documentation (the source of the claim) |
| fixture | Parsing tested on sample output, not on the host |
| docs | The host's documentation only |

Only Claude Code (2.1.332) has delivery, events and token usage observed end to end. Codex (0.172.0)
was observed without an account: start, failure, timeout and cancellation, but no completed run.
Every other host is unverified on a real installation.

## Rules for several hosts

`spec agents` and `design export` write one body in each host's own format. With no host named they
write the four original hosts (Claude Code, Codex, Cursor, Windsurf), with the same bytes as before.
Other hosts are written only when named:

```bash
npx create-ai-agent-setup spec agents --host copilot,opencode,cline
npx create-ai-agent-setup design export --agent cline
```

| Host | File | Scoped rule (design) | On-demand rule (spec) |
|---|---|---|---|
| Claude Code | `.claude/skills/<name>/SKILL.md` | skill, by description | skill |
| Codex | `.agents/skills/<name>/SKILL.md` | skill, by description | skill |
| OpenCode | `.opencode/skills/<name>/SKILL.md` | skill, by description | skill |
| Cursor | `.cursor/rules/<name>.mdc` | `globs` | `alwaysApply: false`, by description |
| Windsurf | `.windsurf/rules/<name>.md` | `trigger: glob` | `trigger: model_decision` |
| GitHub Copilot | `.github/instructions/<name>.instructions.md` | `applyTo`, braces expanded | `applyTo: "**"`: loaded on every task |
| Cline | `.clinerules/<name>.md` | `paths`, braces expanded | no conditions: always active |
| Gemini CLI | none | UNSUPPORTED | UNSUPPORTED |

A host with no rule format is reported as `UNSUPPORTED` with its fallback, and the command exits 2
so a script notices. For Gemini CLI the fallback is to let it read `AGENTS.md` as well, by setting
`"context": { "fileName": ["AGENTS.md", "GEMINI.md"] }` in `.gemini/settings.json`. The toolkit does
not edit that file or `GEMINI.md`, `.github/copilot-instructions.md` or any other file the user owns.

## Delivery

`run deliver --host` works for `claude-code` and `codex`. For any other known host it refuses with
`UNSUPPORTED` and the fallback: deliver with one of those two, or let a person run the plan in the host
and then run the gates. The gates decide PASS whatever a host reports.

## Limits

- Only Claude Code is verified end to end, on macOS. Nothing here is verified on Linux or Windows hosts.
- The rule formats of Cursor, Windsurf, Copilot, OpenCode and Cline follow their documentation (sources
  in `hosts show`); none was observed reading the files.
- Hooks, MCP configuration and delivery exist only for Claude Code and Codex.
