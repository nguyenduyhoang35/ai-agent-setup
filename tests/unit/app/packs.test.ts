import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CatalogExplorer } from '../../../src/app/explore';
import { indexEntry, installPack, PACKS_CONFIG, PACKS_LOCK, previewPack, readPacksLock, removePack, updateSpec, verifyPacks } from '../../../src/app/packs';
import { runSetup } from '../../../src/app/setup';
import { main, type CliIO } from '../../../src/cli/main';
import { rollback } from '../../../src/installer/rollback';
import { compareVersions, inspectPack, satisfies } from '../../../src/registry/packs';
import { SchemaValidator } from '../../../src/registry/schema-validator';
import { writeTree } from '../../helpers/fs-tree';
import { REPO_ROOT } from '../../helpers/v1-cli';

const DIST = join(REPO_ROOT, 'dist');
let clock = 0;
const now = () => new Date(Date.UTC(2026, 11, 5, 9, 0, clock++));

function skill(id: string, extra: string[] = []): Record<string, string> {
  return {
    [`skills/${id}.yaml`]: [
      'apiVersion: catalog.ai-agent-setup/v1',
      'kind: Skill',
      `id: ${id}`,
      `name: ${id} name`,
      `description: "Use when the team's mobile release checklist applies (${id})."`,
      'version: 1.0.0',
      'category: mobile',
      'status: experimental',
      'dependencies: []',
      'requiredContext:',
      '  projectSignals: []',
      '  files: []',
      'supportedAdapters:',
      '  claude-code: native',
      '  codex: native',
      'requiredPermissions:',
      '  - fs.read',
      ...extra,
      'inputSchema: null',
      'outputSchema: null',
      'validation: null',
      `body: ${id}.md`,
      `triggers: "Use when the team's mobile release checklist applies (${id})."`,
      'resources: []',
      'disableImplicit: false',
      '',
    ].join('\n'),
    [`skills/${id}.md`]: `# ${id}\n\nCheck the release notes before tagging.\n`,
  };
}

function manifest(version = '1.0.0', more: string[] = []): string {
  return ['apiVersion: pack.ai-agent-setup/v1', 'id: acme-mobile', 'name: Acme mobile', `version: ${version}`, 'description: Mobile release conventions of the Acme team.', 'license: MIT', 'compatibility:', '  toolkit: ">=2.0.0 <3.0.0"', ...more, ''].join('\n');
}

const packFiles = (version = '1.0.0', more: string[] = []) => ({ 'pack.yaml': manifest(version, more), ...skill('skill.acme-release') });
const project = () => writeTree({ 'package.json': '{"name":"demo","version":"1.0.0"}\n', '.ai-agent-setup/.keep': '' }, 'packs-project-');

function gitRepo(files: Record<string, string>): { dir: string; commit: () => string; git: (...args: string[]) => string } {
  const dir = writeTree(files, 'packs-repo-');
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'v1');
  return { dir, git, commit: () => git('rev-parse', 'HEAD') };
}

async function cli(cwd: string, argv: string[], answers: string[] = []) {
  let out = '';
  let err = '';
  const queue = [...answers];
  const io: CliIO = { cwd, write: (text) => void (out += text), error: (text) => void (err += text), ask: answers.length ? () => Promise.resolve(queue.shift() ?? '') : null };
  return { code: await main(argv, io), out, err };
}

describe('pack versions (P4)', () => {
  it('should order versions and match ranges', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBeLessThan(0);
    expect(satisfies('2.1.1', '>=2.0.0 <3.0.0')).toBe(true);
    expect(satisfies('3.0.0', '>=2.0.0 <3.0.0')).toBe(false);
    expect(satisfies('1.4.2', '^1.2.0')).toBe(true);
    expect(satisfies('2.0.0', '^1.2.0')).toBe(false);
    expect(satisfies('0.3.1', '^0.3.0')).toBe(true);
    expect(satisfies('0.4.0', '^0.3.0')).toBe(false);
    expect(satisfies('1.2.9', '~1.2.0')).toBe(true);
    expect(satisfies('1.3.0', '~1.2.0')).toBe(false);
    expect(() => satisfies('1.0.0', '>=one')).toThrow();
  });
});

