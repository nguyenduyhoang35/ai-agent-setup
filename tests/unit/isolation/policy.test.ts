import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ISOLATION_CONTROLS, policyProblems, type Capability, type IsolationCapabilities, type IsolationControl, type IsolationPolicy } from '../../../src/core/isolation';
import { noneProvider, providerFor, unsupportedProvider } from '../../../src/isolation';
import { allControls } from '../../../src/isolation/provider';
import { platformMatrix } from '../../../src/isolation/registry';
import { bwrapArguments } from '../../../src/isolation/bubblewrap';
import { seatbeltProfile } from '../../../src/isolation/seatbelt';
import { writeTree } from '../../helpers/fs-tree';

const SUPPORTED: Capability = { status: 'SUPPORTED', reason: 'ok' };

function capabilities(overrides: Partial<Record<IsolationControl, Capability>> = {}, isolated: Capability = SUPPORTED): IsolationCapabilities {
  return { provider: 'test', platform: 'test', profiles: { none: SUPPORTED, restricted: SUPPORTED, isolated }, controls: { ...allControls(SUPPORTED), ...overrides } };
}

function policy(overrides: Partial<IsolationPolicy> = {}): IsolationPolicy {
  return {
    profile: 'restricted',
    network: { mode: 'allow-all' },
    workspace: '/zz/work/project',
    workspaceReadOnly: ['/zz/work/project/.ai-agent-setup'],
    readable: ['/zz/runtime'],
    writable: ['/zz/home/u/.codex'],
    protected: ['/zz/home/u/.ssh', '/zz/keys'],
    confinedRoots: ['/zz/home/u', '/zz/tmp'],
    environment: { PATH: '/usr/bin' },
    ...overrides,
  };
}

describe('policyProblems (fail closed, never substitute a profile)', () => {
  it('should accept a policy every required control supports', () => {
    expect(policyProblems(policy(), capabilities())).toEqual([]);
  });

  it('should refuse a profile the provider does not support', () => {
    expect(policyProblems(policy({ profile: 'isolated' }), capabilities({}, { status: 'UNSUPPORTED', reason: 'no OS user' }))).toEqual([expect.stringContaining('profile isolated is UNSUPPORTED') as unknown]);
  });

  it('should refuse when a required control is not enforced', () => {
    expect(policyProblems(policy(), capabilities({ 'process-signal': { status: 'PARTIAL', reason: 'half' } }))).toEqual(['process-signal is PARTIAL: half']);
    expect(policyProblems(policy({ profile: 'isolated' }), capabilities({ 'identity-separation': { status: 'NOT_VERIFIED', reason: 'unknown' } }))).toEqual(['identity-separation is NOT_VERIFIED: unknown']);
  });

  it('should refuse a network policy it cannot enforce', () => {
    const noNetwork = capabilities({ 'network-deny': { status: 'UNSUPPORTED', reason: 'no' }, 'network-allowlist': { status: 'UNSUPPORTED', reason: 'no domains' } });
    expect(policyProblems(policy({ network: { mode: 'deny-all' } }), noNetwork)).toEqual(['network deny-all cannot be enforced: no']);
    expect(policyProblems(policy({ network: { mode: 'allowlist', hosts: ['a.example'] } }), noNetwork)).toEqual(['network allowlist cannot be enforced: no domains']);
    expect(policyProblems(policy({ network: { mode: 'allowlist', hosts: ['a.example'] } }), capabilities())).toEqual([]);
  });

  it('should refuse a network restriction with profile none instead of pretending', () => {
    expect(policyProblems(policy({ profile: 'none', network: { mode: 'deny-all' } }), capabilities())).toEqual([expect.stringContaining('profile none enforces nothing') as unknown]);
  });

  it('should refuse a relative workspace and a workspace inside a protected path', () => {
    expect(policyProblems(policy({ workspace: 'project' }), capabilities())).toEqual(['workspace must be an absolute path']);
    expect(policyProblems(policy({ workspace: 'C:\\work' }), capabilities())).toEqual([]);
    expect(policyProblems(policy({ workspace: '/zz/home/u/.ssh/project' }), capabilities())).toEqual([expect.stringContaining('inside a protected path /zz/home/u/.ssh') as unknown]);
    expect(policyProblems(policy({ workspace: '/zz/keys' }), capabilities())).toHaveLength(1);
  });
});

