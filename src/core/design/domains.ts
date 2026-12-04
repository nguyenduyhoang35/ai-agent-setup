import type { KnowledgeDocument } from './catalog';
import type { Source } from './knowledge';

/**
 * Platform and domain guidance, written for this toolkit. Platform guidelines are summarised in our
 * own words and cite the official page; no text is copied from Apple, Google or Microsoft.
 */
export type Density = 'compact' | 'comfortable' | 'spacious';
export type MotionLevel = 'minimal' | 'subtle' | 'expressive';

export interface DomainProfile {
  id: string;
  name: string;
  /** Words in a brief or a product type that point to this domain. */
  signals: string[];
  /** Curated product ids that belong to the domain. */
  products: string[];
  density: Density;
  motion: MotionLevel;
  /** Ordered: the first principle wins a conflict. */
  principles: string[];
  /** Layout and component patterns that serve the domain. */
  patterns: string[];
  /** Choices that look fine in a mock-up but fail the people who use the product. */
  avoid: string[];
  source: Source;
}

export interface PlatformGuide {
  id: 'web' | 'ios' | 'android' | 'desktop';
  name: string;
  signals: string[];
  minTarget: string;
  rules: string[];
  source: Source;
}

const OWN: Source = { name: 'ai-agent-setup', ref: 'src/core/design/domains.ts (written for the toolkit)', license: 'MIT' };
const cite = (name: string, url: string): Source => ({ name, ref: url, license: 'cited, summarised in own words' });

