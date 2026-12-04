import { describe, expect, it } from 'vitest';
import { buildTokens, checkTokens, contrastRatio, CONTRAST_PAIRS, flattenTokens, matchProducts, normalizeHex, offTokenColors, PAIRINGS, PRODUCTS, recommendDesign, RULES, supportsLocale, tokensToCss } from '../../src/core/design';
import { probeFrame, probePage, readProbe } from '../../src/quality';

describe('Design Core: colour', () => {
  it('should compute WCAG contrast ratios and never round a failing ratio up to 4.5', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBe(21);
    expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBe(1);
    expect(contrastRatio('#777777', '#FFFFFF')).toBe(4.47);
    expect(contrastRatio('#767676', '#FFFFFF')).toBe(4.54);
  });

  it('should normalise hex colours and reject anything else', () => {
    expect(normalizeHex('#abc')).toBe('#AABBCC');
    expect(normalizeHex('#aabbccdd')).toBe('#AABBCC');
    expect(normalizeHex('red')).toBeNull();
  });
});

describe('Design Core: knowledge', () => {
  it('should give every product, pairing and rule a source and a licence', () => {
    for (const record of [...PRODUCTS, ...PAIRINGS, ...RULES]) {
      expect(record.source.name, record.id).not.toBe('');
      expect(record.source.ref, record.id).not.toBe('');
      expect(record.source.license, record.id).not.toBe('');
    }
    for (const product of PRODUCTS) expect(product.rationale.length, product.id).toBeGreaterThan(20);
  });

  it('should ship only palettes whose text meets 4.5:1 on its surface (checked, not assumed)', () => {
    for (const product of PRODUCTS) {
      const tokens = buildTokens(recommendDesign('x', { product: product.id }));
      expect(checkTokens(tokens).problems, product.id).toEqual([]);
    }
  });

  it('should only name pairings and fonts that exist in the knowledge base', () => {
    const ids = new Set(PAIRINGS.map((pairing) => pairing.id));
    for (const product of PRODUCTS) for (const id of product.pairings) expect(ids.has(id), `${product.id} → ${id}`).toBe(true);
    for (const pairing of PAIRINGS) expect(Object.keys(pairing.subsets).sort()).toEqual([...new Set([pairing.heading, pairing.body])].sort());
  });
});

describe('Design Core: reasoning', () => {
  it('should pick the product type from the brief, with the words that matched', () => {
    const recommendation = recommendDesign('Clinic app where patients book a doctor appointment');
    expect(recommendation).toMatchObject({ product: { id: 'healthcare' }, confidence: 'high', locale: 'en' });
    expect(recommendation.matches[0]!.matched).toEqual(expect.arrayContaining(['clinic', 'doctor', 'appointment']));
    expect(recommendation.reasons.join('\n')).toMatch(/Product: Healthcare app, from the words/);
  });

  it('should abstain, with no palette and no fonts, when nothing in the brief matches', () => {
    const recommendation = recommendDesign('a thing for people');
    expect(recommendation).toMatchObject({ product: null, confidence: null, pairing: null });
    expect(() => buildTokens(recommendation)).toThrow(/choose a product type/);
  });

  it('should say when two product types tie and ask a person to choose', () => {
    const recommendation = recommendDesign('a course shop');
    expect(recommendation.confidence).toBe('low');
    expect(recommendation.reasons[0]).toMatch(/tied with .*: choose with --product/);
  });

  it('should leave out fonts without the vietnamese subset for Vietnamese content', () => {
    const tech = PAIRINGS.find((pairing) => pairing.id === 'tech-startup')!;
    expect(supportsLocale(tech, 'vi')).toBe(false);
    expect(supportsLocale(tech, 'en')).toBe(true);
    const saas = recommendDesign('Phần mềm saas quản lý công việc', { product: 'saas' });
    expect(saas).toMatchObject({ locale: 'vi', pairing: { id: 'minimal-swiss' } });
    const ecommerce = recommendDesign('Cửa hàng shop bán lẻ', { product: 'ecommerce' });
    expect(ecommerce.pairing?.id).toBe('minimal-swiss');
    expect(ecommerce.reasons.join('\n')).toMatch(/Geometric Modern left out: Outfit has no vietnamese subset/);
  });

  it('should match Vietnamese words and give stack guidance when a stack is named', () => {
    const recommendation = recommendDesign('Cổng thông tin tòa án cho công dân', { stack: 'antd' });
    expect(recommendation).toMatchObject({ product: { id: 'government' }, stack: { stack: 'antd' } });
    expect(recommendation.rules.map((rule) => rule.id)).toContain('forms.keep-input');
    expect(matchProducts('React dashboard of KPI metrics')[0]).toMatchObject({ id: 'analytics-dashboard' });
  });

  it('should refuse an unknown product type instead of guessing', () => {
    expect(() => recommendDesign('x', { product: 'spaceship' })).toThrow(/Unknown product type/);
  });
});

