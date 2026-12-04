import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { designRuleFiles, managedBody } from '../../src/adapters/common/design-rules';
import {
  AGENT_IDS,
  buildTokens,
  CATALOG,
  catalogKnowledge,
  checkTokens,
  contrastRatio,
  critique,
  decodePng,
  DesignKnowledgeIndex,
  designInstructions,
  diffImages,
  extractSystem,
  guidanceDocuments,
  isBlocking,
  paletteProblems,
  readColor,
  recommendDesign,
  scanSlop,
  SLOP_RULES,
  STACK_OUTPUTS,
  stackOutputs,
  tokensFromExisting,
  type CritiqueFinding,
} from '../../src/core/design';
import { probeFindings } from '../../src/quality';

describe('Design knowledge base', () => {
  it('should record where the imported catalog came from and under which licence', () => {
    expect(CATALOG.source).toMatchObject({ commit: 'b37ebc7', license: 'MIT' });
    expect(CATALOG.products.length).toBeGreaterThan(150);
    expect(Object.keys(CATALOG.fonts).length).toBeGreaterThan(1000);
  });

  it('should give every searchable document a source with a file and a row', () => {
    const documents = [...catalogKnowledge(), ...guidanceDocuments()];
    expect(documents.length).toBeGreaterThan(500);
    for (const document of documents) {
      expect(document.source.ref, document.id).not.toBe('');
      expect(document.source.license, document.id).not.toBe('');
    }
    expect(new Set(documents.map((document) => document.id)).size).toBe(documents.length);
  });

  it('should find guidance by meaning-bearing words, filtered by domain, in a stable order', () => {
    const index = new DesignKnowledgeIndex([...catalogKnowledge(), ...guidanceDocuments()]);
    const hits = index.search('touch target size', { limit: 5 });
    expect(hits.length).toBe(5);
    expect(hits.map((hit) => hit.document.domain)).toContain('ux');
    expect(index.search('touch target size', { limit: 5 })).toEqual(hits);
    expect(index.search('court', { domain: 'domain' }).map((hit) => hit.document.id)).toContain('domain.legal-gov');
    expect(index.search('zzzz qqqq')).toEqual([]);
  });

  it('should check catalog palettes for contrast instead of trusting them', () => {
    const usable = CATALOG.products.filter((product) => paletteProblems(product.palette).length === 0);
    expect(usable.length).toBeGreaterThan(0);
    for (const product of usable) expect(contrastRatio(product.palette.onPrimary, product.palette.primary), product.name).toBeGreaterThanOrEqual(4.5);
  });
});

describe('Design reasoning with domains and platforms', () => {
  it('should read a Vietnamese court brief as legal/government, web, with Vietnamese-capable fonts', () => {
    const recommendation = recommendDesign('quản lý án cho tòa án');
    expect(recommendation.product?.id).toBe('government');
    expect(recommendation.domain?.id).toBe('legal-gov');
    expect(recommendation.platform.id).toBe('web');
    expect(recommendation.locale).toBe('vi');
    expect(recommendation.reasons.some((reason) => reason.startsWith('Domain: '))).toBe(true);
    expect(recommendation.guidelines.length).toBeGreaterThan(0);
  });

  it('should detect the platform from the brief and still abstain on a vague brief', () => {
    expect(recommendDesign('ios fitness tracker app').platform.id).toBe('ios');
    const vague = recommendDesign('a thing for people');
    expect(vague.product).toBeNull();
    expect(vague.direction).toBeNull();
    expect(vague.guidelines).toEqual([]);
  });

  it('should accept a catalog product chosen by a person and refuse an unknown one', () => {
    const chosen = recommendDesign('anything', { product: 'catalog.1' });
    expect(chosen.product?.id).toBe('catalog.1');
    expect(chosen.confidence).toBe('high');
    expect(() => recommendDesign('anything', { product: 'catalog.99999' })).toThrow(/Unknown product type/);
  });

  it('should add the extended palette only when every pair passes 4.5:1', () => {
    const recommendation = recommendDesign('quản lý án cho tòa án');
    const tokens = buildTokens(recommendation);
    const check = checkTokens(tokens);
    expect(check.problems).toEqual([]);
    expect(Object.keys(tokens.color as object)).toEqual(expect.arrayContaining(recommendation.extendedPalette ? ['secondary', 'card', 'ring'] : []));
    expect(tokens).toHaveProperty('size.control-height');
    expect(tokens).toHaveProperty('duration');
  });
});

