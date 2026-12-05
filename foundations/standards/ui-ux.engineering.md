# UI/UX engineering

## Requirements

- **UI-1 (MUST)** Every data view has four designed states: loading (skeleton, not a spinner on a
  blank page), empty (with the next action), error (with what to do), and success.
- **UI-2 (MUST)** Components take colours, spacing and type from design tokens. Literal hex colours
  in components are flagged (machine check `tokens-not-hex`).
- **UI-3 (SHOULD)** A component has one job and a typed props interface.
  - Data fetching stays in containers or hooks.
  - Presentational components receive data.
- **UI-4 (SHOULD)** Every action button explains itself (label or tooltip). A disabled action says
  why it is disabled.
- **UI-5 (SHOULD)** UI changes are checked visually: screenshots at mobile and desktop widths
  (`gate.design-render`), compared with the baseline.
- **UI-6 (SHOULD)** Designers and developers share one source: tokens in the repository, components
  documented with their states.

Extends `std.accessibility`: an inaccessible screen is not done.
