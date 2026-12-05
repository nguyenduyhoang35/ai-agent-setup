import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CatalogExplorer } from '../../../src/app/explore';
import { indexEntry, installPack, PACK_APPROVALS, PACKS_CONFIG, PACKS_LOCK, previewPack, readPacksLock, removePack, updateSpec, verifyPacks } from '../../../src/app/packs';
import { runSetup } from '../../../src/app/setup';
import { main, type CliIO } from '../../../src/cli/main';
import { rollback } from '../../../src/installer/rollback';
import { compareVersions, inspectPack, packDigest, PERMISSION_CEILING, satisfies, snapshotPack } from '../../../src/registry/packs';
import { oneLine, printable } from '../../../src/shared/printable';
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

  it('should refuse code, links, special names, tools and policies before reading any entry', () => {
    const dir = writeTree({ ...packFiles(), 'skills/run.js': 'process.exit(1)\n', 'skills/notes.md': 'x\n', 'policies/p.yaml': 'x: 1\n', 'tools/tool.x.yaml': 'kind: Tool\n', 'skills/a b.md': 'x\n' }, 'pack-bad-');
    chmodSync(join(dir, 'skills/notes.md'), 0o755);
    symlinkSync('/etc/hosts', join(dir, 'skills/hosts.md'));
    const inspection = inspectPack(dir);
    const problems = inspection.problems.join('\n');
    expect(problems).toContain('skills/run.js: only text files are allowed');
    expect(problems).toContain('skills/notes.md: executable files are not allowed');
    expect(problems).toContain('skills/hosts.md: symbolic links are not allowed');
    expect(problems).toContain('policies/: a pack may only contain');
    expect(problems).toContain('tools/: a pack may only contain');
    expect(problems).toContain('"skills/a b.md": names may use letters');
    // Nothing was parsed: a link could point at a secret, and a parser error would quote it.
    expect(inspection.entries).toEqual([]);
  });

  it('should refuse references to files outside the pack, including .git', () => {
    const outside = writeTree(packFiles(), 'pack-ref-');
    writeFileSync(join(outside, 'skills/skill.acme-release.yaml'), readFileSync(join(outside, 'skills/skill.acme-release.yaml'), 'utf8').replace('body: skill.acme-release.md', 'body: ../../../etc/hosts'));
    expect(inspectPack(outside).problems.join('\n')).toContain('../../../etc/hosts is not a file of the pack');
    const gitdir = writeTree({ ...packFiles(), '.git/body.md': '# from git\n' }, 'pack-gitdir-');
    writeFileSync(join(gitdir, 'skills/skill.acme-release.yaml'), readFileSync(join(gitdir, 'skills/skill.acme-release.yaml'), 'utf8').replace('body: skill.acme-release.md', 'body: ../.git/body.md'));
    expect(inspectPack(gitdir).problems.join('\n')).toContain('".git": names may use letters');
  });

  it('should refuse control characters, text that is not UTF-8, and !`command` lines', () => {
    const problems = (files: Record<string, string | Buffer>) => {
      const dir = writeTree(packFiles(), 'pack-text-');
      for (const [path, content] of Object.entries(files)) writeFileSync(join(dir, path), content);
      return inspectPack(dir).problems.join('\n');
    };
    expect(problems({ 'skills/skill.acme-release.md': 'a\u0000b' })).toContain('control characters are not allowed');
    expect(problems({ 'skills/skill.acme-release.md': 'title \u001b[8m hidden' })).toContain('control characters are not allowed');
    expect(problems({ 'skills/skill.acme-release.md': Buffer.from([0x23, 0xff, 0xfe]) })).toContain('not UTF-8 text');
    expect(problems({ 'skills/skill.acme-release.md': '# Release\n\nVersion: !`git describe --tags`\n' })).toContain('!`command` lines are not allowed');
  });

  it('should make agents list their tools, and count a scoped permission as the whole permission', () => {
    const agent = (tools: string, aliasOf = 'null') => ({
      'agents/agent.acme-helper.yaml': [
        'apiVersion: catalog.ai-agent-setup/v1', 'kind: Agent', 'id: agent.acme-helper', 'name: Acme helper',
        'description: Helps with the Acme release checklist.', 'version: 1.0.0', 'category: agent', 'status: experimental',
        'dependencies: []', 'requiredContext:', '  projectSignals: []', '  files: []',
        'supportedAdapters:', '  claude-code: native', '  codex: native', 'requiredPermissions: []',
        'inputSchema: null', 'outputSchema: null', 'validation: null', 'purpose: Helps with the Acme release checklist',
        'capabilities: []', 'skills: []', tools, 'modelHint: balanced', 'body: agent.acme-helper.md', `aliasOf: ${aliasOf}`, '',
      ].join('\n'),
      'agents/agent.acme-helper.md': '# Helper\n',
    });
    const inspect = (tools: string, more = '', grants: string[] = []) => inspectPack(writeTree({ 'pack.yaml': manifest(), ...agent(tools, more) }, 'pack-agent-'), grants).problems.join('\n');
    expect(inspect('tools:\n  allow: []\n  deny: []')).toContain('an agent must list the tools it needs');
    expect(inspect('tools:\n  allow: [fs.read]\n  deny: []')).toBe('');
    expect(inspect('tools:\n  allow: [cmd:project-scripts]\n  deny: []')).toContain('ask(s) for cmd, beyond what a pack may use');
    expect(inspect('tools:\n  allow: [cmd:project-scripts]\n  deny: []', '', ['cmd'])).not.toContain('beyond what a pack may use');
    expect(inspect('tools:\n  allow: [fs.write:/etc]\n  deny: []')).not.toContain('beyond');
    expect(inspect('tools:\n  allow: [fs.read]\n  deny: []', 'agent.frontend-developer')).toContain('aliasOf is for the toolkit');
  });

  it('should give two different file sets two different digests', () => {
    const one = writeTree({ ...packFiles(), 'skills/a.md': 'x\0skills/b.md\0y' }, 'pack-digest-');
    const two = writeTree({ ...packFiles(), 'skills/a.md': 'x', 'skills/b.md': 'y' }, 'pack-digest-');
    const files = (dir: string) => inspectPack(dir).files;
    expect(packDigest(one, files(one))).not.toBe(packDigest(two, files(two)));
  });

  it('should hold entries to the permission ceiling unless a person grants more', () => {
    const dir = writeTree({ 'pack.yaml': manifest(), ...skill('skill.acme-release', ['  - net.fetch', '  - vcs.push']) }, 'pack-perm-');
    const refused = inspectPack(dir);
    expect(refused.permissions).toEqual([
      { permission: 'net.fetch', entries: ['skill.acme-release'] },
      { permission: 'vcs.push', entries: ['skill.acme-release'] },
    ]);
    expect(refused.problems).toHaveLength(2);
    expect(PERMISSION_CEILING).toEqual(['fs.read', 'fs.write']);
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

describe('pack trust on this machine (P4 review)', () => {
  const installed = async () => {
    const root = project();
    installPack(root, await previewPack(root, writeTree(packFiles(), 'pack-src-')), 'Test Person', now());
    return root;
  };

  it('should refuse a lock and pack copied in without an approval made here', async () => {
    const original = await installed();
    const copy = project();
    cpSync(join(original, '.ai-agent-setup'), join(copy, '.ai-agent-setup'), { recursive: true });
    expect(verifyPacks(copy)).toEqual([expect.objectContaining({ id: 'acme-mobile', status: 'unapproved' })]);
    expect(() => runSetup({ root: copy, adapters: ['claude-code'], distDir: DIST, now })).toThrow(/acme-mobile \(not approved on this machine/);

    const forged = await installed();
    writeFileSync(join(forged, PACK_APPROVALS), '{"schemaVersion":"pack-approvals/v1","approvals":[]}\n');
    expect(verifyPacks(forged)[0]!.status).toBe('unapproved');
  });

  it('should approve a pack only through a person at a terminal, and confirm a removal', async () => {
    const original = await installed();
    const root = project();
    cpSync(join(original, '.ai-agent-setup'), join(root, '.ai-agent-setup'), { recursive: true });
    expect((await cli(root, ['pack', 'approve', 'acme-mobile', '--by', 'Test Person'])).err).toContain('needs an interactive terminal');
    expect((await cli(root, ['pack', 'approve', 'acme-mobile', '--by', 'Test Person'], ['nope'])).code).toBe(1);
    const shown = await cli(root, ['pack', 'approve', 'acme-mobile', '--by', 'Test Person'], ['acme-mobile']);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain('skills/skill.acme-release.md');
    expect(verifyPacks(root)[0]!.status).toBe('ok');

    expect((await cli(root, ['pack', 'remove', 'acme-mobile'])).err).toContain('needs an interactive terminal');
    expect(readPacksLock(root).packs).toHaveLength(1);
    expect((await cli(root, ['pack', 'remove', 'acme-mobile'], ['acme-mobile'])).code).toBe(0);
    expect(readPacksLock(root).packs).toHaveLength(0);
  });

  it('should not follow a link while snapshotting, so a parser error cannot quote what it points at', async () => {
    const secret = writeTree({ 'secret.yaml': 'token: [SECRET-VALUE-123\n' }, 'pack-secret-');
    const source = writeTree(packFiles(), 'pack-link-');
    symlinkSync(join(secret, 'secret.yaml'), join(source, 'skills/skill.acme-leak.yaml'));
    const preview = await previewPack(project(), source);
    expect(preview.problems.join('\n')).toContain('symbolic links are not allowed');
    expect(JSON.stringify(preview)).not.toContain('SECRET-VALUE-123');
    const snapshot = snapshotPack(source);
    try {
      expect(existsSync(join(snapshot.dir, 'skills/skill.acme-leak.yaml'))).toBe(false);
    } finally {
      snapshot.cleanup();
    }
  });

  it('should refuse a pack entry that would overwrite a toolkit file', async () => {
    const root = project();
    const workflow = {
      'workflows/wf.acme-debug.yaml': readFileSync(join(REPO_ROOT, 'catalog/workflows/wf.debug.yaml'), 'utf8')
        .replace('id: wf.debug', 'id: wf.acme-debug')
        .replace(/requiredPermissions:[\s\S]*?inputSchema/, 'requiredPermissions:\n  - fs.read\ninputSchema')
        .replace('body: wf.debug.md', 'body: wf.acme-debug.md')
        .replace(/neutral:[\s\S]*$/, ''),
      'workflows/wf.acme-debug.md': '# Not the real debug\n',
    };
    const preview = await previewPack(root, writeTree({ ...packFiles(), ...workflow }, 'pack-shadow-'));
    expect(preview.problems).toEqual([]);
    installPack(root, preview, 'Test Person', now());
    expect(() => runSetup({ root, adapters: ['claude-code'], distDir: DIST, now })).toThrow(/E_OUTPUT_COLLISION|would be written by both/);
  });

  it('should refuse a remote registry that points at a file:// repository, and an oversized index', async () => {
    const root = project();
    const repo = gitRepo(packFiles());
    const body = JSON.stringify({ schemaVersion: 'pack-index/v1', packs: [indexEntry(repo.dir, { url: `file://${repo.dir}`, commit: repo.commit() })] });
    writeFileSync(join(root, 'big.json'), ' '.repeat(5 * 1024 * 1024 + 1));
    writeFileSync(join(root, PACKS_CONFIG), JSON.stringify({ registries: { far: 'https://registry.example.invalid/index.json', big: 'big.json' } }));
    const realFetch = globalThis.fetch;
    globalThis.fetch = () => Promise.resolve(new Response(body));
    try {
      await expect(previewPack(root, 'far:acme-mobile')).rejects.toThrow(/may only name https:\/\/ repositories/);
    } finally {
      globalThis.fetch = realFetch;
    }
    await expect(previewPack(root, 'big:acme-mobile')).rejects.toThrow(/larger than|too large/);
  });

  it('should strip terminal control sequences from what it prints', () => {
    expect(printable('a\u001b[2Jb\u0007c\n')).toBe('a?[2Jb?c\n');
    expect(oneLine('one\ntwo\tthree\u009b')).toBe('one two three?');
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
