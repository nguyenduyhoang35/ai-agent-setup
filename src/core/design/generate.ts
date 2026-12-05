import { cssValue, flattenTokens, type TokenTree } from './tokens';

/**
 * Stack-specific files generated from design/tokens.json, so components read the same values in every
 * framework. Each file says it is generated; edit the tokens, then run design init --refresh-stack.
 */
export type StackOutput = 'tailwind' | 'shadcn' | 'antd' | 'theme-ts';

const HEADER = 'Generated from design/tokens.json by create-ai-agent-setup design; edit the tokens, not this file.';

const leaves = (tree: TokenTree) => new Map(flattenTokens(tree).map((token) => [token.name, cssValue(token.type, token.value)]));

/** Tailwind CSS v4 `@theme`: utilities such as bg-primary, text-foreground, font-heading, rounded-md. */
export function tailwindTheme(tree: TokenTree): string {
  const lines = flattenTokens(tree).flatMap(({ name, type, value }) => {
    const [group, key] = name.split('.') as [string, string | undefined];
    const css = cssValue(type, value);
    const prefix: Record<string, string> = { color: 'color', font: 'font', 'font-size': 'text', 'font-weight': 'font-weight', 'line-height': 'leading', space: 'spacing', radius: 'radius', breakpoint: 'breakpoint', duration: 'duration', easing: 'ease' };
    const mapped = prefix[group];
    return mapped && key ? [`  --${mapped}-${key}: ${css};`] : [];
  });
  return `/* ${HEADER} */\n@theme {\n${lines.join('\n')}\n}\n`;
}

/** shadcn/ui variables (`--primary`, `--primary-foreground`, …) mapped from the token roles. */
export function shadcnTheme(tree: TokenTree): string {
  const values = leaves(tree);
  const pick = (...names: string[]) => names.map((name) => values.get(name)).find((value) => value !== undefined);
  const roles: Array<[string, string | undefined]> = [
    ['background', pick('color.background')],
    ['foreground', pick('color.foreground')],
    ['card', pick('color.card', 'color.background')],
    ['card-foreground', pick('color.card-foreground', 'color.foreground')],
    ['popover', pick('color.card', 'color.background')],
    ['popover-foreground', pick('color.card-foreground', 'color.foreground')],
    ['primary', pick('color.primary')],
    ['primary-foreground', pick('color.on-primary')],
    ['secondary', pick('color.secondary', 'color.accent')],
    ['secondary-foreground', pick('color.on-secondary', 'color.on-accent')],
    ['muted', pick('color.muted', 'color.background')],
    ['muted-foreground', pick('color.muted-foreground')],
    ['accent', pick('color.accent')],
    ['accent-foreground', pick('color.on-accent')],
    ['destructive', pick('color.destructive')],
    ['destructive-foreground', pick('color.on-destructive')],
    ['border', pick('color.border')],
    ['input', pick('color.border')],
    ['ring', pick('color.ring', 'color.primary')],
    ['radius', pick('radius.md')],
  ];
  const lines = roles.filter(([, value]) => value !== undefined).map(([name, value]) => `  --${name}: ${value};`);
  return `/* ${HEADER} */\n:root {\n${lines.join('\n')}\n}\n`;
}

/** Ant Design `ConfigProvider theme` object. */
export function antdTheme(tree: TokenTree): string {
  const values = leaves(tree);
  const number = (name: string) => Number.parseFloat(values.get(name) ?? '');
  const token: Record<string, string | number> = {};
  const set = (key: string, value: string | number | undefined) => {
    if (value !== undefined && !(typeof value === 'number' && Number.isNaN(value))) token[key] = value;
  };
  set('colorPrimary', values.get('color.primary'));
  set('colorText', values.get('color.foreground'));
  set('colorTextSecondary', values.get('color.muted-foreground'));
  set('colorBgLayout', values.get('color.background'));
  set('colorBgContainer', values.get('color.card') ?? values.get('color.background'));
  set('colorBorder', values.get('color.border'));
  set('colorError', values.get('color.destructive'));
  set('colorLink', values.get('color.primary'));
  set('fontFamily', values.get('font.body'));
  set('fontSize', number('font-size.body'));
  set('borderRadius', number('radius.md'));
  set('borderRadiusSM', number('radius.sm'));
  set('controlHeight', number('size.control-height'));
  set('motionDurationMid', values.has('duration.base') ? `${number('duration.base') / 1000}s` : undefined);
  return `${JSON.stringify({ $comment: HEADER, token }, null, 2)}\n`;
}

/** A typed theme object for React Native, Expo or any JS consumer. */
export function themeModule(tree: TokenTree): string {
  const theme: Record<string, Record<string, string | number>> = {};
  for (const { name, type, value } of flattenTokens(tree)) {
    const [group, key] = name.split('.') as [string, string];
    const css = cssValue(type, value);
    const numeric = /^-?\d+(\.\d+)?(px|ms)?$/.test(css) ? Number.parseFloat(css) : css;
    (theme[group] ??= {})[key] = numeric;
  }
  return `// ${HEADER}\nexport const theme = ${JSON.stringify(theme, null, 2)} as const;\n\nexport type Theme = typeof theme;\n`;
}

export const STACK_OUTPUTS: Record<StackOutput, { file: string; render: (tree: TokenTree) => string }> = {
  tailwind: { file: 'design/tailwind.css', render: tailwindTheme },
  shadcn: { file: 'design/shadcn.css', render: shadcnTheme },
  antd: { file: 'design/antd-theme.json', render: antdTheme },
  'theme-ts': { file: 'design/theme.ts', render: themeModule },
};

/** Which generated files suit a stack (by name or keyword). */
export function stackOutputs(stack: string | undefined): StackOutput[] {
  const name = stack?.toLowerCase() ?? '';
  if (/antd|ant design|pro-components/.test(name)) return ['antd'];
  if (/react-native|react native|expo|mobile/.test(name)) return ['theme-ts'];
  if (/shadcn/.test(name)) return ['shadcn', 'tailwind'];
  if (/tailwind|next|react|vite|astro|svelte|vue|nuxt|html/.test(name)) return ['tailwind'];
  return [];
}
