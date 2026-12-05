import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { approveBaseline, checkDesign, critiqueDesign, exportAgentInstructions, initDesign } from '../../src/app/design';
import { BASELINE_DIR } from '../../src/quality';
import { writeTree } from '../helpers/fs-tree';
import { usableBrowser } from '../helpers/browser';
import { REPO_ROOT } from '../helpers/v1-cli';

/**
 * Design engineering end to end: the anti-slop gate, stack themes, extraction, critique from gate
 * evidence, the approved visual baseline and the instructions exported to each coding agent.
 */
const CLI = join(REPO_ROOT, 'bin', 'cli.js');
const BRIEF = 'Cổng thông tin tòa án cho công dân';
const browser = usableBrowser();
const cli = (root: string, ...args: string[]) => spawnSync(process.execPath, [CLI, ...args, '--project', root], { encoding: 'utf8' });

function project(files: Record<string, string>): { root: string; git: (...args: string[]) => string } {
  const root = writeTree(files, 'design-eng-');
  const git = (...args: string[]) => spawnSync('git', ['-C', root, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).stdout;
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'base', '--allow-empty');
  return { root, git };
}

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const gate = (outcome: Awaited<ReturnType<typeof checkDesign>>, id: string) => outcome.gates.report.records.find((record) => record.gate === id)!;

describe('anti-slop gate', () => {
  it('should FAIL a violet hero gradient with the rule, file and line, and accept it when marked allowed', async () => {
    const { root, git } = project({});
    initDesign(root, BRIEF, { locale: 'vi' });
    write(root, 'src/hero.css', '.hero {\n  background: linear-gradient(135deg, #7C3AED, #6366F1);\n}\n');
    git('add', '.');
    const failed = await checkDesign(root);
    expect(gate(failed, 'gate.design-slop')).toMatchObject({ status: 'FAIL', measured: true });
    expect(gate(failed, 'gate.design-slop').reason).toMatch(/slop\.generated-gradient.*src\/hero\.css:2/);
    expect(failed.status).toBe('FAIL');

    write(root, 'src/hero.css', '.hero {\n  /* design-slop:allow slop.generated-gradient (brand stops approved) */\n  background: linear-gradient(135deg, #7C3AED, #6366F1);\n}\n');
    const allowed = await checkDesign(root);
    expect(gate(allowed, 'gate.design-slop').status).toBe('PASS');
  }, 120000);

  it('should report P3 advice without failing the gate', async () => {
    const { root, git } = project({});
    initDesign(root, BRIEF, { locale: 'vi' });
    write(root, 'src/btn.css', '.btn { transition: all 200ms; }\n');
    git('add', '.');
    const outcome = await checkDesign(root);
    expect(gate(outcome, 'gate.design-slop').status).toBe('PASS');
    expect(gate(outcome, 'gate.design-slop').reason).toMatch(/quality\.transition-all/);
  }, 120000);
});

