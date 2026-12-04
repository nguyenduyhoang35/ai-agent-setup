import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CAPABILITIES, HOSTS, hostById, type Capability, type HostId, type HostProfile } from '../adapters/common/host-matrix';
import { resolveExecutable } from './isolation';

/** Contract `urn:ai-agent-setup:contracts:v1:host-matrix` (catalog/schemas/host-matrix.schema.json). */
export interface HostMatrixDocument {
  schemaVersion: 'host-matrix/v1';
  capabilities: Capability[];
  hosts: HostProfile[];
}

export function hostMatrix(hosts: readonly HostProfile[] = HOSTS): HostMatrixDocument {
  return { schemaVersion: 'host-matrix/v1', capabilities: [...CAPABILITIES], hosts: [...hosts] };
}

export interface HostPresence {
  host: HostId;
  /** The program found on PATH, or null; editor-only hosts have no program. */
  executable: { name: string; path: string | null } | null;
  /** The host's instruction and rule paths that exist in this project. */
  projectFiles: string[];
  /** What was looked at. Finding a program or a file does not show that the host reads it. */
  note: string;
}

/**
 * `hosts check`: which host programs are on PATH and which host files the project has. Read-only:
 * no host is started, no file is written.
 */
export function checkHosts(root: string, ids: readonly HostId[] = HOSTS.map((host) => host.id)): HostPresence[] {
  return ids.map((id) => {
    const host = hostById(id);
    return {
      host: id,
      executable: host.executable ? { name: host.executable, path: resolveExecutable(host.executable) } : null,
      projectFiles: host.configPaths.filter((path) => existsSync(join(root, path))),
      note: 'presence only: a host is verified by a run on it (see the evidence of each capability)',
    };
  });
}

/** Why a host cannot do something, with what a person can do instead; null when it can. */
export function unsupportedMessage(id: HostId, capability: Capability): string | null {
  const host = hostById(id);
  const claim = host.claims[capability];
  if (claim.support !== 'unsupported') return null;
  return `UNSUPPORTED: ${host.name} has no ${capability} in this toolkit (${claim.mechanism}). Instead: ${claim.fallback}`;
}