describe('Design Core: tokens', () => {
  const tokens = () => buildTokens(recommendDesign('government citizen portal', { locale: 'vi' }));

  it('should write DTCG tokens that its own check accepts, with sources', () => {
    const tree = tokens();
    expect(checkTokens(tree)).toMatchObject({ problems: [] });
    expect(flattenTokens(tree).find((token) => token.name === 'font-size.body')).toEqual({ name: 'font-size.body', type: 'dimension', value: { value: 16, unit: 'px' } });
    expect(JSON.stringify(tree.$extensions)).toContain('ui-ux-pro-max-skill b37ebc7');
    expect(checkTokens(tree).contrast).toHaveLength(CONTRAST_PAIRS.length);
  });

  it('should fail low contrast, small body text, a missing token, a bad value and a font without Vietnamese', () => {
    const tree = tokens() as { color: Record<string, { $value: unknown }>; font: Record<string, { $value: unknown }>; 'font-size': Record<string, { $value: unknown }> };
    tree.color['muted-foreground']!.$value = '#A0A0A0';
    tree.color.border!.$value = 'grey';
    tree['font-size'].body!.$value = { value: 14, unit: 'px' };
    tree.font.heading!.$value = ['DM Sans'];
    delete tree.color['on-primary'];
    const problems = checkTokens(tree).problems.join('\n');
    expect(problems).toMatch(/contrast color.muted-foreground on color.background is 2\.\d+:1, below 4.5:1/);
    expect(problems).toMatch(/color.border: \$value is not a hex colour/);
    expect(problems).toMatch(/font-size.body is 14px, below 16px/);
    expect(problems).toMatch(/font.heading: "DM Sans" has no vietnamese subset/);
    expect(problems).toMatch(/missing token color.on-primary/);
  });

  it('should write CSS variables for every token', () => {
    const css = tokensToCss(tokens());
    expect(css).toContain('--color-primary: #0F172A;');
    expect(css).toContain('--font-size-body: 16px;');
    expect(css).toContain('--font-body: "Source Sans 3", system-ui, sans-serif;');
  });
});

describe('Design Core: consistency', () => {
  const tokenColors = new Set(['#0F172A', '#FFFFFF']);

  it('should find colour literals outside the tokens, not CSS id selectors or HTML entities', () => {
    const files = [
      { path: 'src/app.css', content: '#app { color: #0f172a; }\n.btn { background: #ff0000; }\n#fff {}\n' },
      { path: 'src/App.tsx', content: 'const style = { color: "#123456" };\nconst text = "&#123;";\n' },
      { path: 'src/allowed.css', content: '.brand { color: #00ff00; } /* design-tokens:allow (partner logo) */\n' },
    ];
    expect(offTokenColors(files, tokenColors)).toEqual([
      { file: 'src/app.css', line: 2, value: '#ff0000' },
      { file: 'src/App.tsx', line: 1, value: '#123456' },
    ]);
  });

  it('should skip the token files, generated folders and other file types', () => {
    const files = [
      { path: 'design/tokens.css', content: 'a { color: #ff0000 }' },
      { path: 'node_modules/x/y.css', content: 'a { color: #ff0000 }' },
      { path: 'README.md', content: 'color: #ff0000' },
    ];
    expect(offTokenColors(files, tokenColors)).toEqual([]);
  });
});

describe('Design gate probe', () => {
  it('should load the page from its own folder and report to the frame around it', () => {
    const page = probePage('<html><head><title>x</title></head><body>hi</body></html>', 'file:///p/src/');
    expect(page).toMatch(/^<html><head><base href="file:\/\/\/p\/src\/"><title>/);
    expect(page).toMatch(/parent\.postMessage\('AAS-PROBE:'.*<\/script><\/body><\/html>$/);
    expect(probeFrame('x.page.html', 320)).toContain('width:320px');
  });

  it('should read only a well-formed probe result', () => {
    const encoded = Buffer.from(JSON.stringify({ width: 320, overflow: 0, small: 2 })).toString('base64');
    expect(readProbe(`<title>AAS-PROBE:${encoded}</title>`)).toEqual({ width: 320, overflow: 0, small: 2 });
    expect(readProbe('<title>pending</title>')).toBeNull();
    expect(readProbe('<title>AAS-PROBE:bm90IGpzb24=</title>')).toBeNull();
  });
});
