/**
 * Design knowledge (ADR-019 draft): a small curated set, every record with its source. Palettes,
 * keywords, font pairings and font subsets come from ui-ux-pro-max-skill (MIT, Copyright (c) 2024
 * Next Level Builder, commit b37ebc7, src/ui-ux-pro-max/data/*.csv; row = the CSV "No" column).
 * Rules cite WCAG 2.2 success criteria. Rationale is written here, not copied.
 */
export interface Source {
  name: string;
  ref: string;
  license: string;
}

export interface Palette {
  primary: string;
  onPrimary: string;
  accent: string;
  onAccent: string;
  background: string;
  foreground: string;
  mutedForeground: string;
  border: string;
  destructive: string;
  onDestructive: string;
}

export interface ProductProfile {
  id: string;
  name: string;
  keywords: string[];
  style: string;
  palette: Palette;
  /** Font pairings in order of preference. */
  pairings: string[];
  rationale: string;
  source: Source;
}

export interface FontPairing {
  id: string;
  name: string;
  heading: string;
  body: string;
  mood: string[];
  /** Subsets each family ships on Google Fonts. */
  subsets: Record<string, string[]>;
  source: Source;
}

export type RuleArea = 'accessibility' | 'layout' | 'interaction' | 'forms' | 'motion' | 'typography' | 'charts' | 'responsive';

export interface DesignRule {
  id: string;
  area: RuleArea;
  /** Product ids it applies to; empty = every product. */
  products: string[];
  require: string;
  rationale: string;
  /** `machine`: a design gate checks it; `review`: a person or a separate reviewer checks it. */
  check: 'machine' | 'review';
  source: Source;
}

export interface StackGuide {
  stack: string;
  keywords: string[];
  tokens: string;
  guidance: string[];
}

const UUPM = (file: string, row: number): Source => ({ name: 'ui-ux-pro-max-skill b37ebc7', ref: `src/ui-ux-pro-max/data/${file} row ${row}`, license: 'MIT' });
const WCAG = (criterion: string): Source => ({ name: 'WCAG 2.2', ref: `Success Criterion ${criterion}`, license: 'W3C (cited, not copied)' });

const palette = (values: string): Palette => {
  const [primary, onPrimary, accent, onAccent, background, foreground, mutedForeground, border, destructive, onDestructive] = values.split(' ') as [string, string, string, string, string, string, string, string, string, string];
  return { primary, onPrimary, accent, onAccent, background, foreground, mutedForeground, border, destructive, onDestructive };
};