describe('providers and platform matrix', () => {
  it.each([
    ['win32', 'windows-appcontainer'],
    ['freebsd', 'unknown'],
  ] as const)('should refuse restricted on %s (no provider), never start a plain process', (platform, id) => {
    const provider = providerFor('restricted', platform);
    expect(provider.id).toBe(id);
    expect(provider.capabilities().profiles.restricted.status).toBe('UNSUPPORTED');
    expect(() => provider.prepare(policy(), '/zz/bin/agent', [])).toThrow(/cannot start anything/);
  });

  it('should refuse isolated everywhere until an OS user is set up with permission', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const caps = providerFor('isolated', platform).capabilities();
      expect(caps.profiles.isolated).toMatchObject({ status: 'UNSUPPORTED', reason: expect.stringContaining('requires your permission') as unknown });
      expect(policyProblems(policy({ profile: 'isolated' }), caps).length).toBeGreaterThan(0);
    }
  });

  it('should claim nothing for profile none and pass the environment unchanged', () => {
    expect(providerFor('none')).toBe(noneProvider);
    expect(Object.values(noneProvider.capabilities().controls).every((capability) => capability.status === 'UNSUPPORTED')).toBe(true);
    const launch = noneProvider.prepare(policy({ profile: 'none' }), '/zz/bin/agent', ['-x']);
    expect(launch).toMatchObject({ applied: 'none', command: '/zz/bin/agent', args: ['-x'], scratch: null, enforced: [] });
    expect(launch.notEnforced).toHaveLength(ISOLATION_CONTROLS.length);
    expect(launch.env.PATH).toBe(process.env.PATH);
    launch.cleanup();
  });

  it('should describe a refused provider with its reason on every control', () => {
    const caps = unsupportedProvider('x', 'plan9', 'because').capabilities();
    expect(caps.controls['filesystem-read']).toEqual({ status: 'UNSUPPORTED', reason: 'because' });
    expect(caps.profiles.none.status).toBe('SUPPORTED');
  });

  it('should use bubblewrap on Linux, and refuse it where the live probe has not run', () => {
    const provider = providerFor('restricted', 'linux');
    expect(provider.id).toBe('linux-bubblewrap');
    if (process.platform !== 'linux') {
      expect(provider.capabilities().profiles.restricted.status).toBe('UNSUPPORTED');
      expect(() => provider.prepare(policy(), '/zz/bin/agent', [])).toThrow(/nothing was started/);
    }
  });

  it('should report Windows as UNSUPPORTED, and macOS and Linux from a live probe on that platform only', () => {
    const matrix = platformMatrix();
    expect(matrix.map((row) => row.platform)).toEqual(['macOS', 'Linux', 'Windows']);
    expect(matrix[2]!.status).toBe('UNSUPPORTED');
    for (const row of matrix.slice(0, 2)) expect(['PARTIAL', 'UNSUPPORTED', 'NOT_VERIFIED']).toContain(row.status);
    if (process.platform !== 'darwin') expect(matrix[0]!.status).toBe('NOT_VERIFIED');
    if (process.platform !== 'linux') expect(matrix[1]!.status).toBe('NOT_VERIFIED');
  });
});

describe('bwrapArguments', () => {
  // bwrap runs on Linux only; Windows paths have no meaning to it.
  it.skipIf(process.platform === 'win32')('should empty the confined roots before mounting the workspace back, and hide protected paths last', () => {
    const home = writeTree({ '.ssh/id_rsa': 'FAKE', 'work/app.js': 'x', 'tmp/x': 'x' }, 'bwrap-args-');
    const keys = writeTree({ 'key.bin': 'FAKE' }, 'bwrap-keys-');
    const args = bwrapArguments(
      policy({ workspace: join(home, 'work'), confinedRoots: [home, join(home, 'tmp')], protected: [join(home, '.ssh'), keys, join(home, 'missing')], readable: [], writable: [], workspaceReadOnly: [join(home, 'work', '.ai-agent-setup')], network: { mode: 'deny-all' } }),
      join(home, 'scratch-missing'),
    );
    const real = (path: string) => realpathSync(path);
    const at = (flag: string, path: string) => args.findIndex((arg, index) => arg === flag && args[index + 1] === path);
    expect(args.slice(0, 3)).toEqual(['--ro-bind', '/', '/']);
    expect(at('--tmpfs', real(home))).toBeGreaterThan(0);
    expect(at('--bind', real(join(home, 'work')))).toBeGreaterThan(at('--tmpfs', real(home)));
    expect(at('--ro-bind', join(real(join(home, 'work')), '.ai-agent-setup'))).toBeGreaterThan(at('--bind', real(join(home, 'work'))));
    // Outside every confined root: hidden after the mounts; inside one and not re-opened: no mount point naming it.
    expect(at('--tmpfs', real(keys))).toBeGreaterThan(at('--bind', real(join(home, 'work'))));
    expect(args).not.toContain(real(join(home, '.ssh')));
    // A confined root inside another is covered by the outer tmpfs; remounting it would fail.
    expect(args).not.toContain(real(join(home, 'tmp')));
    expect(at('--remount-ro', real(home))).toBeGreaterThan(at('--tmpfs', real(keys)));
    expect(args.join(' ')).not.toContain('missing');
    expect(args).toEqual(expect.arrayContaining(['--unshare-pid', '--unshare-net', '--new-session', '--die-with-parent']));
    expect(bwrapArguments(policy({ network: { mode: 'allow-all' } }), '/zz/s')).not.toContain('--unshare-net');
  });
});

describe.skipIf(process.platform === 'win32')('seatbeltProfile', () => {
  it('should close the protected paths after re-opening the workspace (last rule wins)', () => {
    const profile = seatbeltProfile(policy(), '/zz/scratch');
    const lines = profile.split('\n');
    const reopen = lines.findIndex((line) => line.startsWith('(allow file-read*'));
    const protect = lines.findIndex((line) => line.startsWith('(deny file-read* file-write* process-exec*'));
    expect(reopen).toBeGreaterThan(0);
    expect(protect).toBeGreaterThan(reopen);
    expect(lines[protect]).toContain('"/zz/home/u/.ssh"');
    expect(profile).toContain('(deny file-write* (subpath "/zz/work/project/.ai-agent-setup"))');
    expect(profile).toContain('(deny process-exec* (subpath "/zz/scratch"))');
    expect(profile).toContain('(allow signal (target same-sandbox))');
    expect(profile).toContain('(deny appleevent-send)');
    expect(profile).toContain('com.apple.pasteboard.1');
  });

  it('should deny network traffic only for deny-all', () => {
    expect(seatbeltProfile(policy(), '/zz/scratch')).not.toContain('network-outbound');
    expect(seatbeltProfile(policy({ network: { mode: 'deny-all' } }), '/zz/scratch')).toContain('(deny network-outbound (remote ip))');
  });

  it('should escape quotes and backslashes in paths', () => {
    expect(seatbeltProfile(policy({ workspace: '/zz/work/a"b\\c', confinedRoots: [], protected: [], workspaceReadOnly: [] }), '/zz/scratch')).toContain('(subpath "/zz/work/a\\"b\\\\c")');
  });
});
