# Design engineering (preview)

`create-ai-agent-setup design` builds a design system for a project and checks UI work against it.
The checks are run by the Quality Gate Engine, like every other gate. An agent that says "the design is
done" does not change any result: only the gate records of a run do.

This is a preview. It is not part of 2.1.2.

## Commands

| Command | What it does | Writes |
|---|---|---|
| `design recommend "<brief>"` | Product type, palette, fonts, domain, platform and rules for the brief, each with its reason and source. Abstains (exit 2) on a vague brief. | nothing |
| `design search "<words>" [--domain ux] [--tag t] [--limit n]` | Searches the knowledge base (BM25). Each hit names its source file and row. | nothing |
| `design extract` | Reads the styles the project already has: CSS variables, Tailwind/Ant Design config, colours, fonts, sizes, radii. | `design/extracted.md` |
| `design init "<brief>" [--stack s] [--from-existing]` | Tokens (DTCG), CSS variables, `system.md`, a preview page and a theme for the stack. `--from-existing` keeps the values the project already has and fills only the missing roles. Refused if `design/tokens.json` exists. | `design/*` |
| `design check` | Runs `gate.design-system`, `gate.design-slop` and `gate.design-render`. | gate records |
| `design critique` | Runs the gates and scores only what they measured. | `design-critique.json`, `.md` in the run |
| `design baseline` | A person approves the current screenshots as the reference for the render gate. | `.ai-agent-setup/design-baseline/` |
| `design export [--agent all\|claude-code,codex,cursor,windsurf]` | Writes the same design instructions for each coding agent in its own format. A file it did not write is left alone (exit 2). | agent rule files |

Stack themes: `--stack` with Tailwind, Next, React, Vite, Vue, Svelte, Astro or HTML writes
`design/tailwind.css` (`@theme`); shadcn adds `design/shadcn.css`; Ant Design writes
`design/antd-theme.json`; React Native or Expo writes `design/theme.ts`. Every value comes from
`design/tokens.json`.

## Gates

| Gate | Measures | FAIL when |
|---|---|---|
| `gate.design-system` | Token file, contrast pairs (4.5:1), fonts cover the language, colours in source files are tokens | any problem; a literal colour without `design-tokens:allow` on its line |
| `gate.design-slop` | 22 rules on the source: generated-looking patterns (violet gradients, gradient text, glows, side tabs, emoji icons, marquees…), quality (text under 12px, `transition: all`) and accessibility in code (zoom disabled, focus removed, image without alt, positive tabindex, clickable div) | any P0–P2 finding. P3 findings are reported as advice |
| `gate.design-render` | Each page in a real Chrome at 320, 768 and 1280 px: sideways scroll, rendered text contrast, text and target size, labels, alt, heading order, `lang`; screenshots compared with the approved baseline | any P0–P2 finding. NOT_VERIFIED without a browser, never PASS |

A deliberate exception is written on the line, with the rule and the reason, for example
`/* design-slop:allow slop.generated-gradient (brand stops approved) */`. Allowed findings stay
listed in the gate evidence.

The baseline is a folder of approved screenshots. A visual change of more than 0.2% of the pixels, or
a change of page size, fails the render gate until the change is fixed or a person runs
`design baseline` again. The sandboxed agent cannot write that folder.

## Critique

`design critique` reads the findings and the measured areas from the gate evidence of the run:
accessibility, consistency, anti-slop, responsive, typography and regression. An area no gate measured
shows "not measured", not a guessed score. The verdict follows the findings:

- **FAIL**: any P0–P2 finding;
- **NOT_VERIFIED**: no blocking finding, but an area (other than regression) was not measured, for
  example without a browser;
- **PASS**: everything measured, no blocking finding.

Rules marked "review" in `design/system.md` cannot be checked by a machine; the critique lists them for
a reviewer who is not the author.

## Sources

The knowledge base imports the data of ui-ux-pro-max-skill (MIT, commit `b37ebc7`) with file and row
for every record. Domain and platform guidance cites WCAG 2.2, Apple HIG, Material 3 and Fluent 2.
Several anti-slop rules cite Impeccable anti-pattern ids (Apache-2.0); only the ids are cited. See
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
