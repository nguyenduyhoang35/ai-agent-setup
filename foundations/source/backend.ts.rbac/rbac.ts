// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.ts.rbac 1.0.0 (https://github.com/nguyenduyhoang35/ai-agent-setup)

/** Who is asking. Roles come from your identity provider; never from the request body. */
export interface Principal {
  id: string;
  roles: readonly string[];
  tenantId?: string;
}

/** What is being acted on. Load it (or its owner and tenant) before deciding. */
export interface Resource {
  type: string;
  id?: string;
  ownerId?: string;
  tenantId?: string;
}

/** `own`: only resources the principal owns; `tenant`: resources of the principal's tenant; `any`: all. */
export type Scope = 'own' | 'tenant' | 'any';

/** `<resource type>:<action>`, for example `invoice:approve`; `*` matches any action of the type. */
export interface Grant {
  permission: string;
  scope: Scope;
}

export interface RoleDefinition {
  inherits?: readonly string[];
  grants: readonly Grant[];
}

export type PolicyConfig = Readonly<Record<string, RoleDefinition>>;

export interface Decision {
  allowed: boolean;
  /** Why, in words a log reader or an auditor understands. */
  reason: string;
  /** The role and grant that allowed it. */
  matched?: { role: string; grant: Grant };
}

export interface Policy {
  decide(principal: Principal, action: string, resource: Resource): Decision;
  /** Permissions of a role after inheritance, for display or admin screens. */
  grantsOf(role: string): Grant[];
}

const SCOPE_ORDER: Record<Scope, number> = { any: 0, tenant: 1, own: 2 };

function inScope(scope: Scope, principal: Principal, resource: Resource): boolean {
  switch (scope) {
    case 'any':
      return true;
    case 'tenant':
      return principal.tenantId !== undefined && principal.tenantId === resource.tenantId;
    case 'own':
      return resource.ownerId !== undefined && resource.ownerId === principal.id && (resource.tenantId === undefined || resource.tenantId === principal.tenantId);
  }
}

/**
 * Builds a deny-by-default policy. Role inheritance is resolved once; a cycle or an unknown parent is a
 * configuration error raised at start-up, not a silent deny at run time.
 */
export function createPolicy(config: PolicyConfig): Policy {
  const resolved = new Map<string, Grant[]>();
  const resolve = (role: string, trail: string[]): Grant[] => {
    const cached = resolved.get(role);
    if (cached) return cached;
    if (trail.includes(role)) throw new Error(`role inheritance cycle: ${[...trail, role].join(' → ')}`);
    const definition = config[role];
    if (!definition) throw new Error(`unknown role "${role}"${trail.length ? ` (inherited by ${trail[trail.length - 1]})` : ''}`);
    const grants = [...definition.grants, ...(definition.inherits ?? []).flatMap((parent) => resolve(parent, [...trail, role]))];
    // Widest scope first, so the reason names the grant that matters.
    grants.sort((a, b) => SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope]);
    resolved.set(role, grants);
    return grants;
  };
  for (const role of Object.keys(config)) resolve(role, []);

  return {
    grantsOf: (role) => [...(resolved.get(role) ?? [])],
    decide(principal, action, resource) {
      const permission = `${resource.type}:${action}`;
      for (const role of principal.roles) {
        for (const grant of resolved.get(role) ?? []) {
          if (grant.permission !== permission && grant.permission !== `${resource.type}:*`) continue;
          if (inScope(grant.scope, principal, resource)) return { allowed: true, reason: `role ${role} grants ${grant.permission} on ${grant.scope} resources`, matched: { role, grant } };
        }
      }
      const unknown = principal.roles.filter((role) => !resolved.has(role));
      return { allowed: false, reason: `no role of ${principal.id} grants ${permission} on this ${resource.type}${unknown.length ? ` (unknown roles ignored: ${unknown.join(', ')})` : ''}` };
    },
  };
}

/** Throws the error your boundary maps to 403 (or 404, to hide that the resource exists). */
export function assertAllowed(decision: Decision, toError: (decision: Decision) => Error): void {
  if (!decision.allowed) throw toError(decision);
}