export const DOMAINS: readonly DomainProfile[] = [
  {
    id: 'legal-gov',
    name: 'LegalTech, government and court systems',
    signals: ['court', 'judge', 'case', 'docket', 'legal', 'law', 'government', 'ministry', 'agency', 'citizen', 'permit', 'compliance', 'tòa', 'án', 'vụ', 'hồ', 'sơ', 'thụ', 'lý', 'đơn', 'thẩm', 'phán', 'công', 'dân', 'hành', 'chính'],
    products: ['government', 'legal'],
    density: 'compact',
    motion: 'minimal',
    principles: [
      'Efficiency for daily operators beats first impressions: optimise the tenth hour of use, not the first minute.',
      'Every number and status must be exact and traceable: show the source record, the date it changed and who changed it.',
      'State is shown in words (and an icon), never by colour alone: Đang giải quyết, Quá hạn, Đã trả lại.',
      'Irreversible actions (issue, sign, send, delete) name what will happen and ask once; reversible ones just happen with undo.',
      'Plain, formal language; legal terms as the law writes them; no marketing tone.',
    ],
    patterns: [
      'List → detail with the filters kept when going back; filters in the URL so a view can be shared.',
      'Server-side pagination and totals; sticky table header; right-aligned numbers; dates as dd/MM/yyyy.',
      'Keyboard paths for frequent work: search focus, next/previous record, save.',
      'Document-centred detail: the file or decision is the main column, metadata and history beside it.',
      'Empty, loading and error states that say what to do next (who to ask, which permission is missing).',
      'Print and export views that match what is on screen.',
    ],
    avoid: ['Hero banners, illustrations and decorative gradients on working screens', 'Card grids where a table compares rows better', 'Hidden actions behind hover only', 'Modals that stack', 'Toast-only confirmation of legally significant actions'],
    source: OWN,
  },
  {
    id: 'enterprise',
    name: 'Enterprise SaaS and admin tools',
    signals: ['admin', 'b2b', 'saas', 'erp', 'crm', 'internal', 'backoffice', 'workflow', 'approval', 'tenant', 'quản', 'trị'],
    products: ['saas', 'productivity', 'fintech', 'healthcare'],
    density: 'comfortable',
    motion: 'subtle',
    principles: [
      'Consistency across screens is the main usability feature: one table, one form layout, one way to confirm.',
      'Progressive disclosure: common fields first, advanced ones behind a clear toggle.',
      'Bulk actions and saved views for repetitive work.',
      'Permissions are visible: a disabled action says why.',
    ],
    patterns: ['App shell with a stable side navigation', 'Data table with column chooser, filters and bulk actions', 'Forms in one column with inline validation', 'Settings grouped by task, not by data model'],
    avoid: ['Landing-page styling inside the app', 'Different button styles per page', 'Unlabelled icon-only toolbars'],
    source: OWN,
  },
  {
    id: 'dashboard',
    name: 'Dashboards and data products',
    signals: ['dashboard', 'kpi', 'metric', 'analytics', 'report', 'chart', 'monitoring', 'statistics', 'thống', 'kê', 'báo', 'cáo'],
    products: ['analytics-dashboard'],
    density: 'compact',
    motion: 'minimal',
    principles: [
      'Answer the question first: the most important number, its period and its comparison, top left.',
      'Every figure can be opened to the records behind it, and says how it is computed.',
      'Colour encodes data or alerts only; chrome stays neutral.',
      'Same scale and period across a row of charts unless labelled otherwise.',
    ],
    patterns: ['KPI row → trend → breakdown → detail table', 'Chart with a table or text alternative', 'Skeletons sized like the final content', 'Period and scope filters always visible'],
    avoid: ['3D, pie charts with many slices, dual axes without labels', 'Animated counters on load', 'Gradients and glows on cards'],
    source: OWN,
  },
  {
    id: 'ecommerce',
    name: 'E-commerce',
    signals: ['shop', 'store', 'cart', 'checkout', 'product', 'catalog', 'retail', 'order', 'buy'],
    products: ['ecommerce'],
    density: 'comfortable',
    motion: 'subtle',
    principles: ['Price, availability and delivery are never hidden.', 'Checkout is short, guest-friendly and keeps input on error.', 'Product imagery carries the colour; interface stays quiet.'],
    patterns: ['Filterable product grid', 'Sticky add-to-cart on mobile', 'Order summary always visible during checkout'],
    avoid: ['Fake urgency timers', 'Pre-ticked add-ons', 'Carousels as the only way to see products'],
    source: OWN,
  },
  {
    id: 'marketing',
    name: 'Landing pages and marketing sites',
    signals: ['landing', 'marketing', 'website', 'homepage', 'launch', 'campaign', 'waitlist', 'pricing', 'portfolio'],
    products: ['portfolio'],
    density: 'spacious',
    motion: 'expressive',
    principles: ['One page, one goal: a single primary action repeated where intent peaks.', 'Specific claims with proof (numbers, names, screenshots) instead of adjectives.', 'An art direction that belongs to this brand, not the default template.'],
    patterns: ['Hero with the product visible', 'Proof near the claim', 'FAQ that answers objections'],
    avoid: ['Purple-to-blue gradient heroes, glowing cards and eyebrow chips (generic generated look)', 'Buzzwords: seamless, supercharge, next-generation', 'Stock 3D blobs'],
    source: OWN,
  },
  {
    id: 'mobile-app',
    name: 'Mobile apps',
    signals: ['mobile', 'ios', 'android', 'app', 'expo', 'flutter', 'react-native', 'swiftui', 'compose'],
    products: ['education'],
    density: 'comfortable',
    motion: 'subtle',
    principles: ['Thumb reach first: primary actions at the bottom.', 'Follow the platform conventions people already know.', 'Work offline or say clearly that it cannot.'],
    patterns: ['Tab bar for 3–5 top destinations', 'Sheets for short tasks', 'Pull to refresh where lists change'],
    avoid: ['Web-style hover affordances', 'Custom gestures without a visible alternative'],
    source: OWN,
  },
  {
    id: 'devtools',
    name: 'Developer tools and data platforms',
    signals: ['developer', 'devtools', 'api', 'sdk', 'cli', 'terminal', 'logs', 'pipeline', 'database', 'query', 'observability'],
    products: [],
    density: 'compact',
    motion: 'minimal',
    principles: ['Text is the interface: monospace for code and ids, copy buttons on every identifier.', 'Show exact errors and the command to reproduce.', 'Keyboard first; command palette.'],
    patterns: ['Split view: list and inspector', 'Logs with filters and timestamps in UTC and local time', 'Docs next to the feature'],
    avoid: ['Decorative terminal animations', 'Truncated ids without a copy action'],
    source: OWN,
  },
  {
    id: 'web3',
    name: 'Web3 and crypto',
    signals: ['web3', 'crypto', 'blockchain', 'defi', 'nft', 'wallet', 'token', 'dao', 'onchain'],
    products: [],
    density: 'comfortable',
    motion: 'subtle',
    principles: ['Every transaction shows network, fee, amount and recipient before signing.', 'Irreversibility is stated plainly.', 'Addresses can be copied and checked (checksum, ENS).'],
    patterns: ['Transaction review step', 'Pending, confirmed and failed states with a link to the explorer'],
    avoid: ['Neon-on-black as the default identity', 'Hiding fees until the wallet prompt'],
    source: OWN,
  },
];

