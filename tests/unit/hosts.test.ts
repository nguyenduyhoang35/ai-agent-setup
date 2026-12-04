import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { expandBraces, renderRule, type RuleSpec } from '../../src/adapters/common/host-rules';
import { checkHosts, hostMatrix } from '../../src/app/hosts';
import { approveRun, createRun, deliverRun } from '../../src/app/runs';
import { main, type CliIO } from '../../src/cli/main';
import { AGENT_IDS } from '../../src/core/design';
import { CAPABILITIES, claimProblems, DEFAULT_RULE_HOSTS, HOST_IDS, HOSTS, matrixMarkdown } from '../../src/adapters/common/host-matrix';
import { ADAPTER_IDS } from '../../src/registry/types';
import { SchemaValidator } from '../../src/registry/schema-validator';
import { writeTree } from '../helpers/fs-tree';
import { PLAN_ID, projectWithPlan } from '../helpers/run-project';
import { REPO_ROOT } from '../helpers/v1-cli';

async function cli(cwd: string, argv: string[]) {
  let out = '';
  let err = '';
  const io: CliIO = { cwd, write: (text) => void (out += text), error: (text) => void (err += text), ask: null };
  const code = await main(argv, io);
  return { code, out, err };
}

const SCOPED: RuleSpec = { name: 'demo', description: 'Demo rule: a, b.', globs: '**/*.{css,tsx}', tail: '<!-- mark -->\n\nBody\n' };
const ON_DEMAND: RuleSpec = { name: 'demo', description: 'Demo rule: a, b.', tail: '<!-- mark -->\n\nBody\n' };

describe('host capability matrix (P3)', () => {
  it('should give every host a claim for every capability, each with its fallback and evidence', () => {
    expect(HOSTS.map((host) => host.id)).toEqual([...HOST_IDS]);
    for (const host of HOSTS) {
      expect(Object.keys(host.claims).sort()).toEqual([...CAPABILITIES].sort());
      for (const capability of CAPABILITIES) expect(claimProblems(host, capability, host.claims[capability])).toEqual([]);
    }
  });

  it('should claim a real host only where a run on that host was recorded', () => {
    const observed = HOSTS.flatMap((host) => CAPABILITIES.filter((capability) => ['real-host', 'partial-real-host'].includes(host.claims[capability].evidence)).map((capability) => `${host.id}.${capability}=${host.claims[capability].evidence}`));
    expect(observed).toEqual([
      'claude-code.headless-delivery=real-host',
      'claude-code.structured-events=real-host',
      'claude-code.token-usage=real-host',
      'codex.headless-delivery=partial-real-host',
      'codex.structured-events=partial-real-host',
    ]);
  });

  it('should claim delivery and hooks only for hosts that have an adapter', () => {
    for (const host of HOSTS) {
      const adapted = (ADAPTER_IDS as readonly string[]).includes(host.id);
      for (const capability of ['headless-delivery', 'policy-hook', 'mcp'] as const) expect(host.claims[capability].support !== 'unsupported', `${host.id}.${capability}`).toBe(adapted);
    }
  });

  it('should be a valid host-matrix document', () => {
    const check = new SchemaValidator(join(REPO_ROOT, 'catalog', 'schemas')).validate('urn:ai-agent-setup:contracts:v1:host-matrix', JSON.parse(JSON.stringify(hostMatrix())));
    expect(check).toEqual({ valid: true, errors: [] });
  });

  it('should keep the table in the hosts guide in step with the matrix', () => {
    expect(readFileSync(join(REPO_ROOT, 'docs', 'guides', 'hosts.md'), 'utf8')).toContain(matrixMarkdown());
  });
});

