import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Capability, IsolationCapabilities, IsolationControl, IsolationPolicy, PreparedLaunch } from '../core/isolation';
import { realPathLoose } from '../shared/key-location';
import { RUN_MARK_ENV } from './process-tree';
import type { IsolationProvider } from './provider';

/**
 * Linux bubblewrap provider (`bwrap`, unprivileged user namespaces). The launch gets its own mount,
 * pid, ipc and uts namespaces (and network namespace under deny-all): the root filesystem is mounted
 * read-only, confined roots (home, temporary directories) are replaced by empty tmpfs, and only the
 * workspace and listed paths are mounted back. Same OS user: no identity separation.
 *
 * Differences from Seatbelt, stated in the capabilities: a program written to the scratch area or
 * the workspace can be executed (bubblewrap cannot mount noexec); no seccomp filter is installed.
 */
const CANDIDATES = ['/usr/bin/bwrap', '/usr/local/bin/bwrap'];

/** Fixed locations only: a `bwrap` found through PATH could be any program. */
export function bwrapPath(): string | null {
  return CANDIDATES.find((path) => existsSync(path)) ?? null;
}

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const unique = (paths: string[]) => [...new Set(paths.map(realPathLoose))];
const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

/**
 * bwrap arguments for a policy. bwrap applies mounts in order, so: read-only root, fresh /dev and
 * /proc, confined roots emptied, then the paths the launch needs mounted back, then runtime state
 * made read-only and protected paths hidden again whatever re-opened them.
 */
export function bwrapArguments(policy: IsolationPolicy, scratch: string): string[] {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'];
  // A root inside another one is already emptied by the outer tmpfs, which also removes its mount point.
  const roots = unique(policy.confinedRoots).filter(isDirectory);
  const confined = roots.filter((root) => !roots.some((other) => other !== root && within(root, other)));
  const readable = unique(policy.readable).filter(existsSync);
  const writable = unique([policy.workspace, scratch, ...policy.writable]).filter(existsSync);
  for (const root of confined) args.push('--tmpfs', root);
  for (const path of readable) args.push('--ro-bind', path, path);
  for (const path of writable) args.push('--bind', path, path);
  for (const path of unique(policy.workspaceReadOnly)) args.push('--ro-bind', path, path);
  // A protected path under a confined root is already hidden unless something re-opened it; masking
  // it again would only add an empty mount point that names it.
  const reopened = [...readable, ...writable];
  const hidden = (path: string) => confined.some((root) => within(path, root)) && !reopened.some((open) => within(path, open) || within(open, path));
  for (const path of unique(policy.protected).filter((item) => existsSync(item) && !hidden(item))) {
    if (isDirectory(path)) args.push('--tmpfs', path, '--remount-ro', path);
    else args.push('--ro-bind', '/dev/null', path);
  }
  // Last, once every mount point inside them exists: the emptied roots take no writes either.
  for (const root of confined) args.push('--remount-ro', root);
  args.push('--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try', '--new-session', '--die-with-parent');
  if (policy.network.mode === 'deny-all') args.push('--unshare-net');
  return args;
}

let probeResult: Capability | null = null;

/** Proves on this machine that bwrap starts and hides a directory, once per process. */
function liveProbe(): Capability {
  probeResult ??= probe();
  return probeResult;
}

