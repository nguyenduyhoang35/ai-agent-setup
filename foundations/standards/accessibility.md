# Accessibility standard

Target: WCAG 2.1 AA.

## Requirements

- **A11Y-1 (MUST)** Every image has a text alternative. A decorative image has `alt=""` (machine
  check `img-alt`).
- **A11Y-2 (MUST)** Interactive elements are native buttons and links, or carry a role, tabindex
  and key handlers. Click handlers on `div`/`span` are flagged (machine check `clickable-div`).
- **A11Y-3 (MUST)** Everything works with the keyboard, in a logical order, with a visible focus
  (manual check `keyboard`).
- **A11Y-4 (MUST)** Form fields have labels. Errors are announced and say how to fix them.
- **A11Y-5 (MUST)** Text contrast is at least 4.5:1 (3:1 for large text and UI parts). Meaning is
  never carried by colour alone.
- **A11Y-6 (SHOULD)** Respect `prefers-reduced-motion`. Content works at 200% zoom and 320 px width.

## Tooling

- The toolkit's design gates (`gate.design-system`, `gate.design-render`) check contrast and
  overflow on rendered pages.
- This standard's patterns catch what is visible in source.
