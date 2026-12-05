import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ProviderStatus } from '../../core/context-intel';
import { readProjectFile } from '../../shared/project-fs';
import { builtinProvider } from './graph';
import { graphifyProvider } from './graphify';
import { listOutputs, OUTPUTS_DIR } from './outputs';

export const BUILTIN_RUNTIME = 'builtin-runtime';
export const CONTEXT_MODE = 'context-mode';

/** Where a host keeps the MCP servers, hooks and plugins it loads: project files, then the user's. */
const PROJECT_HOST_FILES = ['.mcp.json', '.claude/settings.json', '.claude/settings.local.json', '.codex/config.toml'];
const USER_HOST_FILES = ['.claude/settings.json', '.claude.json', '.codex/config.toml', '.claude/plugins/installed_plugins.json'];

const mentions = (content: string | null) => content !== null && /context[-_]mode/i.test(content);

const readUserFile = (path: string): string | null => {
  try {
    return readFileSync(join(process.env.HOME || homedir(), path), 'utf8');
  } catch {
    return null;
  }
};

/**
 * Files that load context-mode, found by name only (contents are not printed). That tool runs code
 * through its own MCP server, outside the commands the policy hook sees, so the toolkit reports it
 * as a conflict instead of working with it.
 */
export function contextModeConfigs(root: string): string[] {
  const found = PROJECT_HOST_FILES.filter((path) => mentions(readProjectFile(root, path)?.toString('utf8') ?? null));
  for (const path of USER_HOST_FILES) if (mentions(readUserFile(path))) found.push(`~/${path}`);
  return found;
}

/** Every context source the toolkit knows, with whether it can be used here and why. */
export function contextProviders(root: string): ProviderStatus[] {
  const { outputs } = listOutputs(root);
  const conflicts = contextModeConfigs(root);
  return [
    builtinProvider.status(root),
    graphifyProvider.status(root),
    { id: BUILTIN_RUNTIME, kind: 'context-runtime', origin: 'built-in', available: true, detail: `\`context run\` keeps large command output in ${OUTPUTS_DIR} (${outputs.length} stored), redacted, searchable; the command runs through the host's shell tool, so policy hooks see it` },
    {
      id: CONTEXT_MODE,
      kind: 'context-runtime',
      origin: 'external',
      available: false,
      detail: conflicts.length
        ? `CONFLICT: loaded by ${conflicts.join(', ')}. It runs code through its own tool rather than the host's shell, and it is not redistributable (Elastic License 2.0). The toolkit never enables it; use one context runtime, not both`
        : 'not configured; the toolkit never installs or enables it (Elastic License 2.0; runs code through its own tool rather than the host shell)',
    },
  ];
}