describe('Anti-slop rules', () => {
  const scan = (path: string, content: string, allowedFonts?: Set<string>) => scanSlop([{ path, content }], allowedFonts ? { allowedFonts } : {}).findings.map((finding) => finding.rule);

  it('should give every rule a why, a fix and a source', () => {
    for (const rule of SLOP_RULES) {
      expect(rule.why.length, rule.id).toBeGreaterThan(20);
      expect(rule.fix.length, rule.id).toBeGreaterThan(10);
      expect(rule.source.license, rule.id).not.toBe('');
    }
  });

  it.each([
    ['slop.gradient-text', 'a.css', '.t { background: linear-gradient(90deg, #111, #333);\n  background-clip: text; }', '.t { color: var(--color-primary); }'],
    ['slop.generated-gradient', 'a.css', '.hero { background: linear-gradient(135deg, #7C3AED, #6366F1); }', '.hero { background: linear-gradient(135deg, #0F766E, #115E59); }'],
    ['slop.generated-gradient', 'a.tsx', '<div className="bg-gradient-to-r from-purple-500 to-indigo-600" />', '<div className="bg-primary" />'],
    ['slop.side-tab', 'a.tsx', '<div className="border-l-4 border-primary rounded-lg p-4" />', '<div className="border rounded-lg p-4" />'],
    ['slop.glow', 'a.css', '.c { box-shadow: 0 0 24px #8B5CF6; }', '.c { box-shadow: 0 1px 2px #00000033; }'],
    ['slop.marquee', 'a.html', '<marquee>news</marquee>', '<p>news</p>'],
    ['slop.emoji-icon', 'a.tsx', '<button>🚀 Launch</button>', '<button><RocketIcon aria-hidden /> Launch</button>'],
    ['quality.tiny-text', 'a.css', '.x { font-size: 10px; }', '.x { font-size: 14px; }'],
    ['a11y.zoom-disabled', 'a.html', '<meta name="viewport" content="width=device-width, maximum-scale=1">', '<meta name="viewport" content="width=device-width, initial-scale=1">'],
    ['a11y.focus-removed', 'a.css', 'button { outline: none; }', 'button { outline: none; }\nbutton:focus-visible { outline: 3px solid var(--color-ring); }'],
    ['a11y.img-alt', 'a.html', '<img src="x.png">', '<img src="x.png" alt="Court building">'],
    ['a11y.positive-tabindex', 'a.html', '<a tabindex="3" href="#">x</a>', '<a tabindex="0" href="#">x</a>'],
    ['a11y.click-div', 'a.tsx', '<div onClick={open}>Open</div>', '<button onClick={open}>Open</button>'],
    ['quality.transition-all', 'a.css', '.b { transition: all 200ms; }', '.b { transition: opacity 200ms; }'],
    ['slop.bounce-easing', 'a.css', '.b { transition-timing-function: cubic-bezier(0.68, -0.55, 0.27, 1.55); }', '.b { transition-timing-function: cubic-bezier(0.2, 0, 0, 1); }'],
  ])('%s: should flag the bad sample and pass the good one', (rule, path, bad, good) => {
    expect(scan(path, bad)).toContain(rule);
    expect(scan(path, good)).not.toContain(rule);
  });

  it('should not report a default font that the tokens chose deliberately', () => {
    expect(scan('a.css', 'body { font-family: Inter, sans-serif; }')).toContain('slop.overused-font');
    expect(scan('a.css', 'body { font-family: Inter, sans-serif; }', new Set(['Inter']))).not.toContain('slop.overused-font');
  });

  it('should keep allowed lines visible as exceptions, only for the named rule', () => {
    const named = scanSlop([{ path: 'a.css', content: '/* design-slop:allow quality.tiny-text */\n.x { font-size: 10px; }' }]);
    expect(named.findings).toEqual([]);
    expect(named.allowed.map((finding) => finding.rule)).toEqual(['quality.tiny-text']);
    const other = scanSlop([{ path: 'a.css', content: '.x { font-size: 10px; } /* design-slop:allow slop.glow */' }]);
    expect(other.findings.map((finding) => finding.rule)).toEqual(['quality.tiny-text']);
  });

  it('should skip tests, stories, fixtures and minified files', () => {
    for (const path of ['tests/a.css', 'src/a.test.tsx', 'src/Button.stories.tsx', 'fixtures/x.html', 'dist/app.min.css']) expect(scan(path, '.x { font-size: 9px; }'), path).toEqual([]);
  });

  it('should treat P0–P2 as blocking and P3 as advice', () => {
    expect(isBlocking({ severity: 'P2' })).toBe(true);
    expect(isBlocking({ severity: 'P3' })).toBe(false);
  });
});