/** Palettes: colors.csv (Primary, On Primary, Accent, On Accent, Background, Foreground, Muted Foreground, Border, Destructive, On Destructive). */
export const PRODUCTS: readonly ProductProfile[] = [
  {
    id: 'saas',
    name: 'SaaS (general)',
    keywords: ['app', 'b2b', 'cloud', 'saas', 'software', 'subscription', 'platform', 'workspace'],
    style: 'Flat, clear hierarchy, restrained motion',
    palette: palette('#2563EB #FFFFFF #EA580C #000000 #F8FAFC #1E293B #475569 #E2E8F0 #DC2626 #FFFFFF'),
    pairings: ['minimal-swiss', 'tech-startup'],
    rationale: 'Trust blue for primary actions and one warm accent keep the call to action findable without competing colours.',
    source: UUPM('products.csv, colors.csv', 1),
  },
  {
    id: 'ecommerce',
    name: 'E-commerce',
    keywords: ['buy', 'commerce', 'ecommerce', 'products', 'retail', 'sell', 'shop', 'store', 'cart', 'checkout'],
    style: 'Product-first grid, strong price and cart affordances',
    palette: palette('#059669 #000000 #EA580C #000000 #ECFDF5 #064E3B #475569 #A7F3D0 #DC2626 #FFFFFF'),
    pairings: ['geometric-modern', 'minimal-swiss'],
    rationale: 'Green signals go-ahead for purchase; the accent is kept for sale and urgency labels only.',
    source: UUPM('products.csv, colors.csv', 3),
  },
  {
    id: 'analytics-dashboard',
    name: 'Analytics dashboard',
    keywords: ['kpi', 'metric', 'funnel', 'conversion', 'cohort', 'retention', 'dashboard', 'analytics', 'report', 'chart', 'statistics', 'thống', 'kê', 'báo', 'cáo'],
    style: 'Data-dense, neutral surfaces, colour reserved for data and alerts',
    palette: palette('#1E40AF #FFFFFF #D97706 #000000 #F8FAFC #1E3A8A #475569 #DBEAFE #DC2626 #FFFFFF'),
    pairings: ['minimal-swiss', 'corporate-trust'],
    rationale: 'Neutral surfaces leave colour to the data; a dark primary keeps controls distinct from series colours.',
    source: UUPM('products.csv, colors.csv', 7),
  },
  {
    id: 'healthcare',
    name: 'Healthcare app',
    keywords: ['app', 'clinic', 'health', 'healthcare', 'medical', 'patient', 'doctor', 'hospital', 'appointment'],
    style: 'Calm, high legibility, generous spacing',
    palette: palette('#0891B2 #000000 #059669 #000000 #ECFEFF #164E63 #475569 #A5F3FC #DC2626 #FFFFFF'),
    pairings: ['corporate-trust', 'wellness-calm'],
    rationale: 'Cyan and green read as calm and clinical; legibility matters more than brand flair for patients of every age.',
    source: UUPM('products.csv, colors.csv', 8),
  },
  {
    id: 'education',
    name: 'Educational app',
    keywords: ['course', 'education', 'educational', 'learning', 'school', 'training', 'student', 'lesson', 'quiz'],
    style: 'Friendly, clear progress and feedback',
    palette: palette('#4F46E5 #FFFFFF #EA580C #000000 #EEF2FF #1E1B4B #475569 #C7D2FE #DC2626 #FFFFFF'),
    pairings: ['geometric-modern', 'minimal-swiss'],
    rationale: 'Indigo is focused without being severe; the warm accent marks progress and rewards.',
    source: UUPM('products.csv, colors.csv', 9),
  },
  {
    id: 'government',
    name: 'Government / public service',
    keywords: ['government', 'civic', 'municipal', 'citizen', 'public', 'administration', 'permit', 'tax', 'court', 'ministry', 'tòa', 'án', 'công', 'dân', 'hành', 'chính'],
    style: 'Plain, accessible, high contrast, no decoration',
    palette: palette('#0F172A #FFFFFF #0369A1 #FFFFFF #F8FAFC #020617 #475569 #E2E8F0 #DC2626 #FFFFFF'),
    pairings: ['corporate-trust', 'minimal-swiss'],
    rationale: 'Public services must work for everyone: near-black text and a single blue accent give the highest legibility with no decoration.',
    source: UUPM('products.csv, colors.csv', 13),
  },
  {
    id: 'fintech',
    name: 'Fintech',
    keywords: ['banking', 'finance', 'fintech', 'money', 'payment', 'wallet', 'transfer', 'invest'],
    style: 'Dark surface, precise numbers, explicit confirmations',
    palette: palette('#F59E0B #0F172A #8B5CF6 #000000 #0F172A #F8FAFC #94A3B8 #334155 #EF4444 #000000'),
    pairings: ['minimal-swiss', 'developer-mono'],
    rationale: 'Amber on a dark surface draws the eye to balances and actions; money movements need confirmation states.',
    source: UUPM('products.csv, colors.csv', 14),
  },
  {
    id: 'productivity',
    name: 'Productivity tool',
    keywords: ['collaboration', 'productivity', 'project', 'task', 'tool', 'workflow', 'kanban', 'todo', 'internal', 'admin'],
    style: 'Compact, keyboard-friendly, quiet chrome',
    palette: palette('#0D9488 #000000 #EA580C #000000 #F0FDFA #134E4A #475569 #99F6E4 #DC2626 #FFFFFF'),
    pairings: ['minimal-swiss', 'geometric-modern'],
    rationale: 'People spend hours in these tools: low-saturation surfaces and one action colour reduce fatigue.',
    source: UUPM('products.csv, colors.csv', 16),
  },
  {
    id: 'legal',
    name: 'Legal services',
    keywords: ['law', 'attorney', 'legal', 'case', 'compliance', 'contract', 'firm', 'counsel', 'litigation', 'hồ', 'sơ', 'vụ', 'luật'],
    style: 'Formal, document-centred, conservative colour',
    palette: palette('#1E3A8A #FFFFFF #B45309 #FFFFFF #F8FAFC #0F172A #475569 #CBD5E1 #DC2626 #FFFFFF'),
    pairings: ['corporate-trust', 'classic-elegant'],
    rationale: 'Navy and bronze read as formal and durable; long documents need a calm, readable body face.',
    source: UUPM('products.csv, colors.csv', 40),
  },
  {
    id: 'portfolio',
    name: 'Portfolio / personal',
    keywords: ['creative', 'personal', 'portfolio', 'projects', 'showcase', 'work', 'resume', 'cv'],
    style: 'Content-first, large imagery, minimal interface',
    palette: palette('#18181B #FFFFFF #2563EB #FFFFFF #FAFAFA #09090B #475569 #E4E4E7 #DC2626 #FFFFFF'),
    pairings: ['classic-elegant', 'geometric-modern'],
    rationale: 'Near-monochrome interface lets the work carry the colour.',
    source: UUPM('products.csv, colors.csv', 11),
  },
];