describe('stack themes and extraction', () => {
  it('should write a shadcn and Tailwind theme from the tokens that pass the design-system gate', async () => {
    const { root, git } = project({});
    const outcome = initDesign(root, BRIEF, { locale: 'vi', stack: 'Next.js + shadcn/ui' });
    expect(outcome.files).toEqual(expect.arrayContaining(['design/shadcn.css', 'design/tailwind.css']));
    expect(readFileSync(join(root, 'design', 'tailwind.css'), 'utf8')).toMatch(/@theme/);
    git('add', '.');
    expect(gate(await checkDesign(root), 'gate.design-system').status).toBe('PASS');
  }, 120000);

  it('should keep the colours a project already has with init --from-existing', () => {
    const { root } = project({ 'src/styles.css': ':root {\n  --primary: #1D4ED8;\n  --primary-foreground: #FFFFFF;\n}\nbody { font-family: "Be Vietnam Pro", sans-serif; }\n' });
    const extract = cli(root, 'design', 'extract');
    expect(extract.status).toBe(0);
    expect(extract.stdout).toMatch(/primary #1D4ED8/);
    const init = cli(root, 'design', 'init', BRIEF, '--locale', 'vi', '--from-existing');
    expect(init.status).toBe(0);
    expect(init.stdout).toMatch(/color\.primary = #1D4ED8 \(src\/styles\.css:2 --primary\)/);
    const tokens = JSON.parse(readFileSync(join(root, 'design', 'tokens.json'), 'utf8')) as { color: Record<string, { $value: string }>; font: Record<string, { $value: string[] }> };
    expect(tokens.color.primary!.$value).toBe('#1D4ED8');
    expect(tokens.font.body!.$value[0]).toBe('Be Vietnam Pro');
    expect(existsSync(join(root, 'design', 'extracted.md'))).toBe(true);
  });

  it('should search the knowledge base with sources', () => {
    const search = cli(REPO_ROOT, 'design', 'search', 'form error message', '--domain', 'ux', '--limit', '3', '--json');
    expect(search.status).toBe(0);
    const hits = JSON.parse(search.stdout) as Array<{ document: { domain: string; source: { ref: string } } }>;
    expect(hits).toHaveLength(3);
    for (const hit of hits) {
      expect(hit.document.domain).toBe('ux');
      expect(hit.document.source.ref).toMatch(/ux-guidelines\.csv row \d+/);
    }
    expect(cli(REPO_ROOT, 'design', 'search', 'x', '--domain', 'nope').status).not.toBe(0);
  });
});

describe('critique from gate evidence', () => {
  it('should FAIL with the finding and its fix, and write the critique to the run', async () => {
    const { root, git } = project({});
    initDesign(root, BRIEF, { locale: 'vi' });
    write(root, 'src/a.css', '.note { font-size: 10px; }\n');
    git('add', '.');
    const { result, files } = await critiqueDesign(root);
    expect(result.verdict).toBe('FAIL');
    expect(result.findings.find((finding) => finding.rule === 'quality.tiny-text')).toMatchObject({ severity: 'P2', where: 'src/a.css:1', gate: 'gate.design-slop' });
    for (const file of files) expect(existsSync(join(root, file))).toBe(true);
    expect(readFileSync(join(root, files[1]!), 'utf8')).toMatch(/Verdict: \*\*FAIL\*\*/);
  }, 120000);

  it('should PASS a clean project only when the browser measured it; otherwise NOT_VERIFIED', async () => {
    const { root, git } = project({});
    initDesign(root, BRIEF, { locale: 'vi' });
    git('add', '.');
    const { result } = await critiqueDesign(root);
    expect(result.blocking).toBe(0);
    expect(result.verdict).toBe(browser ? 'PASS' : 'NOT_VERIFIED');
    if (!browser) expect(result.areas.find((area) => area.area === 'responsive')?.score).toBeNull();
  }, 120000);
});

describe('visual baseline', () => {
  it('should refuse to approve a baseline before any screenshot exists', () => {
    const { root } = project({});
    initDesign(root, BRIEF, { locale: 'vi' });
    expect(() => approveBaseline(root)).toThrow(/run design check first/);
  });

  it.runIf(browser)('should FAIL the render gate when the page changes after a person approved the baseline', async () => {
    const { root, git } = project({});
    initDesign(root, BRIEF, { locale: 'vi' });
    git('add', '.');
    expect(gate(await checkDesign(root), 'gate.design-render').status).toBe('PASS');
    const approved = approveBaseline(root);
    expect(approved).toHaveLength(3);
    for (const file of approved) expect(file.startsWith(`${BASELINE_DIR}/`)).toBe(true);
    expect(gate(await checkDesign(root), 'gate.design-render').reason).toMatch(/match the baseline/);

    const preview = join(root, 'design', 'preview.html');
    writeFileSync(preview, readFileSync(preview, 'utf8').replace('<h2>Form</h2>', '<h2>Form</h2><p>Một đoạn mới làm trang dài hơn và khác ảnh đã duyệt.</p><p>Thêm một đoạn nữa.</p>'));
    const changed = gate(await checkDesign(root), 'gate.design-render');
    expect(changed.status).toBe('FAIL');
    expect(changed.reason).toMatch(/since the baseline/);
  }, 240000);
});

describe('instructions for coding agents', () => {
  it('should write the same instructions for all four agents, and never replace a file it did not write', () => {
    const { root } = project({ '.cursor/rules/design-engineering.mdc': '# my own cursor rules\n' });
    const first = exportAgentInstructions(root, ['claude-code', 'codex', 'cursor', 'windsurf']);
    expect(first.written).toEqual(['.claude/skills/design-engineering/SKILL.md', '.agents/skills/design-engineering/SKILL.md', '.windsurf/rules/design-engineering.md']);
    expect(first.skipped).toEqual(['.cursor/rules/design-engineering.mdc']);
    expect(readFileSync(join(root, '.cursor/rules/design-engineering.mdc'), 'utf8')).toBe('# my own cursor rules\n');
    for (const file of first.written) expect(readFileSync(join(root, file), 'utf8')).toContain(first.bodyHash);

    const again = cli(root, 'design', 'export', '--agent', 'claude-code,codex');
    expect(again.status).toBe(0);
    expect(again.stdout).toMatch(/Up to date: \.claude\/skills\/design-engineering\/SKILL\.md, \.agents\/skills\/design-engineering\/SKILL\.md/);
    expect(cli(root, 'design', 'export').status).toBe(2);
    expect(cli(root, 'design', 'export', '--agent', 'emacs').status).not.toBe(0);
  });
});