function probe(): Capability {
  const bwrap = bwrapPath();
  if (process.platform !== 'linux' || !bwrap) return { status: 'UNSUPPORTED', reason: `bubblewrap is not installed (${CANDIDATES.join(' or ')})` };
  const dir = mkdtempSync(join(tmpdir(), 'ai-agent-setup-probe-'));
  try {
    const secret = join(dir, 'secret');
    writeFileSync(secret, 'probe');
    const base = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid'];
    const control = spawnSync(bwrap, [...base, '/bin/cat', secret], { encoding: 'utf8' });
    if (control.status !== 0 || control.stdout !== 'probe') {
      const why = (control.stderr || control.error?.message || '').trim().split('\n')[0];
      return { status: 'UNSUPPORTED', reason: `bwrap cannot create a sandbox on this machine (${why || `exit ${control.status}`}); unprivileged user namespaces may be disabled or restricted by AppArmor` };
    }
    const denied = spawnSync(bwrap, [...base, '--tmpfs', dir, '/bin/cat', secret], { encoding: 'utf8' });
    if (denied.status === 0 || denied.stdout.includes('probe')) return { status: 'UNSUPPORTED', reason: 'bwrap did not hide a directory on this machine' };
    return { status: 'SUPPORTED', reason: 'a hidden directory stayed hidden inside bwrap on this machine' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const bubblewrapProvider: IsolationProvider = {
  id: 'linux-bubblewrap',
  capabilities(): IsolationCapabilities {
    const probe = liveProbe();
    const ok = probe.status === 'SUPPORTED';
    const when = (reason: string): Capability => (ok ? { status: 'SUPPORTED', reason } : probe);
    const controls: Record<IsolationControl, Capability> = {
      'identity-separation': { status: 'UNSUPPORTED', reason: 'the sandbox runs as the same OS user; a separate principal needs profile isolated' },
      'filesystem-read': when('home and temporary directories are replaced by empty read-only tmpfs (they list as empty rather than refusing); only the workspace and listed paths are mounted back'),
      'filesystem-write': when('the root filesystem and the emptied home and temporary directories are read-only; writes only to the workspace (not its runtime state), the scratch area and listed host state'),
      'secret-isolation': when('protected paths are hidden (empty directory or /dev/null); the environment is reduced to an allowlist'),
      'process-exec': when('programs run only from the read-only system, the workspace, the scratch area and listed paths; children inherit the namespaces (no_new_privs). Unlike Seatbelt, a program the agent writes to the scratch area or workspace can run'),
      'process-signal': when('own pid namespace: processes of the user outside the sandbox cannot be seen or signalled; all sandbox processes end with it'),
      'network-deny': when('own network namespace with loopback only'),
      'network-allowlist': { status: 'UNSUPPORTED', reason: 'bubblewrap has no network filter; a domain allowlist would need a proxy that is not implemented' },
      'approval-boundary': when('the agent cannot write runtime state or read the key; events go through a host-side inbox; approvals need the user terminal'),
    };
    return {
      provider: 'linux-bubblewrap',
      platform: 'linux',
      profiles: {
        none: { status: 'SUPPORTED', reason: 'no isolation' },
        restricted: ok ? { status: 'SUPPORTED', reason: 'kernel namespaces through bubblewrap, same OS user' } : probe,
        isolated: { status: 'UNSUPPORTED', reason: 'needs a separate OS user; bubblewrap keeps the same user' },
      },
      controls,
    };
  },
  prepare(policy, command, args): PreparedLaunch {
    const bwrap = bwrapPath();
    if (!bwrap) throw new Error('bubblewrap is not installed; nothing was started');
    // Runtime state must exist to be mounted read-only; otherwise the agent could create it.
    for (const path of policy.workspaceReadOnly) mkdirSync(path, { recursive: true });
    const scratch = realPathLoose(mkdtempSync(join(tmpdir(), 'ai-agent-setup-sandbox-')));
    const env = { ...policy.environment, TMPDIR: `${scratch}/`, [RUN_MARK_ENV]: randomBytes(16).toString('hex') };
    return {
      requested: policy.profile,
      applied: 'restricted',
      provider: 'linux-bubblewrap',
      platform: 'linux',
      command: bwrap,
      args: [...bwrapArguments(policy, scratch), '--', command, ...args],
      env,
      scratch,
      enforced: ['filesystem-read', 'filesystem-write', 'secret-isolation', 'process-exec', 'process-signal', 'approval-boundary', ...(policy.network.mode === 'deny-all' ? (['network-deny'] as const) : [])],
      notEnforced: [
        { control: 'identity-separation', reason: 'same OS user (profile isolated needs a separate OS user)' },
        ...(policy.network.mode === 'allow-all' ? [{ control: 'network-deny' as const, reason: 'network allowed by the policy' }] : []),
        { control: 'network-allowlist', reason: 'not available with bubblewrap' },
      ],
      cleanup: () => rmSync(scratch, { recursive: true, force: true }),
    };
  },
};