const VI = ['latin', 'latin-ext', 'vietnamese'];

/** Pairings: typography.csv; subsets: google-fonts.csv (Subsets column). */
export const PAIRINGS: readonly FontPairing[] = [
  { id: 'classic-elegant', name: 'Classic Elegant', heading: 'Playfair Display', body: 'Inter', mood: ['elegant', 'premium', 'editorial'], subsets: { 'Playfair Display': ['cyrillic', ...VI], Inter: ['cyrillic', 'greek', ...VI] }, source: UUPM('typography.csv', 1) },
  { id: 'tech-startup', name: 'Tech Startup', heading: 'Space Grotesk', body: 'DM Sans', mood: ['tech', 'modern', 'bold'], subsets: { 'Space Grotesk': VI, 'DM Sans': ['latin', 'latin-ext'] }, source: UUPM('typography.csv', 3) },
  { id: 'minimal-swiss', name: 'Minimal Swiss', heading: 'Inter', body: 'Inter', mood: ['clean', 'neutral', 'dense'], subsets: { Inter: ['cyrillic', 'greek', ...VI] }, source: UUPM('typography.csv', 5) },
  { id: 'wellness-calm', name: 'Wellness Calm', heading: 'Lora', body: 'Raleway', mood: ['calm', 'natural'], subsets: { Lora: ['cyrillic', ...VI], Raleway: ['cyrillic', ...VI] }, source: UUPM('typography.csv', 8) },
  { id: 'developer-mono', name: 'Developer Mono', heading: 'JetBrains Mono', body: 'IBM Plex Sans', mood: ['technical', 'precise'], subsets: { 'JetBrains Mono': ['cyrillic', 'greek', ...VI], 'IBM Plex Sans': ['cyrillic', 'greek', ...VI] }, source: UUPM('typography.csv', 9) },
  { id: 'geometric-modern', name: 'Geometric Modern', heading: 'Outfit', body: 'Work Sans', mood: ['geometric', 'friendly'], subsets: { Outfit: ['latin', 'latin-ext'], 'Work Sans': VI }, source: UUPM('typography.csv', 11) },
  { id: 'corporate-trust', name: 'Corporate Trust', heading: 'Lexend', body: 'Source Sans 3', mood: ['trustworthy', 'accessible', 'readable'], subsets: { Lexend: VI, 'Source Sans 3': ['cyrillic', 'greek', ...VI] }, source: UUPM('typography.csv', 16) },
];