describe('pack content rules (P4)', () => {
  it('should accept a text-only pack of allowed entries', () => {
    const dir = writeTree({ ...packFiles(), 'README.md': '# Acme\n' }, 'pack-ok-');
    expect(inspectPack(dir)).toMatchObject({ problems: [], permissions: [], entries: [{ id: 'skill.acme-release', kind: 'Skill', status: 'experimental' }] });
  });

  it('should refuse code, links, tools, policies and references outside the pack', () => {
    const dir = writeTree({ ...packFiles(), 'skills/run.js': 'process.exit(1)\n', 'skills/notes.md': 'x\n', 'policies/p.yaml': 'x: 1\n', 'tools/tool.x.yaml': 'kind: Tool\n' }, 'pack-bad-');
    chmodSync(join(dir, 'skills/notes.md'), 0o755);
    symlinkSync('/etc/hosts', join(dir, 'skills/hosts.md'));
    writeFileSync(join(dir, 'skills/skill.acme-release.yaml'), readFileSync(join(dir, 'skills/skill.acme-release.yaml'), 'utf8').replace('body: skill.acme-release.md', 'body: ../../../etc/hosts'));
    const problems = inspectPack(dir).problems.join('\n');
    expect(problems).toContain('skills/run.js: only text files are allowed');
    expect(problems).toContain('skills/notes.md: executable files are not allowed');
    expect(problems).toContain('skills/hosts.md: symbolic links are not allowed');
    expect(problems).toContain('policies/: a pack may only contain');
    expect(problems).toContain('tools/: a pack may only contain');
    expect(problems).toContain('../../../etc/hosts points outside the pack');
  });

  it('should hold entries to the permission ceiling unless a person grants more', () => {
    const dir = writeTree({ 'pack.yaml': manifest(), ...skill('skill.acme-release', ['  - net.fetch', '  - vcs.push']) }, 'pack-perm-');
    const refused = inspectPack(dir);
    expect(refused.permissions).toEqual([
      { permission: 'net.fetch', entries: ['skill.acme-release'] },
      { permission: 'vcs.push', entries: ['skill.acme-release'] },
    ]);
    expect(refused.problems).toHaveLength(2);
    expect(inspectPack(dir, ['net.fetch']).problems).toEqual([expect.stringContaining('vcs.push')]);
    expect(inspectPack(dir, ['net.fetch', 'vcs.push']).problems).toEqual([]);
  });
});

