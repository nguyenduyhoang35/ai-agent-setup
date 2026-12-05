# Coding conventions

Builds on the catalog rules `rule.code-style`, `rule.naming-conventions` and `rule.clean-code`.
Language rules (`rule.typescript-patterns`, `rule.java-patterns`, `rule.python-patterns`, …) apply
on top.

## Requirements

- **CODE-1 (MUST)** The project declares its linter or formatter configuration (machine check
  `linter-config`). CI runs it, not only editors.
- **CODE-2 (MUST)** Names say what a thing is or does, in the project's vocabulary. No
  abbreviations that need a glossary.
- **CODE-3 (SHOULD)** Functions do one thing and stay short enough to read without scrolling
  (about 30 lines). Nesting stays at most 3 levels; use early returns.
- **CODE-4 (MUST)** Type safety is not switched off silently.
  - TypeScript: `@ts-expect-error` with a reason, never `@ts-ignore` (machine check `no-ts-ignore`).
  - TypeScript: no `any` in new code.
- **CODE-5 (MUST)** No dead code or commented-out code. Version control keeps history.
- **CODE-6 (SHOULD)** Comments explain why, not what.

## Precedence

`project-first`: an existing, consistently applied project style wins. Agents follow the file they
edit rather than reformatting it.