export const RULES: readonly DesignRule[] = [
  { id: 'a11y.contrast-text', area: 'accessibility', products: [], require: 'Text and its background have a contrast ratio of at least 4.5:1 (3:1 for text 24px, or 19px bold, and larger).', rationale: 'Below this, people with low vision or on a bright screen cannot read the text.', check: 'machine', source: WCAG('1.4.3') },
  { id: 'a11y.color-not-only', area: 'accessibility', products: [], require: 'Status and categories are shown by text or an icon as well as by colour.', rationale: 'About 1 in 12 men cannot tell some colours apart.', check: 'review', source: WCAG('1.4.1') },
  { id: 'a11y.focus-visible', area: 'interaction', products: [], require: 'Every interactive control shows a visible focus indicator.', rationale: 'Keyboard users must see where they are.', check: 'review', source: WCAG('2.4.7') },
  { id: 'a11y.target-size', area: 'interaction', products: [], require: 'Pointer targets are at least 24×24 CSS px, or spaced so a 24px circle fits.', rationale: 'Small targets cause mis-taps, especially on touch screens.', check: 'review', source: WCAG('2.5.8') },
  { id: 'a11y.form-labels', area: 'forms', products: [], require: 'Every input has a visible label tied to it, and errors are shown next to the field and announced.', rationale: 'Placeholder-only fields lose their meaning as soon as the user types.', check: 'review', source: WCAG('3.3.2') },
  { id: 'layout.reflow', area: 'responsive', products: [], require: 'No horizontal scrolling at 320 CSS px wide (except data tables and maps).', rationale: 'Content that needs two-way scrolling is hard to read when zoomed or on a phone.', check: 'machine', source: WCAG('1.4.10') },
  { id: 'motion.reduced', area: 'motion', products: [], require: 'Non-essential animation stops when prefers-reduced-motion is set.', rationale: 'Motion can cause dizziness or nausea for people with vestibular disorders.', check: 'review', source: WCAG('2.3.3') },
  { id: 'tokens.only', area: 'layout', products: [], require: 'Colours in source code come from the design tokens, not literal values.', rationale: 'Literal colours drift from the system and bypass the contrast check.', check: 'machine', source: { name: 'ai-agent-setup', ref: 'ADR-019 draft', license: 'MIT' } },
  { id: 'type.body-size', area: 'typography', products: [], require: 'Body text is at least 16px on mobile.', rationale: 'Smaller body text forces zooming and breaks reflow.', check: 'machine', source: { name: 'ai-agent-setup', ref: 'ADR-019 draft (common practice; not a WCAG criterion)', license: 'MIT' } },
  { id: 'type.script-support', area: 'typography', products: [], require: 'Every font family covers the scripts of the content language (for Vietnamese: the vietnamese subset).', rationale: 'A missing subset makes the browser mix fallback glyphs into words, which looks broken.', check: 'machine', source: { name: 'ui-ux-pro-max-skill b37ebc7', ref: 'src/ui-ux-pro-max/data/google-fonts.csv, Subsets column', license: 'MIT' } },
  { id: 'charts.data-table', area: 'charts', products: ['analytics-dashboard', 'government', 'fintech'], require: 'Every chart has the same numbers available as a table or text.', rationale: 'Charts alone are not readable by screen readers and hide exact values.', check: 'review', source: WCAG('1.1.1') },
  { id: 'interaction.confirm-destructive', area: 'interaction', products: ['fintech', 'legal', 'government', 'productivity'], require: 'Irreversible or financial actions ask for confirmation or can be undone.', rationale: 'Mistakes here cost money or legal standing.', check: 'review', source: WCAG('3.3.4') },
  { id: 'forms.keep-input', area: 'forms', products: ['government', 'healthcare', 'legal', 'fintech'], require: 'A failed submit keeps every value the user typed.', rationale: 'Long forms re-typed after an error are abandoned.', check: 'review', source: UUPM('ux-guidelines.csv', 133) },
];

export const STACKS: readonly StackGuide[] = [
  { stack: 'react', keywords: ['react', 'next', 'nextjs', 'vite', 'tsx', 'jsx'], tokens: 'CSS variables generated from design/tokens.json, consumed by Tailwind theme or CSS modules', guidance: ['Map tokens to CSS variables once (:root) and reference var(--color-…) or the Tailwind theme, never hex literals.', 'Use one Button/Input component that reads tokens; do not restyle per page.', 'Respect prefers-reduced-motion in shared transition utilities.'] },
  { stack: 'antd', keywords: ['antd', 'ant design', 'pro-components', 'protable'], tokens: 'ConfigProvider theme.token (colorPrimary, colorText, borderRadius, fontFamily) from design/tokens.json', guidance: ['Set tokens in one ConfigProvider at the app root; do not override colours per component with style={{}}.', 'Use the Table pagination from the server; keep columns memoised.'] },
  { stack: 'vue', keywords: ['vue', 'nuxt'], tokens: 'CSS variables from design/tokens.json in a global stylesheet', guidance: ['Reference var(--color-…) in scoped styles; no literal colours.', 'Expose focus styles in base components.'] },
  { stack: 'react-native', keywords: ['react native', 'react-native', 'expo', 'mobile'], tokens: 'A theme object generated from design/tokens.json (NativeWind theme or StyleSheet constants)', guidance: ['Targets at least 44pt (iOS) / 48dp (Android).', 'Use the theme object; no inline colour literals.'] },
  { stack: 'flutter', keywords: ['flutter', 'dart'], tokens: 'ThemeData / ColorScheme generated from design/tokens.json', guidance: ['Build ColorScheme from tokens; read Theme.of(context) in widgets.', 'Use MediaQuery.textScaler; do not fix text sizes.'] },
  { stack: 'html', keywords: ['html', 'css', 'static', 'landing'], tokens: 'CSS custom properties in :root', guidance: ['Declare tokens as custom properties and use them everywhere.', 'Include <meta name="viewport" content="width=device-width, initial-scale=1">.'] },
];