describe('pack install, setup and rollback (P4)', () => {
  it('should install a local pack, lock its digest and add its entries to setup', async () => {
    const root = project();
    const source = writeTree(packFiles(), 'pack-src-');
    const preview = await previewPack(root, source);
    expect(preview.problems).toEqual([]);
    installPack(root, preview, 'Test Person', now());

    const lock = readPacksLock(root);
    expect(new SchemaValidator(join(REPO_ROOT, 'catalog', 'schemas')).validate('urn:ai-agent-setup:contracts:v1:packs-lock', lock)).toEqual({ valid: true, errors: [] });
    expect(lock.packs[0]).toMatchObject({ id: 'acme-mobile', version: '1.0.0', license: 'MIT', source: { type: 'local', path: source }, digest: preview.digest, installedBy: 'Test Person' });
    expect(verifyPacks(root)).toEqual([expect.objectContaining({ id: 'acme-mobile', status: 'ok' })]);

    const setup = runSetup({ root, adapters: ['claude-code'], distDir: DIST, now });
    const written = setup.plan.changes.map((change) => change.path).filter((path) => path.includes('acme-release'));
    expect(written.length).toBeGreaterThan(0);
    expect(readFileSync(join(root, written[0]!), 'utf8')).toContain('Check the release notes before tagging.');
    expect(new CatalogExplorer(root).search({ source: 'acme-mobile' }).map((item) => item.id)).toEqual(['skill.acme-release']);
  });

  it('should refuse a pack whose files changed after install, in setup and in verify', async () => {
    const root = project();
    installPack(root, await previewPack(root, writeTree(packFiles(), 'pack-src-')), 'Test Person', now());
    writeFileSync(join(root, '.ai-agent-setup/packs/acme-mobile/skills/skill.acme-release.md'), '# changed by someone\n');
    expect(verifyPacks(root)[0]!.status).toBe('changed');
    expect(() => runSetup({ root, adapters: ['claude-code'], distDir: DIST, now })).toThrow(/acme-mobile \(changed\)/);
  });

  it('should refuse id conflicts, missing dependencies, toolkit mismatch and a wrong digest pin', async () => {
    const root = project();
    const clash = await previewPack(root, writeTree({ 'pack.yaml': manifest(), ...skill('skill.build-resolve-android') }, 'pack-clash-'));
    expect(clash.problems.join('\n')).toContain('E_DUPLICATE_ID');
    const needs = await previewPack(root, writeTree(packFiles('1.0.0', ['dependencies:', '  - id: acme-base', '    version: ^1.0.0']), 'pack-dep-'));
    expect(needs.problems).toContain('needs pack acme-base ^1.0.0: install it first');
    const future = await previewPack(root, writeTree({ ...packFiles(), 'pack.yaml': manifest().replace('">=2.0.0 <3.0.0"', '">=9.0.0"') }, 'pack-future-'));
    expect(future.problems.join('\n')).toMatch(/needs toolkit >=9\.0\.0/);
    const pinned = await previewPack(root, writeTree(packFiles(), 'pack-pin-'), { digest: `sha256:${'0'.repeat(64)}` });
    expect(pinned.problems.join('\n')).toContain('is not the pinned');
    expect(() => installPack(root, pinned, 'Test Person')).toThrow(/Pack not installed/);
  });

  it('should update from git to a new commit, delete files the new version dropped, and roll back', async () => {
    const root = project();
    const repo = gitRepo({ ...packFiles(), ...skill('skill.acme-old') });
    const first = repo.commit();
    installPack(root, await previewPack(root, `git+file://${repo.dir}#main`), 'Test Person', now());
    expect(readPacksLock(root).packs[0]!.source).toEqual({ type: 'git', url: `file://${repo.dir}`, ref: 'main', commit: first });
    expect(existsSync(join(root, '.ai-agent-setup/packs/acme-mobile/.git'))).toBe(false);

    writeFileSync(join(repo.dir, 'pack.yaml'), manifest('1.1.0'));
    repo.git('rm', '-q', 'skills/skill.acme-old.yaml', 'skills/skill.acme-old.md');
    repo.git('commit', '-qam', 'v1.1');
    const locked = readPacksLock(root).packs[0]!;
    const update = await previewPack(root, updateSpec(locked), { update: locked.id });
    expect(update.problems).toEqual([]);
    expect(update.changes).toEqual({ added: [], changed: ['pack.yaml'], removed: ['skills/skill.acme-old.md', 'skills/skill.acme-old.yaml'] });
    installPack(root, update, 'Test Person', now());
    expect(readPacksLock(root).packs[0]).toMatchObject({ version: '1.1.0', source: { commit: repo.commit() } });
    expect(existsSync(join(root, '.ai-agent-setup/packs/acme-mobile/skills/skill.acme-old.md'))).toBe(false);

    rollback(root);
    expect(readPacksLock(root).packs[0]).toMatchObject({ version: '1.0.0', source: { commit: first } });
    expect(readFileSync(join(root, '.ai-agent-setup/packs/acme-mobile/skills/skill.acme-old.md'), 'utf8')).toContain('acme-old');
    expect(verifyPacks(root)[0]!.status).toBe('ok');
  });

  it('should install from a registry index only when the fetched files match its digest', async () => {
    const root = project();
    const repo = gitRepo(packFiles());
    const entry = indexEntry(repo.dir, { url: `file://${repo.dir}`, commit: repo.commit() });
    writeFileSync(join(root, 'index.json'), JSON.stringify({ schemaVersion: 'pack-index/v1', packs: [entry] }));
    writeFileSync(join(root, PACKS_CONFIG), JSON.stringify({ registries: { acme: 'index.json', bad: 'bad.json', far: 'http://example.invalid/index.json' } }));
    writeFileSync(join(root, 'bad.json'), JSON.stringify({ schemaVersion: 'pack-index/v1', packs: [{ ...entry, digest: `sha256:${'1'.repeat(64)}` }] }));

    const good = await previewPack(root, 'acme:acme-mobile@1.0.0');
    expect(good.problems).toEqual([]);
    expect(good.source).toMatchObject({ type: 'registry', registry: 'acme', commit: repo.commit() });
    expect((await previewPack(root, 'bad:acme-mobile')).problems.join('\n')).toContain('the registry published');
    await expect(previewPack(root, 'far:acme-mobile')).rejects.toThrow(/must be served over https/);
    await expect(previewPack(root, 'official:acme-mobile')).rejects.toThrow(/No official pack registry is published yet/);
    await expect(previewPack(root, 'acme:acme-mobile@9.9.9')).rejects.toThrow(/has no pack acme-mobile@9\.9\.9/);
  });

  it('should read a registry index over http on this machine', async () => {
    const root = project();
    const repo = gitRepo(packFiles());
    const body = JSON.stringify({ schemaVersion: 'pack-index/v1', packs: [indexEntry(repo.dir, { url: `file://${repo.dir}`, commit: repo.commit() })] });
    const server = createServer((_request, response) => response.end(body));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as { port: number };
      writeFileSync(join(root, PACKS_CONFIG), JSON.stringify({ registries: { local: `http://127.0.0.1:${port}/index.json` } }));
      expect((await previewPack(root, 'local:acme-mobile')).problems).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('should keep a pack another pack needs, and roll back a removal', async () => {
    const root = project();
    installPack(root, await previewPack(root, writeTree(packFiles(), 'pack-src-')), 'Test Person', now());
    const dependent = { 'pack.yaml': manifest('1.0.0', ['dependencies:', '  - id: acme-mobile', '    version: ^1.0.0']).replace('id: acme-mobile', 'id: acme-extra'), ...skill('skill.acme-extra') };
    installPack(root, await previewPack(root, writeTree(dependent, 'pack-dep-')), 'Test Person', now());
    expect(() => removePack(root, 'acme-mobile')).toThrow('acme-extra need(s) acme-mobile; remove them first');

    removePack(root, 'acme-extra', now());
    expect(readPacksLock(root).packs.map((pack) => pack.id)).toEqual(['acme-mobile']);
    expect(existsSync(join(root, '.ai-agent-setup/packs/acme-extra'))).toBe(false);
    rollback(root);
    expect(readPacksLock(root).packs.map((pack) => pack.id)).toEqual(['acme-extra', 'acme-mobile']);
    expect(verifyPacks(root).map((check) => check.status)).toEqual(['ok', 'ok']);
  });
});

describe('pack and explore commands (P4)', () => {
  it('should need a person at a terminal who types the pack id', async () => {
    const root = project();
    const source = writeTree(packFiles(), 'pack-src-');
    const dry = await cli(root, ['pack', 'add', source, '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain('acme-mobile 1.0.0 (MIT)');
    expect(existsSync(join(root, PACKS_LOCK))).toBe(false);

    expect((await cli(root, ['pack', 'add', source, '--by', 'Test Person'])).err).toContain('needs an interactive terminal');
    expect((await cli(root, ['pack', 'add', source, '--by', 'Test Person'], ['wrong'])).code).toBe(1);
    expect(existsSync(join(root, PACKS_LOCK))).toBe(false);
    const done = await cli(root, ['pack', 'add', source, '--by', 'Test Person'], ['acme-mobile']);
    expect(done.code).toBe(0);
    expect((await cli(root, ['pack', 'verify'])).out).toBe('ok acme-mobile\n');
    expect((await cli(root, ['explore', 'release', '--pack', 'acme-mobile'])).out).toContain('[pack:acme-mobile]');
    const shown = await cli(root, ['explore', 'show', 'skill.acme-release']);
    expect(shown.out).toContain('Check the release notes before tagging.');
    expect(shown.out).toContain('setup --profile profile.standard');
  });

  it('should exit 1 and install nothing when the pack is refused', async () => {
    const root = project();
    const refused = await cli(root, ['pack', 'add', writeTree({ ...packFiles(), 'skills/run.sh': 'echo hi\n' }, 'pack-sh-'), '--by', 'Test Person'], ['acme-mobile']);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain('REFUSED: skills/run.sh: only text files are allowed');
    expect(existsSync(join(root, PACKS_LOCK))).toBe(false);
  });
});
