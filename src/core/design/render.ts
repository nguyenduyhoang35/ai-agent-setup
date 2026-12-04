import type { DesignRecommendation } from './recommend';
import { SLOP_RULES } from './slop';
import { COMPONENTS, DESIGN_WORKFLOW } from './workflow';

/** design/system.md: the choices, why, the rules to follow, and where each came from. */
export function renderDesignSystem(recommendation: DesignRecommendation): string {
  const { product, pairing, stack, rules } = recommendation;
  const lines = [
    `# Design system${product ? `: ${product.name}` : ''}`,
    '',
    `Brief: ${recommendation.brief}`,
    `Confidence: ${recommendation.confidence ?? 'none (abstained)'} · locale: ${recommendation.locale}`,
    '',
    '## Decisions and reasons',
    '',
    ...recommendation.reasons.map((reason) => `- ${reason}`),
    '',
  ];
  const { direction, domain, platform } = recommendation;
  if (direction) {
    lines.push('## Direction', '', `- Style: ${direction.style}`, `- Density: ${direction.density}; motion: ${direction.motion}`, `- Platform: ${platform.name} (targets ${platform.minTarget})`, ...direction.notes.map((note) => `- ${note}`), '');
  }
  if (domain) {
    lines.push(`## Principles (${domain.name})`, '', 'In order: the first wins a conflict.', '', ...domain.principles.map((item, index) => `${index + 1}. ${item}`), '', '### Patterns', '', ...domain.patterns.map((item) => `- ${item}`), '');
  }
  if (product && pairing) {
    lines.push('## Tokens', '', 'Source of truth: `design/tokens.json` (DTCG). `design/tokens.css` and any stack theme in `design/` are generated from it.', '');
    lines.push(`- Heading font: ${pairing.heading}; body font: ${pairing.body}`, '- Body text 16px, line height 1.5; spacing scale 4, 8, 12, 16, 24, 32, 48 px; radius 4 and 8 px', '- Control height `size.control-height`; text measure at most `size.measure-max`', '- Breakpoints 640, 768, 1024, 1280 px; motion `duration.*` and `easing.*`, off under prefers-reduced-motion', '');
  }
  lines.push('## Components', '', '| Component | States | Rules |', '|---|---|---|');
  for (const component of COMPONENTS) lines.push(`| ${component.name} | ${component.states.join(', ')} | ${component.rules.join('; ')} |`);
  lines.push('');
  lines.push(`## Platform: ${platform.name}`, '', ...platform.rules.map((item) => `- ${item}`), `- Source: ${platform.source.name}, ${platform.source.ref}`, '');
  if (stack) lines.push(`## ${stack.stack}`, '', `Tokens: ${stack.tokens}.`, '', ...stack.guidance.map((item) => `- ${item}`), ...recommendation.stackRules.map((rule) => `- ${rule.guideline}: ${rule.do} (${rule.source.ref})`), '');
  lines.push('## Rules', '', '| Rule | Requirement | Checked by |', '|---|---|---|');
  for (const rule of rules) lines.push(`| ${rule.id} | ${rule.require} | ${rule.check === 'machine' ? 'design gate' : 'review (not the author)'} |`);
  lines.push('');
  if (recommendation.guidelines.length) {
    lines.push('## UX guidelines (high and critical, for this platform)', '', ...recommendation.guidelines.map((item) => `- **${item.issue}** (${item.severity}): ${item.do}. Avoid: ${item.dont}. (${item.source.ref})`), '');
  }
  lines.push('## Avoid', '', ...recommendation.avoid.map((item) => `- ${item}`), ...SLOP_RULES.filter((rule) => rule.category === 'slop' && rule.severity !== 'P3').map((rule) => `- ${rule.name} (gate.design-slop: ${rule.id})`), '');
  lines.push('## Workflow', '', ...DESIGN_WORKFLOW.map((step) => `${step.n}. **${step.name}**: ${step.do}${step.evidence ? ` Evidence: \`${step.evidence}\`.` : ''}`), '');
  lines.push('## Sources', '', ...recommendation.sources.map((source) => `- ${source.name}: ${source.ref} (${source.license})`), '');
  return `${lines.join('\n')}\n`;
}

/** design/preview.html: every token in use, styled only through the CSS variables. */
export function renderPreview(title: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title.replace(/[<&]/g, '')}</title>
<link rel="stylesheet" href="tokens.css">
<style>
  body { margin: 0; background: var(--color-background); color: var(--color-foreground); font-family: var(--font-body); font-size: var(--font-size-body); line-height: 1.5; }
  main { max-width: 960px; margin: 0 auto; padding: var(--space-6) var(--space-4); }
  h1, h2 { font-family: var(--font-heading); margin: 0 0 var(--space-3); }
  h1 { font-size: var(--font-size-h1); } h2 { font-size: var(--font-size-h2); }
  .muted { color: var(--color-muted-foreground); }
  .row { display: flex; flex-wrap: wrap; gap: var(--space-3); margin: var(--space-4) 0; }
  button { font: inherit; min-height: 44px; padding: var(--space-2) var(--space-4); border: 0; border-radius: var(--radius-md); cursor: pointer; }
  button:focus-visible, input:focus-visible { outline: 3px solid var(--color-accent); outline-offset: 2px; }
  .primary { background: var(--color-primary); color: var(--color-on-primary); }
  .accent { background: var(--color-accent); color: var(--color-on-accent); }
  .danger { background: var(--color-destructive); color: var(--color-on-destructive); }
  label { display: block; margin-bottom: var(--space-1); }
  input { font: inherit; width: 100%; max-width: 360px; box-sizing: border-box; padding: var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-sm); }
  .error { color: var(--color-destructive); }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: var(--space-2); border-bottom: 1px solid var(--color-border); }
  td:first-child { overflow-wrap: anywhere; }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
</style>
</head>
<body>
<main>
  <h1>${title.replace(/[<&]/g, '')}</h1>
  <p class="muted">Preview of the design tokens. Every colour, size and space on this page comes from tokens.css.</p>
  <div class="row">
    <button class="primary" type="button">Primary action</button>
    <button class="accent" type="button">Secondary action</button>
    <button class="danger" type="button">Delete</button>
  </div>
  <h2>Form</h2>
  <form>
    <label for="name">Full name</label>
    <input id="name" name="name" aria-describedby="name-error" autocomplete="name">
    <p id="name-error" class="error" role="alert">Enter your full name.</p>
  </form>
  <h2>Table</h2>
  <table>
    <thead><tr><th scope="col">Item</th><th scope="col">Status</th><th scope="col">Updated</th></tr></thead>
    <tbody><tr><td>A long value that must wrap instead of widening the page: averyveryverylongwordwithoutspaces</td><td>Done (text, not colour only)</td><td>04/12/2026</td></tr></tbody>
  </table>
</main>
</body>
</html>
`;
}