describe('rule renderer (P3)', () => {
  it('should write each host in its own format', () => {
    const files = Object.fromEntries(HOST_IDS.map((host) => [host, renderRule(host, SCOPED)]));
    const skill = '---\nname: demo\ndescription: Demo rule: a, b.\n---\n\n<!-- mark -->\n\nBody\n';
    expect(files['claude-code']).toEqual({ host: 'claude-code', path: '.claude/skills/demo/SKILL.md', content: skill });
    expect(files.codex).toEqual({ host: 'codex', path: '.agents/skills/demo/SKILL.md', content: skill });
    expect(files.opencode).toEqual({ host: 'opencode', path: '.opencode/skills/demo/SKILL.md', content: skill });
    expect(files.cursor).toMatchObject({ path: '.cursor/rules/demo.mdc', content: '---\ndescription: Demo rule: a, b.\nglobs: **/*.{css,tsx}\nalwaysApply: false\n---\n\n<!-- mark -->\n\nBody\n' });
    expect(files.windsurf).toMatchObject({ path: '.windsurf/rules/demo.md', content: '---\ntrigger: glob\nglobs: **/*.{css,tsx}\ndescription: Demo rule: a, b.\n---\n\n<!-- mark -->\n\nBody\n' });
    expect(files.copilot).toMatchObject({ path: '.github/instructions/demo.instructions.md', content: '---\napplyTo: "**/*.css,**/*.tsx"\ndescription: "Demo rule: a, b."\n---\n\n<!-- mark -->\n\nBody\n' });
    expect(files.cline).toMatchObject({ path: '.clinerules/demo.md', content: '---\npaths:\n  - "**/*.css"\n  - "**/*.tsx"\n---\n\n<!-- mark -->\n\nBody\n' });
    expect(files['gemini-cli']).toMatchObject({ unsupported: true });
  });

  it('should load an on-demand rule by description where the host can, and say where it cannot', () => {
    const files = Object.fromEntries(HOST_IDS.map((host) => [host, renderRule(host, ON_DEMAND)]));
    expect(files.cursor).toMatchObject({ content: '---\ndescription: Demo rule: a, b.\nglobs:\nalwaysApply: false\n---\n\n<!-- mark -->\n\nBody\n' });
    expect(files.windsurf).toMatchObject({ content: '---\ntrigger: model_decision\ndescription: Demo rule: a, b.\n---\n\n<!-- mark -->\n\nBody\n' });
    expect(files.copilot).toMatchObject({ content: '---\napplyTo: "**"\ndescription: "Demo rule: a, b."\n---\n\n<!-- mark -->\n\nBody\n' });
    expect(files.cline).toMatchObject({ content: '<!-- mark -->\n\nBody\n' });
    expect(files['gemini-cli']).toEqual({ host: 'gemini-cli', unsupported: true, fallback: HOSTS.find((host) => host.id === 'gemini-cli')!.claims.skills.fallback });
  });

  it('should write each rule where the matrix says the host reads it', () => {
    for (const host of HOSTS) {
      const rule = renderRule(host.id, SCOPED);
      if ('unsupported' in rule) {
        expect(host.claims['scoped-rules'].support).toBe('unsupported');
        continue;
      }
      const path = rule.path.replace('demo', '<name>');
      expect([host.claims['scoped-rules'].mechanism, host.claims.skills.mechanism].some((mechanism) => mechanism.includes(path)), `${host.id}: ${path}`).toBe(true);
    }
  });

  it('should expand brace globs', () => {
    expect(expandBraces('**/*.{css,tsx}')).toEqual(['**/*.css', '**/*.tsx']);
    expect(expandBraces('{a,b}/*.{c,d}')).toEqual(['a/*.c', 'a/*.d', 'b/*.c', 'b/*.d']);
    expect(expandBraces('src/**')).toEqual(['src/**']);
  });

  it('should keep the four default hosts', () => {
    expect([...DEFAULT_RULE_HOSTS]).toEqual(['claude-code', 'codex', 'cursor', 'windsurf']);
    expect(AGENT_IDS).toEqual(DEFAULT_RULE_HOSTS);
  });
});

describe('hosts command and unsupported hosts (P3)', () => {
  it('should list the matrix and show a host with its fallbacks', async () => {
    const root = writeTree({ 'a.txt': 'a\n' }, 'hosts-cli-');
    const list = await cli(root, ['hosts', 'list', '--json']);
    expect(list.code).toBe(0);
    expect(JSON.parse(list.out)).toEqual(JSON.parse(JSON.stringify(hostMatrix())));
    const show = await cli(root, ['hosts', 'show', 'gemini-cli']);
    expect(show.code).toBe(0);
    expect(show.out).toContain('UNSUPPORTED');
    expect(show.out).toContain('context');
    expect((await cli(root, ['hosts', 'show', 'emacs'])).code).toBe(1);
  });

  it('should report host files present in the project without writing anything', async () => {
    const root = writeTree({ '.cursor/rules/x.mdc': 'x\n', 'AGENTS.md': '# a\n' }, 'hosts-check-');
    mkdirSync(join(root, '.clinerules'));
    const [cursor, cline, gemini] = checkHosts(root, ['cursor', 'cline', 'gemini-cli']);
    expect(cursor!.projectFiles).toEqual(['.cursor/rules', 'AGENTS.md']);
    expect(cline).toMatchObject({ executable: null, projectFiles: ['.clinerules', 'AGENTS.md'] });
    expect(gemini!.executable!.name).toBe('gemini');
    const check = await cli(root, ['hosts', 'check', '--host', 'cline', '--json']);
    expect(JSON.parse(check.out)).toEqual([cline]);
  });

  it('should write spec rules for a new host and report the one without a rule format', async () => {
    const root = writeTree({ 'a.txt': 'a\n' }, 'hosts-spec-');
    const result = await cli(root, ['spec', 'agents', '--host', 'copilot,gemini-cli', '--project', root]);
    expect(result.code).toBe(2);
    expect(result.out).toContain('written .github/instructions/spec-driven.instructions.md');
    expect(result.out).toContain('UNSUPPORTED gemini-cli');
    expect(readFileSync(join(root, '.github/instructions/spec-driven.instructions.md'), 'utf8')).toMatch(/^---\napplyTo: "\*\*"\n/);
  });

  it('should export design rules to a new host by name only', async () => {
    const root = writeTree({ 'a.txt': 'a\n' }, 'hosts-design-');
    const result = await cli(root, ['design', 'export', '--agent', 'cline', '--project', root]);
    expect(result.code).toBe(0);
    expect(readFileSync(join(root, '.clinerules/design-engineering.md'), 'utf8')).toMatch(/^---\npaths:\n {2}- "\*\*\/\*\.css"\n/);
  });

  it('should refuse delivery to a host without an adapter with what to do instead', async () => {
    const root = projectWithPlan();
    const plan = approveRun(root, createRun(root, PLAN_ID).runId, 'user');
    await expect(deliverRun(root, plan.runId, 'cursor', { dryRun: true })).rejects.toThrow(/^UNSUPPORTED: Cursor has no headless-delivery .*Instead: deliver with claude-code or codex/);
    await expect(deliverRun(root, plan.runId, 'emacs', { dryRun: true })).rejects.toThrow('Unknown host "emacs"');
  });
});
