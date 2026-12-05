import { AGENT_BODY, AGENT_DESCRIPTION, AGENT_SKILL_NAME, agentMarker, bodyDigest } from '../../core/spec';
import type { HostId } from './host-matrix';
import { DEFAULT_RULE_HOSTS, renderRules, type RuleFile, type UnsupportedHost } from './host-rules';

/** Hosts written by `spec agents` when none are named. */
export const AGENT_HOSTS: readonly HostId[] = DEFAULT_RULE_HOSTS;

export type AgentFile = RuleFile;

/**
 * The same body in each host's format, loaded on demand by its description (see host-rules.ts).
 * Hosts without a rule format are in `unsupported`, with what a person can do instead.
 */
export function agentRules(body: string = AGENT_BODY, hosts: readonly HostId[] = AGENT_HOSTS): { files: AgentFile[]; unsupported: UnsupportedHost[] } {
  return renderRules(hosts, { name: AGENT_SKILL_NAME, description: AGENT_DESCRIPTION, tail: `${agentMarker(bodyDigest(body))}\n\n${body}` });
}

export function agentFiles(body: string = AGENT_BODY, hosts: readonly HostId[] = AGENT_HOSTS): AgentFile[] {
  return agentRules(body, hosts).files;
}
