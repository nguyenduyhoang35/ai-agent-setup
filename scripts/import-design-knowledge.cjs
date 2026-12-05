#!/usr/bin/env node
/**
 * Regenerates src/core/design/data/uupm.json from a checkout of ui-ux-pro-max-skill (MIT,
 * Copyright (c) 2024 Next Level Builder). Every record keeps its file and row ("No" column, or the
 * line for google-fonts.csv) so a reader can find the original. Nothing is rewritten here: wording
 * stays as published; curation (what the toolkit recommends) happens in TypeScript.
 *
 *   node scripts/import-design-knowledge.cjs <ui-ux-pro-max-skill checkout> [commit]
 */
const { readFileSync, readdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');

const OUT = join(__dirname, '..', 'src', 'core', 'design', 'data', 'uupm.json');

/** RFC 4180: quoted fields may hold commas, quotes ("") and newlines. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      row.push(field);
      if (row.some((value) => value !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows;
  return body.map((values, line) => ({ line: line + 2, get: (name) => (values[header.indexOf(name)] ?? '').trim() }));
}

const list = (value, separator = ',') => value.split(separator).map((item) => item.trim()).filter(Boolean);
const keywords = (...values) => [...new Set(values.flatMap((value) => list(value.toLowerCase())))];

function main() {
  const [checkout, commitArg] = process.argv.slice(2);
  if (!checkout) {
    process.stderr.write('Usage: node scripts/import-design-knowledge.cjs <ui-ux-pro-max-skill checkout> [commit]\n');
    process.exit(2);
  }
  const dir = join(checkout, 'src', 'ui-ux-pro-max', 'data');
  const csv = (file) => parseCsv(readFileSync(join(dir, file), 'utf8'));
  const commit = commitArg ?? execFileSync('git', ['-C', checkout, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();

  const colors = new Map(csv('colors.csv').map((row) => [row.get('No'), row]));
  const reasoning = new Map(csv('ui-reasoning.csv').map((row) => [row.get('No'), row]));
  const products = csv('products.csv').map((row) => {
    const no = Number(row.get('No'));
    const color = colors.get(row.get('No'));
    const why = reasoning.get(row.get('No'));
    if (!color || color.get('Product Type') !== row.get('Product Type')) throw new Error(`colors.csv row ${no} does not match products.csv`);
    if (!why || why.get('UI_Category') !== row.get('Product Type')) throw new Error(`ui-reasoning.csv row ${no} does not match products.csv`);
    const c = (name) => color.get(name);
    return {
      no,
      name: row.get('Product Type'),
      keywords: keywords(row.get('Keywords')),
      style: row.get('Primary Style Recommendation'),
      secondaryStyles: list(row.get('Secondary Styles')),
      landing: row.get('Landing Page Pattern'),
      dashboard: row.get('Dashboard Style (if applicable)'),
      colorFocus: row.get('Color Palette Focus'),
      considerations: row.get('Key Considerations'),
      palette: {
        primary: c('Primary'), onPrimary: c('On Primary'), secondary: c('Secondary'), onSecondary: c('On Secondary'),
        accent: c('Accent'), onAccent: c('On Accent'), background: c('Background'), foreground: c('Foreground'),
        card: c('Card'), cardForeground: c('Card Foreground'), muted: c('Muted'), mutedForeground: c('Muted Foreground'),
        border: c('Border'), destructive: c('Destructive'), onDestructive: c('On Destructive'), ring: c('Ring'),
      },
      paletteNotes: c('Notes'),
      typographyMood: why.get('Typography_Mood'),
      keyEffects: why.get('Key_Effects'),
      antiPatterns: list(why.get('Anti_Patterns'), '+'),
      severity: why.get('Severity'),
    };
  });

  const fonts = {};
  for (const row of csv('google-fonts.csv')) fonts[row.get('Family')] = list(row.get('Subsets'), '|').join('|');

  const pairings = csv('typography.csv').map((row) => ({
    no: Number(row.get('No')),
    name: row.get('Font Pairing Name'),
    category: row.get('Category'),
    heading: row.get('Heading Font'),
    body: row.get('Body Font'),
    mood: keywords(row.get('Mood/Style Keywords')),
    bestFor: row.get('Best For'),
    notes: row.get('Notes'),
  }));

  const styles = csv('styles.csv').map((row) => ({
    no: Number(row.get('No')),
    id: row.get('Style ID'),
    name: row.get('Style Category'),
    type: row.get('Type'),
    keywords: keywords(row.get('Keywords')),
    effects: row.get('Effects & Animation'),
    bestFor: row.get('Best For'),
    avoidFor: row.get('Do Not Use For'),
    accessibility: row.get('Accessibility'),
    performance: row.get('Performance'),
    checklist: row.get('Implementation Checklist'),
    status: row.get('Status') || 'active',
  }));

  const guideline = (row) => ({
    no: Number(row.get('No')),
    category: row.get('Category'),
    issue: row.get('Issue'),
    platform: row.get('Platform'),
    description: row.get('Description'),
    do: row.get('Do'),
    dont: row.get("Don't"),
    severity: row.get('Severity'),
  });
  const ux = csv('ux-guidelines.csv').map(guideline);
  const app = csv('app-interface.csv').map(guideline);

  const charts = csv('charts.csv').map((row) => ({
    no: Number(row.get('No')),
    dataType: row.get('Data Type'),
    keywords: keywords(row.get('Keywords')),
    best: row.get('Best Chart Type'),
    alternatives: row.get('Secondary Options'),
    when: row.get('When to Use'),
    whenNot: row.get('When NOT to Use'),
    volume: row.get('Data Volume Threshold'),
    color: row.get('Color Guidance'),
    accessibility: row.get('Accessibility Notes'),
    fallback: row.get('A11y Fallback'),
  }));

  const landing = csv('landing.csv').map((row) => ({
    no: Number(row.get('No')),
    name: row.get('Pattern Name'),
    keywords: keywords(row.get('Keywords')),
    sections: row.get('Section Order'),
    cta: row.get('Primary CTA Placement'),
    color: row.get('Color Strategy'),
    conversion: row.get('Conversion Optimization'),
  }));

  const motion = csv('motion.csv').map((row) => ({
    no: Number(row.get('No')),
    category: row.get('Category'),
    intensity: row.get('Intensity Tier'),
    keywords: keywords(row.get('Keywords')),
    trigger: row.get('Trigger'),
    duration: row.get('Duration'),
    easing: row.get('Easing'),
    do: row.get('Do'),
    dont: row.get("Don't"),
  }));

  const stacks = {};
  for (const file of readdirSync(join(dir, 'stacks')).filter((name) => name.endsWith('.csv')).sort()) {
    stacks[file.slice(0, -4)] = csv(join('stacks', file)).map((row) => ({
      no: Number(row.get('No')),
      category: row.get('Category'),
      guideline: row.get('Guideline'),
      do: row.get('Do'),
      dont: row.get("Don't"),
      severity: row.get('Severity'),
      docs: row.get('Docs URL'),
    }));
  }

  const data = {
    source: { name: 'ui-ux-pro-max-skill', commit, path: 'src/ui-ux-pro-max/data', license: 'MIT', copyright: 'Copyright (c) 2024 Next Level Builder' },
    products, pairings, fonts, styles, ux, app, charts, landing, motion, stacks,
  };
  writeFileSync(OUT, `${JSON.stringify(data)}\n`);
  const counts = Object.entries(data).filter(([, value]) => typeof value === 'object' && key(value)).map(([name, value]) => `${name} ${key(value)}`);
  process.stdout.write(`Wrote ${OUT} (${counts.join(', ')})\n`);
}

const key = (value) => (Array.isArray(value) ? value.length : Object.keys(value).length);

main();
