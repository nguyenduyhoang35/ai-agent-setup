import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { toCodexServer } from '../../src/adapters/codex/mcp-server';
import { validateCatalog, type ToolEntry } from '../../src/registry';
import { REPO_ROOT } from '../helpers/v1-cli';

/** Checked against the npm registry on 2026-12-03: never published, or unsupported by the publisher. */
const UNUSABLE_PACKAGES = [
  '@anthropic/mcp-playwright',
  '@browserbase/mcp-server',
  '@cloudflare/mcp-server',
  '@exa/mcp-server',
  '@firecrawl/mcp-server',
  '@linear/mcp-server',
  '@modelcontextprotocol/server-github',
  '@modelcontextprotocol/server-slack',
  '@railway/mcp-server',
  '@resend/mcp-server',
  '@stripe/mcp-server',
  '@vercel/mcp',
];

type Server = Record<string, unknown>;
const tools = validateCatalog(join(REPO_ROOT, 'catalog'))
  .loaded.map(({ entry }) => entry)
  .filter((entry): entry is ToolEntry => entry.kind === 'Tool' && entry.type === 'mcp');
const active = tools.filter((tool) => tool.status !== 'deprecated');
const readServers = (path: string): Record<string, Server> =>
  (JSON.parse(readFileSync(join(REPO_ROOT, path), 'utf8')) as { mcpServers: Record<string, Server> }).mcpServers;
const definitionOf = (server: Server): Server => Object.fromEntries(Object.entries(server).filter(([key]) => !key.startsWith('_')));

describe('MCP servers', () => {
  it.each(active.map((tool) => [tool.id, tool] as const))('%s should not point to an unusable package', (_id, tool) => {
    const text = JSON.stringify(tool.mcp);
    expect(UNUSABLE_PACKAGES.filter((name) => new RegExp(`"${name}(@[^"]*)?"`).test(text))).toEqual([]);
  });

  it.each(['.claude', 'templates/.claude'])('%s should list the same servers as the catalog', (folder) => {
    const expected = Object.fromEntries(active.map((tool) => [tool.id.replace('tool.mcp-', ''), tool.mcp]));
    const full = readServers(`${folder}/mcp-configs/mcp-servers.json`);
    const minimal = readServers(`${folder}/mcp-configs/mcp-servers.minimal.json`);

    expect(Object.fromEntries(Object.entries(full).map(([name, server]) => [name, definitionOf(server)]))).toEqual(expected);
    for (const [name, server] of Object.entries(minimal)) expect(definitionOf(server)).toEqual(expected[name]);
  });

  it('should translate remote servers to the fields Codex accepts', () => {
    expect(toCodexServer({ type: 'http', url: 'https://mcp.example.com' })).toEqual({ url: 'https://mcp.example.com' });
    expect(toCodexServer({ type: 'http', url: 'https://mcp.example.com', headers: { Authorization: 'Bearer ${MY_TOKEN}' } })).toEqual({
      url: 'https://mcp.example.com',
      bearer_token_env_var: 'MY_TOKEN',
    });
    expect(toCodexServer({ type: 'http', url: 'https://x', headers: { 'X-Team': 'a' } })).toEqual({ url: 'https://x', http_headers: { 'X-Team': 'a' } });
    expect(toCodexServer({ command: 'npx', args: ['-y', 'a'] })).toEqual({ command: 'npx', args: ['-y', 'a'] });
  });

  it('should pass environment variables through, because Codex does not expand ${NAME}', () => {
    expect(toCodexServer({ command: 'npx', env: { API_KEY: '${API_KEY}', MODE: 'read' } })).toEqual({ command: 'npx', env: { MODE: 'read' }, env_vars: ['API_KEY'] });
  });

  it.each(active.map((tool) => [tool.id, tool] as const))('%s should leave nothing for Codex to expand', (_id, tool) => {
    expect(JSON.stringify(toCodexServer(tool.mcp!))).not.toMatch(/\$\{|"type"/);
  });
});
