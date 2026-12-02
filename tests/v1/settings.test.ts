import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../helpers/v1-cli';

interface Permissions {
  allow: string[];
  ask: string[];
  deny: string[];
  additionalDirectories?: string[];
}

const readText = (folder: string): string => readFileSync(join(REPO_ROOT, folder, 'settings.json'), 'utf8');
const readPermissions = (folder: string): Permissions => (JSON.parse(readText(folder)) as { permissions: Permissions }).permissions;

/** 1.x downloads `.claude/` from main into every new project, so this file is a public default. */
describe.each(['.claude', 'templates/.claude'])('V1 settings in %s', (folder) => {
  it('should not contain paths of a personal machine', () => {
    expect(readText(folder)).not.toMatch(/\/Users\/|\/home\/|[A-Z]:\\\\|~\//);
    expect(readPermissions(folder).additionalDirectories).toBeUndefined();
  });

  it.each(['rm', 'mv', 'cp', 'chmod', 'curl', 'wget', 'kill', 'pkill', 'docker', 'node', 'npx', 'git', 'gh', 'npm'])('should not pre-approve every %s command', (program) => {
    expect(readPermissions(folder).allow).not.toContain(`Bash(${program} *)`);
  });

  it('should not pre-approve every file change, page fetch or MCP tool', () => {
    expect(readPermissions(folder).allow.filter((rule) => /^(Edit|Write|WebFetch|mcp__)/.test(rule))).toEqual([]);
  });

  it('should allow only read-only, test and bookkeeping commands', () => {
    const SAFE = /^(WebSearch|Bash\((ls|mkdir|touch|git (status|diff|log|show|add|commit|fetch)|gh (pr|run|issue) (view|list)|(npm|pnpm|yarn|bun) (run|test))( \*)?\))$/;
    expect(readPermissions(folder).allow.filter((rule) => !SAFE.test(rule))).toEqual([]);
  });

  it('should ask before commands that lose work or publish', () => {
    expect(readPermissions(folder).ask).toEqual(
      expect.arrayContaining(['Bash(rm *)', 'Bash(git push *)', 'Bash(git reset --hard *)', 'Bash(npm publish *)']),
    );
  });
});

it('V1 settings should be the same in both copies', () => {
  expect(readPermissions('.claude')).toEqual(readPermissions('templates/.claude'));
});
