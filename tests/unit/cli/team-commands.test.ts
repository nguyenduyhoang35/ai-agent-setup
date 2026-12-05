import { describe, expect, it } from 'vitest';
import { main, type CliIO } from '../../../src/cli/main';
import { writeTree } from '../../helpers/fs-tree';

async function cli(cwd: string, argv: string[]) {
  let out = '';
  let err = '';
  const io: CliIO = { cwd, write: (text) => void (out += text), error: (text) => void (err += text), ask: null };
  const code = await main(argv, io);
  return { code, out, err };
}

const project = () => writeTree({ 'package.json': JSON.stringify({ name: 'p', license: 'MIT', dependencies: { express: '^4.19.0' }, devDependencies: { typescript: '^5.4.0' } }), 'tsconfig.json': '{}', 'src/index.ts': 'export const a = 1;\n' }, 'team-cli-');

describe('team command', () => {
  it('should list roles, show one and list modes', async () => {
    const root = project();
    const list = await cli(root, ['team', 'list']);
    expect(list.code).toBe(0);
    expect(list.out).toMatch(/18 roles over 9 catalog agents\n$/);
    const show = await cli(root, ['team', 'show', 'security-engineer']);
    expect(show.out).toMatch(/played by agent\.security-auditor/);
    expect(show.out).toMatch(/Hands off to/);
    const modes = JSON.parse((await cli(root, ['team', 'modes', '--json'])).out) as Array<{ mode: string }>;
    expect(modes.map((item) => item.mode)).toContain('brownfield');
  });

  it('should plan a task with stages, gates and foundation per role', async () => {
    const root = project();
    const plan = await cli(root, ['team', 'plan', '--mode', 'feature', '--task', 'add RBAC authorization to the orders REST API']);
    expect(plan.code).toBe(0);
    expect(plan.out).toMatch(/\+ security-engineer \("RBAC" in the task\)/);
    expect(plan.out).toMatch(/gates: gate\.foundation-provenance/);
    expect(plan.out).toMatch(/backend-engineer \(agent\.implementer\): standards [^\n]*reuse [^\n]*impl\.backend\.ts\.rbac/);
    const json = JSON.parse((await cli(root, ['team', 'plan', '--mode', 'bugfix', '--task', 'fix totals', '--json'])).out) as { roles: string[]; briefs: unknown[] };
    expect(json.roles).toContain('qa-engineer');
    expect(json.briefs).toHaveLength(json.roles.length);
  });

  it('should reject an unknown role, mode or missing task', async () => {
    const root = project();
    expect((await cli(root, ['team', 'show', 'wizard'])).code).not.toBe(0);
    expect((await cli(root, ['team', 'plan', '--mode', 'yolo', '--task', 'x'])).code).not.toBe(0);
    const noTask = await cli(root, ['team', 'plan', '--mode', 'feature']);
    expect(noTask.code).not.toBe(0);
    expect(noTask.err).toMatch(/--task/);
  });

  it('should hand each role its foundation in a context pack', async () => {
    const root = project();
    const task = 'add RBAC authorization to the orders REST API';
    type Pack = { items: Array<{ category: string; id: string; reliability: string }> };
    const foundationOf = async (role?: string) => {
      const result = await cli(root, ['context', 'pack', '--task', task, ...(role ? ['--role', role] : []), '--json']);
      expect(result.code, result.err).toBe(0);
      return (JSON.parse(result.out) as Pack).items.filter((item) => item.category === 'foundation');
    };
    const backend = await foundationOf('backend-engineer');
    expect(backend.find((item) => item.id === 'foundation:impl.backend.ts.rbac')?.reliability).toBe('verified');
    const analyst = await foundationOf('business-analyst');
    expect(analyst.some((item) => item.id.startsWith('foundation:impl.'))).toBe(false);
    expect(analyst.map((item) => item.id)).toContain('foundation:std.documentation');
    expect((await foundationOf()).some((item) => item.id === 'foundation:impl.backend.ts.rbac')).toBe(true);
    expect((await cli(root, ['context', 'pack', '--task', task, '--role', 'wizard'])).code).not.toBe(0);
  });
});
