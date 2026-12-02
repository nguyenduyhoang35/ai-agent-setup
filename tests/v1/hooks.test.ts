import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../helpers/v1-cli';

/**
 * Claude Code passes hook input as JSON on stdin. The V1 hooks read a $TOOL_INPUT variable that is
 * never set, so none of them worked. 1.x still downloads these files from main.
 */
const PRIVATE_KEY_HEADER = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');

interface HookOutput {
  systemMessage?: string;
  hookSpecificOutput?: { hookEventName: string; additionalContext: string };
}

function runHook(root: string, script: string, input: unknown, cwd: string) {
  const result = spawnSync('bash', [join(root, 'hooks', script)], {
    cwd,
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: cwd, TOOL_INPUT: '' },
  });
  const stdout = result.stdout.trim();
  return { status: result.status, stderr: result.stderr, output: (stdout ? JSON.parse(stdout) : {}) as HookOutput };
}

const project = (): string => mkdtempSync(join(tmpdir(), 'v1 hooks-'));

/** Stub of a project-local tool; records its arguments. */
function installTool(cwd: string, name: string, script: string): void {
  const bin = join(cwd, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

describe.skipIf(process.platform === 'win32').each(['.claude', 'templates/.claude'])('V1 hooks in %s', (folder) => {
  const root = join(REPO_ROOT, folder);
  const post = (file: string, text = '') => ({
    hook_event_name: 'PostToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: file, new_string: text },
  });

  it.each([
    ['Write', { content: `key = """${PRIVATE_KEY_HEADER}"""` }],
    ['Edit', { new_string: `AKIA${'A'.repeat(16)}` }],
    ['Edit', { new_string: 'const password = "hunter2hunter2"' }],
    ['MultiEdit', { edits: [{ new_string: "api_key: 'abcdefgh12345'" }] }],
  ])('security-scan should warn about a secret in %s without blocking', (tool, toolInput) => {
    const run = runHook(root, 'PreToolUse/security-scan.sh', { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput }, project());

    expect(run.status).toBe(0);
    expect(run.output.systemMessage).toContain('Potential secret');
    expect(run.output.systemMessage).not.toContain('hunter2');
  });

  it('security-scan should stay silent for clean content', () => {
    const run = runHook(root, 'PreToolUse/security-scan.sh', { tool_name: 'Write', tool_input: { content: 'const password = process.env.DB_PASSWORD;' } }, project());

    expect(run).toEqual({ status: 0, stderr: '', output: {} });
  });

  it('console-log-warn should report only the edited source file', () => {
    const cwd = project();
    writeFileSync(join(cwd, 'a.ts'), 'console.log(1);\nconsole.error(2);\n');
    writeFileSync(join(cwd, 'b.ts'), 'export const b = 1;\n');
    writeFileSync(join(cwd, 'a.test.ts'), 'console.log(1);\n');

    expect(runHook(root, 'PostToolUse/console-log-warn.sh', post(join(cwd, 'a.ts')), cwd).output.hookSpecificOutput?.additionalContext).toContain('2 console statement');
    for (const file of ['b.ts', 'a.test.ts']) {
      expect(runHook(root, 'PostToolUse/console-log-warn.sh', post(join(cwd, file)), cwd)).toEqual({ status: 0, stderr: '', output: {} });
    }
  });

  it('auto-format should run the project formatter on the edited file', () => {
    const cwd = project();
    writeFileSync(join(cwd, 'package.json'), '{"devDependencies":{"prettier":"3"}}');
    writeFileSync(join(cwd, 'my file.ts'), 'const a=1');
    installTool(cwd, 'prettier', 'printf "%s|" "$@" > prettier-args.txt');

    const run = runHook(root, 'PostToolUse/auto-format.sh', post(join(cwd, 'my file.ts')), cwd);

    expect(run.status).toBe(0);
    expect(readFileSync(join(cwd, 'prettier-args.txt'), 'utf8')).toBe(`--write|${join(cwd, 'my file.ts')}|`);
  });

  it('typescript-check should use the project config and report only the edited file', () => {
    const cwd = project();
    writeFileSync(join(cwd, 'tsconfig.json'), '{}');
    writeFileSync(join(cwd, 'a.ts'), '');
    installTool(cwd, 'tsc', 'echo "$@" > tsc-args.txt; echo "a.ts(1,1): error TS1: mine"; echo "other.ts(1,1): error TS2: theirs"; exit 2');

    const context = runHook(root, 'PostToolUse/typescript-check.sh', post(join(cwd, 'a.ts')), cwd).output.hookSpecificOutput?.additionalContext;

    expect(context).toContain('mine');
    expect(context).not.toContain('theirs');
    expect(readFileSync(join(cwd, 'tsc-args.txt'), 'utf8').trim()).toBe('--noEmit -p .');
  });

  it('lint-check should warn before git commit and ignore other commands', () => {
    const cwd = project();
    const git = (...args: string[]) => spawnSync('git', ['-C', cwd, ...args]);
    writeFileSync(join(cwd, 'package.json'), '{"devDependencies":{"eslint":"9"}}');
    writeFileSync(join(cwd, 'my file.ts'), 'x');
    installTool(cwd, 'eslint', 'printf "%s|" "$@" > eslint-args.txt; exit 1');
    git('init', '-q');
    git('add', 'my file.ts');

    expect(runHook(root, 'PreToolUse/lint-check.sh', { tool_name: 'Bash', tool_input: { command: 'git status' } }, cwd).output).toEqual({});
    const run = runHook(root, 'PreToolUse/lint-check.sh', { tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }, cwd);

    expect(run.status).toBe(0);
    expect(run.output.systemMessage).toContain('ESLint');
    expect(readFileSync(join(cwd, 'eslint-args.txt'), 'utf8')).toBe('--quiet|my file.ts|');
  });

  it.each(['PreToolUse/security-scan.sh', 'PreToolUse/lint-check.sh', 'PostToolUse/auto-format.sh', 'PostToolUse/typescript-check.sh', 'PostToolUse/console-log-warn.sh'])(
    '%s should never block on malformed input',
    (script) => {
      for (const input of ['', 'not json', '{}']) expect(runHook(root, script, input, project())).toEqual({ status: 0, stderr: '', output: {} });
    },
  );

  it('should register existing scripts with paths that survive a directory change', () => {
    const settings = JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8')) as {
      hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>>;
    };
    const commands = Object.values(settings.hooks).flatMap((groups) => groups.flatMap((group) => group.hooks.map((hook) => hook.command)));

    expect(commands).toHaveLength(7);
    for (const command of commands) {
      const path = /^"\$CLAUDE_PROJECT_DIR"\/\.claude\/(hooks\/\S+\.sh)$/.exec(command)?.[1];
      expect(readFileSync(join(root, path!), 'utf8')).toContain('#!/bin/bash');
    }
  });
});
