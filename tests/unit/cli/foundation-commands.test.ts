import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

const project = () => writeTree({ 'package.json': JSON.stringify({ name: 'p', license: 'MIT', devDependencies: { typescript: '^5.4.0' } }), 'tsconfig.json': '{}', 'src/index.ts': 'export const a = 1;\n', 'README.md': '# P\n' }, 'foundation-cli-');

describe('foundation command', () => {
  it('should list, filter, search and show entries', async () => {
    const root = project();
    const all = await cli(root, ['foundation', 'list']);
    expect(all.code).toBe(0);
    expect(all.out).toMatch(/std\.security/);
    expect(all.out).toMatch(/\d+ entries\n$/);
    const templates = JSON.parse((await cli(root, ['foundation', 'list', '--kind', 'template', '--json'])).out) as Array<{ kind: string }>;
    expect(templates.length).toBeGreaterThan(0);
    expect(new Set(templates.map((entry) => entry.kind))).toEqual(new Set(['Template']));
    expect((await cli(root, ['foundation', 'search', 'idempotency', 'key'])).out.split('\n')[0]).toMatch(/impl\.backend\.ts\.idempotency/);
    const shown = await cli(root, ['foundation', 'show', 'impl.backend.ts.rbac']);
    expect(shown.out).toMatch(/License MIT; provenance first-party/);
    expect(shown.out).toMatch(/evidence pass/);
    expect(shown.out).toMatch(/dependsOn: std\.security/);
  });

  it('should validate the bundled registry and describe the project', async () => {
    const root = project();
    expect(await cli(root, ['foundation', 'validate'])).toMatchObject({ code: 0, out: expect.stringMatching(/entries, 0 error\(s\), 0 warning\(s\)\n$/) as unknown });
    const facts = JSON.parse((await cli(root, ['foundation', 'facts', '--json'])).out) as { languages: string[]; license: string };
    expect(facts).toMatchObject({ languages: expect.arrayContaining(['typescript']) as unknown, license: 'MIT' });
  });

  it('should select with reasons and say why other entries are not usable', async () => {
    const run = await cli(project(), ['foundation', 'select', '--task', 'add error handling with problem details to the REST API']);
    expect(run.code).toBe(0);
    expect(run.out).toMatch(/Recommended \([1-9]\d*\):\n {2}impl\.backend\.ts\.app-error/);
    expect(run.out).toMatch(/Not usable[\s\S]*impl\.backend\.(java|py)\.\S+[\s\S]*✗ needs (java|python)/);
  });

  it('should dry-run, apply, report status and refuse a second apply over an edited file', async () => {
    const root = project();
    const dry = await cli(root, ['foundation', 'apply', 'impl.backend.ts.pagination', '--dry-run']);
    expect(dry).toMatchObject({ code: 0, out: expect.stringContaining('Dry run: nothing written.') as unknown });
    expect(existsSync(join(root, 'src/shared/pagination/pagination.ts'))).toBe(false);
    const applied = await cli(root, ['foundation', 'apply', 'impl.backend.ts.pagination']);
    expect(applied.code).toBe(0);
    expect(applied.out).toMatch(/Undo with rollback/);
    expect(existsSync(join(root, 'src/shared/pagination/pagination.ts'))).toBe(true);
    writeFileSync(join(root, 'src/shared/pagination/pagination.ts'), '// changed\n');
    const status = await cli(root, ['foundation', 'status']);
    expect(status.out).toMatch(/Standards adopted \(2\): std\.api\.rest, std\.performance/);
    expect(status.out).toMatch(/edited since apply: src\/shared\/pagination\/pagination\.ts/);
    const again = await cli(root, ['foundation', 'apply', 'impl.backend.ts.pagination']);
    expect(again.code).toBe(1);
    expect(again.out).toMatch(/conflict src\/shared\/pagination\/pagination\.ts/);
  });

  it('should refuse an implementation for another stack with exit 1', async () => {
    const run = await cli(project(), ['foundation', 'apply', 'impl.backend.py.problem-details']);
    expect(run.code).toBe(1);
    expect(run.out).toMatch(/refused: impl\.backend\.py\.problem-details does not fit this project: needs python/);
  });

  it('should adopt standards and fail check on a violation', async () => {
    const root = project();
    expect((await cli(root, ['foundation', 'check'])).out).toMatch(/No standard to check/);
    expect((await cli(root, ['foundation', 'adopt', 'std.security'])).out).toBe('Adopted std.security\n');
    expect((await cli(root, ['foundation', 'check'])).code).toBe(0);
    writeFileSync(join(root, 'src/run.js'), 'module.exports = (code) => eval(code);\n');
    const failed = await cli(root, ['foundation', 'check']);
    expect(failed.code).toBe(1);
    expect(failed.out).toMatch(/^FAIL +std\.security no-dynamic-code[\s\S]*src\/run\.js:1/m);
  });

  it('should explain usage errors', async () => {
    const root = project();
    for (const argv of [['foundation'], ['foundation', 'nope'], ['foundation', 'search'], ['foundation', 'show'], ['foundation', 'select'], ['foundation', 'adopt'], ['foundation', 'apply'], ['foundation', 'list', '--kind', 'widget']]) {
      const run = await cli(root, argv);
      expect(run.code, argv.join(' ')).not.toBe(0);
      expect(run.err, argv.join(' ')).toMatch(/Usage|must be one of/);
    }
    expect((await cli(root, ['foundation', 'show', 'impl.none'])).err).toMatch(/No foundation entry impl\.none/);
  });
});