/** A minimal RGBA PNG with filter 0 rows, built here so the decoder is tested on real bytes. */
function png(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): Buffer {
  const chunk = (type: string, body: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    return Buffer.concat([length, Buffer.from(type, 'latin1'), body, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows: number[] = [];
  for (let y = 0; y < height; y++) {
    rows.push(y % 2 ? 2 : 0);
    for (let x = 0; x < width; x++) {
      const value = pixel(x, y);
      const above = y > 0 ? pixel(x, y - 1) : [0, 0, 0, 0];
      rows.push(...(y % 2 ? value.map((channel, index) => (channel - above[index]! + 256) & 0xff) : value));
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}

describe('Visual regression', () => {
  const white = () => [255, 255, 255, 255] as [number, number, number, number];

  it('should decode PNG rows with filters and refuse what it cannot read', () => {
    const image = decodePng(png(4, 3, (x, y) => [x * 10, y * 20, 7, 255]));
    expect(image).toMatchObject({ width: 4, height: 3 });
    expect([...image!.data.slice((2 * 4 + 3) * 4, (2 * 4 + 3) * 4 + 4)]).toEqual([30, 40, 7, 255]);
    expect(decodePng(Buffer.from('not a png'))).toBeNull();
  });

  it('should count changed pixels beyond the tolerance and box them', () => {
    const before = decodePng(png(10, 10, white))!;
    const after = decodePng(png(10, 10, (x, y) => (x >= 2 && x < 4 && y === 5 ? [0, 0, 0, 255] : [250, 250, 250, 255])))!;
    const diff = diffImages(before, after);
    expect(diff).toMatchObject({ sameSize: true, changed: 2, total: 100, ratio: 0.02, box: { x: 2, y: 5, width: 2, height: 1 } });
    expect(diffImages(before, decodePng(png(10, 11, white))!).sameSize).toBe(false);
  });
});

describe('Render probe findings', () => {
  it('should turn measurements into findings with area, severity and fix', () => {
    const findings = probeFindings('design/preview.html', 320, { width: 320, overflow: 40, small: 0, lang: false, issues: { contrast: { n: 1, x: ['p 3.1:1'] } } });
    expect(findings.find((finding) => finding.rule === 'render.overflow')).toMatchObject({ area: 'responsive', severity: 'P1', detail: 'scrolls sideways at 320px (40px too wide)' });
    expect(findings.find((finding) => finding.rule === 'render.lang')?.severity).toBe('P3');
    expect(findings.some((finding) => finding.rule === 'render.contrast' && isBlocking(finding))).toBe(true);
    expect(probeFindings('p.html', 1280, { width: 1280, overflow: 0, small: 0, lang: true, issues: {} })).toEqual([]);
  });
});

describe('Design system generation', () => {
  const tokens = buildTokens(recommendDesign('quản lý án cho tòa án'));

  it('should pick theme outputs by stack, React Native before React', () => {
    expect(stackOutputs('react-native expo')).toEqual(['theme-ts']);
    expect(stackOutputs('Next.js + shadcn/ui')).toEqual(['shadcn', 'tailwind']);
    expect(stackOutputs('React + Ant Design Pro')).toEqual(['antd']);
    expect(stackOutputs(undefined)).toEqual([]);
  });

  it('should generate every theme from the tokens, with no colour that is not in them', () => {
    const colors = new Set(Object.values(tokens.color as Record<string, { $value: string }>).map((token) => token.$value.toUpperCase()));
    for (const [name, output] of Object.entries(STACK_OUTPUTS)) {
      const text = output.render(tokens);
      const hexes = text.match(/#[0-9A-Fa-f]{6}\b/g) ?? [];
      expect(hexes.length, name).toBeGreaterThan(0);
      for (const hex of hexes) expect(colors.has(hex.toUpperCase()), `${name} ${hex}`).toBe(true);
    }
    expect(() => JSON.parse(STACK_OUTPUTS.antd.render(tokens)) as unknown).not.toThrow();
  });
});

describe('Extracting an existing design system', () => {
  const files = [
    { path: 'src/styles.css', content: ':root {\n  --primary: #1D4ED8;\n  --primary-foreground: #FFFFFF;\n  --background: 0 0% 100%;\n  --brand-new: oklch(0.6 0.1 200);\n}\nbody { font-family: "Be Vietnam Pro", sans-serif; font-size: 16px; }\n.card { border-radius: 8px; color: #1D4ED8; }' },
    { path: 'tailwind.config.ts', content: "export default { theme: { extend: { colors: { destructive: '#B91C1C' } } } };" },
    { path: 'tests/x.css', content: ':root { --primary: #FF00FF; }' },
  ];

  it('should read colours in hex, rgb and bare HSL', () => {
    expect(readColor('rgb(29, 78, 216)')).toBe('#1D4ED8');
    expect(readColor('0 0% 100%')).toBe('#FFFFFF');
    expect(readColor('oklch(0.6 0.1 200)')).toBeNull();
  });

  it('should find roles with where they were declared, and list what it could not read', () => {
    const extracted = extractSystem(files);
    expect(extracted.roles.primary).toEqual({ value: '#1D4ED8', from: 'src/styles.css:2 --primary' });
    expect(extracted.roles.onPrimary?.value).toBe('#FFFFFF');
    expect(extracted.roles.background?.value).toBe('#FFFFFF');
    expect(extracted.roles.destructive?.value).toBe('#B91C1C');
    expect(extracted.fonts[0]?.family).toBe('Be Vietnam Pro');
    expect(extracted.unreadable.join()).toMatch(/oklch/);
  });

  it('should keep existing values and fill only the missing roles from the recommendation', () => {
    const base = buildTokens(recommendDesign('quản lý án cho tòa án'));
    const merged = tokensFromExisting(extractSystem(files), base);
    expect((merged.tree.color as Record<string, { $value: string }>).primary!.$value).toBe('#1D4ED8');
    expect(merged.kept.some((item) => item.startsWith('color.primary = #1D4ED8'))).toBe(true);
    expect(merged.filled).toContain('color.accent (recommendation)');
    expect(merged.missing).toEqual([]);
    expect(tokensFromExisting(extractSystem(files), null).missing).toContain('color.accent');
  });
});

describe('Design critique', () => {
  const finding = (severity: CritiqueFinding['severity'], area: CritiqueFinding['area'] = 'anti-slop'): CritiqueFinding => ({ area, rule: 'x', severity, where: 'a.css:1', detail: 'd', fix: 'f', gate: 'gate.design-slop' });
  const all = new Set(['accessibility', 'consistency', 'anti-slop', 'responsive', 'typography'] as const);

  it('should fail on any P0–P2 finding whatever the scores', () => {
    const result = critique([finding('P2')], all);
    expect(result.verdict).toBe('FAIL');
    expect(result.areas.find((area) => area.area === 'anti-slop')?.score).toBe(92);
  });

  it('should pass with advice only, and not score what was not measured', () => {
    expect(critique([finding('P3')], all).verdict).toBe('PASS');
    const partial = critique([], new Set(['anti-slop'] as const));
    expect(partial.verdict).toBe('NOT_VERIFIED');
    expect(partial.areas.find((area) => area.area === 'responsive')?.score).toBeNull();
    expect(partial.areas.find((area) => area.area === 'regression')?.measured).toBe(false);
  });
});

describe('Design instructions for each agent', () => {
  it('should give every agent the same body in its own format', () => {
    const files = designRuleFiles();
    expect(files.map((file) => file.agent)).toEqual([...AGENT_IDS]);
    expect(new Set(files.map((file) => file.bodyHash)).size).toBe(1);
    for (const file of files) expect(managedBody(file.content)).toEqual({ hash: file.bodyHash, body: designInstructions() });
    expect(files.find((file) => file.agent === 'cursor')?.content).toMatch(/^---\ndescription: .+\nglobs: .+\nalwaysApply: false\n---/);
    expect(files.find((file) => file.agent === 'windsurf')?.content).toMatch(/^---\ntrigger: glob\n/);
    expect(files.find((file) => file.agent === 'codex')?.path).toBe('.agents/skills/design-engineering/SKILL.md');
  });

  it('should tell agents the gates decide, and not to edit gates, baseline or allow comments', () => {
    const body = designInstructions();
    expect(body).toMatch(/design check/);
    expect(body).toMatch(/Do not mark design work done from your own judgement/);
    expect(body).toMatch(/design-baseline/);
    expect(managedBody('# my own rules\n')).toBeNull();
  });
});
