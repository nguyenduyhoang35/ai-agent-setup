import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeCodeAdapter } from '../../src/adapters/claude-code';
import { codexAdapter } from '../../src/adapters/codex';
import { loadPolicyHookAssets } from '../../src/app/policy-hook-assets';
import { applyInMemory } from '../../src/installer/apply-in-memory';
import { KnowledgeIndex, Registry, validateCatalog, type ProfileEntry } from '../../src/registry';
import { REPO_ROOT } from '../helpers/v1-cli';

/**
 * V1 text was written for JavaScript. Projects in JavaScript or TypeScript only keep it word for
 * word; other projects get text that names no stack (docs/v2/16).
 */
const report = validateCatalog(join(REPO_ROOT, 'catalog'));
const registry = new Registry(report.entries);
const JAVASCRIPT = /\b(npm (test|run|install|audit)|npx (?!create-ai-agent-setup)|prisma|express(\.js)?\b(?= |,)|node\.js|next\.js|react|expo|vitest|jest|zod|tailwind|bullmq)\b|```(js|javascript|ts|typescript|tsx)\b|console\.log|code-style\.md/i;
const NEUTRAL = ['build', 'debug', 'deploy', 'plan', 'review', 'simplify', 'test'];
const NEUTRAL_AGENTS = ['backend', 'frontend', 'mobile', 'qa', 'security-auditor', 'systems-architect'];

function generate(adapter: typeof claudeCodeAdapter, projectStacks?: string[]): Map<string, string> {
  const result = adapter.generate({
    registry,
    knowledge: new KnowledgeIndex(report.loaded),
    profile: registry.get('profile.standard') as ProfileEntry,
    policies: report.policies,
    hookFiles: loadPolicyHookAssets(join(REPO_ROOT, 'dist')).files,
    toolkitVersion: '2.0.0-dev',
    enabledTools: [],
    ...(projectStacks ? { projectStacks } : {}),
  });
  return applyInMemory(result.operations);
}

const claude = (stacks?: string[]) => generate(claudeCodeAdapter, stacks);
const paths = [...NEUTRAL.map((name) => `.claude/commands/${name}.md`), ...NEUTRAL_AGENTS.map((name) => `.claude/agents/${name}.md`)];

describe('neutral content', () => {
  it.each([['java'], ['go'], ['python'], ['kotlin', 'android'], ['java', 'typescript']])('%s projects should get commands and agents that name no stack', (...stacks) => {
    const files = claude(stacks);
    for (const path of paths) {
      const line = files.get(path)!.split('\n').find((text) => JAVASCRIPT.test(text));
      // Mixed projects keep the JavaScript skills listed in the agent frontmatter.
      expect(line && /^ {2}- /.test(line) ? undefined : line, `${path} (${stacks.join()})`).toBeUndefined();
    }
  });

  it.each([[['typescript']], [['javascript']], [['typescript', 'ios', 'android']], [undefined]])('%s projects should keep the V1 text', (stacks) => {
    const files = claude(stacks);
    for (const name of NEUTRAL) expect(files.get(`.claude/commands/${name}.md`)).toContain(readFileSync(join(REPO_ROOT, 'catalog/workflows', `wf.${name}.md`), 'utf8'));
    for (const name of NEUTRAL_AGENTS) expect(files.get(`.claude/agents/${name}.md`)).toContain(readFileSync(join(REPO_ROOT, 'catalog/agents', `agent.${name}.md`), 'utf8'));
    expect(files.get('.claude/agents/backend.md')).toContain('Node.js, Express');
  });

  it('should not leave JavaScript in the deploy skill, which shadows the /deploy command, or in its resources', () => {
    const deploy = [...claude(['java'])].filter(([path]) => path.startsWith('.claude/skills/deploy/'));
    expect(deploy.map(([path]) => path)).toEqual(['.claude/skills/deploy/SKILL.md']);
    expect(deploy[0]![1]).not.toMatch(JAVASCRIPT);
    expect([...claude(['typescript']).keys()]).toContain('.claude/skills/deploy/references/deploy.md');
  });

  it('should describe the agents without a stack in the always-loaded instructions', () => {
    expect(claude(['java']).get('.claude/CLAUDE.md')).not.toMatch(/Node\.js|Next\.js|React/);
    expect(claude(['typescript']).get('.claude/CLAUDE.md')).toContain('Node.js, Express');
  });

  it('should give Codex the same neutral text', () => {
    const files = generate(codexAdapter, ['java']);
    expect(files.get('.codex/agents/backend.toml')).not.toMatch(JAVASCRIPT);
    expect(files.get('.agents/skills/test/SKILL.md')).not.toMatch(JAVASCRIPT);
  });

  it('every neutral file should exist, and differ from the text it replaces', () => {
    const entries = report.loaded.filter(({ entry }) => entry.neutral);
    // skill.deploy takes precedence over the /deploy command in Claude Code.
    expect(entries.length).toBe(NEUTRAL.length + NEUTRAL_AGENTS.length + 1);
    const knowledge = new KnowledgeIndex(report.loaded);
    for (const { entry } of entries) expect(knowledge.read(knowledge.neutralBody(entry.id)!)).not.toBe(knowledge.read(knowledge.body(entry.id)!));
  });
});