export const PLATFORMS: readonly PlatformGuide[] = [
  {
    id: 'web',
    name: 'Web',
    signals: ['web', 'website', 'browser', 'react', 'next', 'vue', 'html'],
    minTarget: '24×24 CSS px (WCAG 2.5.8); 44×44 for primary touch actions',
    rules: ['Content reflows at 320 CSS px without sideways scrolling.', 'Visible focus on every control; tab order follows reading order.', 'Respect prefers-reduced-motion and prefers-color-scheme when a dark theme exists.', 'Links look like links; buttons do actions.'],
    source: cite('WCAG 2.2', 'https://www.w3.org/TR/WCAG22/'),
  },
  {
    id: 'ios',
    name: 'iOS / iPadOS',
    signals: ['ios', 'iphone', 'ipad', 'swiftui', 'uikit'],
    minTarget: '44×44 pt',
    rules: ['Use the system font and Dynamic Type so text follows the reader’s size setting.', 'Keep content inside safe areas; avoid the home indicator and the notch.', 'Navigation: tab bar for top-level areas, navigation stack for depth, sheets for focused tasks.', 'Use system controls and colours that adapt to Dark Mode and Increase Contrast.'],
    source: cite('Apple Human Interface Guidelines', 'https://developer.apple.com/design/human-interface-guidelines/'),
  },
  {
    id: 'android',
    name: 'Android',
    signals: ['android', 'compose', 'material', 'kotlin'],
    minTarget: '48×48 dp',
    rules: ['Follow Material 3 components and its type scale; support font scaling up to 200%.', 'Handle edge-to-edge layout with window insets.', 'Back navigation predictable: system back leaves the current screen or closes the sheet.', 'Use dynamic colour only when the brand allows it; keep contrast checked.'],
    source: cite('Material Design 3', 'https://m3.material.io/'),
  },
  {
    id: 'desktop',
    name: 'Desktop (Windows, macOS, Electron)',
    signals: ['desktop', 'electron', 'tauri', 'windows', 'macos', 'wpf', 'winui'],
    minTarget: '24×24 px with a pointer; larger in touch mode',
    rules: ['Menus and keyboard shortcuts for every frequent command.', 'Resizable windows keep the layout usable at small sizes.', 'Respect system theme and high-contrast modes.'],
    source: cite('Microsoft Fluent 2 / Apple HIG (macOS)', 'https://fluent2.microsoft.design/'),
  },
];

const words = (text: string): Set<string> => new Set(text.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter(Boolean));

/** The domain for a brief: the curated product decides first, then the words of the brief. */
export function detectDomain(brief: string, productId: string | null): { domain: DomainProfile | null; matched: string[] } {
  const fromProduct = productId ? DOMAINS.find((domain) => domain.products.includes(productId)) : undefined;
  const tokens = words(brief);
  const scored = DOMAINS.map((domain) => ({ domain, matched: domain.signals.filter((signal) => tokens.has(signal)) })).sort((a, b) => b.matched.length - a.matched.length);
  const best = scored[0]!;
  if (fromProduct) {
    const own = scored.find((item) => item.domain === fromProduct)!;
    return best.matched.length > own.matched.length + 1 ? best : own;
  }
  return best.matched.length ? best : { domain: null, matched: [] };
}

export function detectPlatform(brief: string, stack?: string): PlatformGuide {
  const tokens = words(`${brief} ${stack ?? ''}`);
  return PLATFORMS.filter((platform) => platform.id !== 'web').find((platform) => platform.signals.some((signal) => tokens.has(signal))) ?? PLATFORMS[0]!;
}

/** Domain and platform guidance as search documents. */
export function guidanceDocuments(): KnowledgeDocument[] {
  return [
    ...DOMAINS.map((domain) => ({ id: `domain.${domain.id}`, domain: 'domain' as const, title: domain.name, text: [domain.signals.join(', '), ...domain.principles, ...domain.patterns, `avoid: ${domain.avoid.join('; ')}`].join(' · '), tags: [domain.density, domain.motion], source: domain.source })),
    ...PLATFORMS.map((platform) => ({ id: `platform.${platform.id}`, domain: 'platform' as const, title: platform.name, text: [platform.signals.join(', '), `targets ${platform.minTarget}`, ...platform.rules].join(' · '), tags: [platform.id], source: platform.source })),
  ];
}
