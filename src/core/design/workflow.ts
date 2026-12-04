/**
 * The design loop every agent follows, and the component contract a design system states. One
 * source for design/system.md and for the instructions written for each coding agent.
 */
export interface WorkflowStep {
  n: number;
  name: string;
  do: string;
  /** The command or gate that produces evidence for the step; null when a person decides. */
  evidence: string | null;
}

export const DESIGN_WORKFLOW: readonly WorkflowStep[] = [
  { n: 1, name: 'Understand', do: 'Who uses it, for which tasks, how often, on which devices; what "done" means for them.', evidence: null },
  { n: 2, name: 'Read what exists', do: 'Existing tokens, theme, components and screens; extend them instead of starting over.', evidence: 'design extract' },
  { n: 3, name: 'Direction', do: 'Product type, domain, platform, density and motion, each with its reason.', evidence: 'design recommend' },
  { n: 4, name: 'Tokens', do: 'Colour, type, space, radius, size, motion and breakpoints in design/tokens.json.', evidence: 'design init' },
  { n: 5, name: 'Structure', do: 'Screens, navigation, and for each screen its states: empty, loading, error, partial, full, no permission.', evidence: null },
  { n: 6, name: 'Components', do: 'Each component with every state (default, hover, focus, active, disabled, loading, error) using tokens only.', evidence: null },
  { n: 7, name: 'Build', do: 'Implement with the tokens and shared components; no literal colours or sizes.', evidence: null },
  { n: 8, name: 'Source checks', do: 'Tokens, contrast, fonts, off-token colours, generic-UI and accessibility patterns in source.', evidence: 'gate.design-system, gate.design-slop' },
  { n: 9, name: 'Render', do: 'Open the real pages in a browser at 320, 768 and 1280 px; screenshot each.', evidence: 'gate.design-render' },
  { n: 10, name: 'Critique', do: 'Score with evidence: every finding names the file or element, the measurement and the fix.', evidence: 'design critique' },
  { n: 11, name: 'Iterate', do: 'Fix every P0–P2 finding; re-run steps 8–10. A green build is not a finished design.', evidence: 'design check' },
  { n: 12, name: 'Baseline', do: 'A person approves the screenshots as the reference for later changes.', evidence: 'design baseline (run by a person, outside the agent sandbox)' },
  { n: 13, name: 'Regression', do: 'Later changes are compared with the baseline; an unintended visual change fails.', evidence: 'gate.design-render' },
  { n: 14, name: 'Hand over', do: 'design/system.md, the critique report and the review-only rules for someone other than the author.', evidence: null },
];

export interface ComponentSpec {
  name: string;
  states: string[];
  rules: string[];
}

export const COMPONENTS: readonly ComponentSpec[] = [
  { name: 'Button', states: ['default', 'hover', 'focus-visible', 'active', 'disabled (with reason)', 'loading'], rules: ['Height = size.control-height; label is a verb', 'One primary button per view', 'Destructive actions use color.destructive and confirm or undo'] },
  { name: 'Text field / select', states: ['default', 'focus-visible', 'filled', 'error (message below, announced)', 'disabled', 'read-only'], rules: ['Visible label tied to the field; never placeholder-only', 'Keep the value after a failed submit'] },
  { name: 'Table', states: ['loading (skeleton rows)', 'empty (what to do next)', 'error (retry)', 'paged', 'row selected'], rules: ['Server-side paging and totals for large data', 'Numbers right-aligned; dates in the locale format', 'Sticky header; long text wraps, does not widen the page'] },
  { name: 'Card / panel', states: ['default', 'loading', 'error'], rules: ['No cards inside cards; separate with space and headings', 'Elevation from the tokens, no coloured glow'] },
  { name: 'Dialog', states: ['open (focus moves in)', 'busy', 'error', 'closed (focus returns)'], rules: ['Title says the action; buttons repeat it', 'Escape closes unless data would be lost; never stack dialogs'] },
  { name: 'Alert / toast', states: ['info', 'success', 'warning', 'error'], rules: ['Status in words and an icon, not colour alone', 'Errors stay until dismissed; never toast-only for important outcomes'] },
  { name: 'Navigation', states: ['current', 'hover', 'focus-visible', 'collapsed'], rules: ['The current location is marked in text or shape, not colour alone', 'Same place on every screen'] },
  { name: 'Page states', states: ['empty', 'loading', 'error', 'no permission', 'offline'], rules: ['Each state says what happened and what to do next', 'Skeletons are the size of the final content'] },
];
