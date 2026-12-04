import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { main, type CliIO } from '../../../src/cli/main';
import { writeTree } from '../../helpers/fs-tree';

async function cli(cwd: string, argv: string[], answers: string[] = []) {
  let out = '';
  let err = '';
  const queue = [...answers];
  const io: CliIO = { cwd, write: (text) => void (out += text), error: (text) => void (err += text), ask: answers.length ? () => Promise.resolve(queue.shift() ?? '') : null };
  const code = await main(argv, io);
  return { code, out, err };
}

function gitProject(): { root: string; commit: string } {
  const root = writeTree({ 'src/a.ts': 'export const a = 1;\n' }, 'memory-cli-');
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).stdout.trim();
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { root, commit: git('rev-parse', 'HEAD') };
}

const PROPOSE = (commit: string) => ['memory', 'propose', '--kind', 'anti-pattern', '--title', 'No N+1', '--statement', 'Batch the ids, then one query', '--scope', 'src/**', '--evidence', `commit:${commit}`, '--evidence', 'note:seen in review, twice'];

describe('memory and handoff commands (P1)', () => {
  it('should propose, keep a note with commas whole, and approve only for a person at a terminal who gives their name', async () => {
    const { root, commit } = gitProject();
    expect(await cli(root, PROPOSE(commit))).toMatchObject({ code: 0, out: expect.stringContaining('Proposed AP-001') as unknown });

    const noTerminal = await cli(root, ['memory', 'approve', 'AP-001', '--by', 'Reviewer']);
    expect(noTerminal).toMatchObject({ code: 1, err: expect.stringContaining('needs an interactive terminal') as unknown });
    const noName = await cli(root, ['memory', 'approve', 'AP-001'], ['AP-001']);
    expect(noName).toMatchObject({ code: 1, err: expect.stringContaining('give your name with --by') as unknown });
    const wrongId = await cli(root, ['memory', 'approve', 'AP-001', '--by', 'Reviewer'], ['yes']);
    expect(wrongId).toMatchObject({ code: 1, err: expect.stringContaining('not confirmed') as unknown });

    expect(await cli(root, ['memory', 'approve', 'AP-001', '--by', 'Reviewer'], ['AP-001'])).toMatchObject({ code: 0, out: 'AP-001 v2 approved, medium confidence.\n' });
    const shown = await cli(root, ['memory', 'show', 'AP-001']);
    expect(shown.out).toContain('note:seen in review, twice');
    expect(shown.out).toContain('v2 ');
    expect((await cli(root, ['memory', 'relevant', '--files', 'src/a.ts'])).out).toContain('AP-001 v2 (medium confidence): Avoid: No N+1. Batch the ids, then one query');
    expect(await cli(root, ['memory', 'check'])).toMatchObject({ code: 0 });
  });

  it('should roll back with a confirmation, and list the history as versions', async () => {
    const { root, commit } = gitProject();
    await cli(root, PROPOSE(commit));
    await cli(root, ['memory', 'approve', 'AP-001', '--by', 'Reviewer'], ['AP-001']);
    await cli(root, ['memory', 'revise', 'AP-001', '--statement', 'Different advice', '--reason', 'try']);
    expect(await cli(root, ['memory', 'rollback', 'AP-001', '--to', '2', '--by', 'Owner'], ['AP-001'])).toMatchObject({ code: 0, out: 'AP-001 v4: restored v2 (approved).\n' });
    expect((await cli(root, ['memory', 'list'])).out).toBe('AP-001 v4 anti-pattern approved, medium confidence, signed: No N+1\n');
  });

  it('should write and show a handoff', async () => {
    const { root } = gitProject();
    expect((await cli(root, ['handoff', 'show'])).code).toBe(2);
    const written = await cli(root, ['handoff', 'write', '--message', 'paused, see the PR']);
    expect(written).toMatchObject({ code: 0, out: expect.stringContaining('paused, see the PR') as unknown });
    expect((await cli(root, ['handoff', 'show'])).out).toContain('## Next');
  });
});
