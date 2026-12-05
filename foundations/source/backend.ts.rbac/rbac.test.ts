import { describe, expect, it } from 'vitest';
import { assertAllowed, createPolicy } from './rbac';

const invoice = { type: 'invoice', id: 'i1', ownerId: 'u1', tenantId: 't1' };
const policy = createPolicy({
  member: { grants: [{ permission: 'invoice:read', scope: 'own' }, { permission: 'invoice:create', scope: 'tenant' }] },
  accountant: { inherits: ['member'], grants: [{ permission: 'invoice:read', scope: 'tenant' }, { permission: 'invoice:approve', scope: 'tenant' }] },
  admin: { grants: [{ permission: 'invoice:*', scope: 'any' }] },
});

describe('createPolicy', () => {
  it('should deny by default', () => {
    const empty = createPolicy({ guest: { grants: [] } });
    expect(empty.decide({ id: 'u1', roles: ['guest'] }, 'read', invoice)).toMatchObject({ allowed: false });
  });

  it('should limit an own-scoped grant to the owner in the same tenant', () => {
    const member = { id: 'u1', roles: ['member'], tenantId: 't1' };
    expect(policy.decide(member, 'read', invoice).allowed).toBe(true);
    expect(policy.decide({ ...member, id: 'u2' }, 'read', invoice).allowed).toBe(false);
    expect(policy.decide(member, 'read', { ...invoice, tenantId: 't2' }).allowed).toBe(false);
  });

  it('should limit a tenant-scoped grant to the principal tenant', () => {
    const accountant = { id: 'a1', roles: ['accountant'], tenantId: 't1' };
    expect(policy.decide(accountant, 'approve', invoice).allowed).toBe(true);
    expect(policy.decide(accountant, 'approve', { ...invoice, tenantId: 't2' }).allowed).toBe(false);
    expect(policy.decide({ id: 'a2', roles: ['accountant'] }, 'approve', invoice).allowed).toBe(false);
  });

  it('should apply inherited grants and name the matching role', () => {
    const decision = policy.decide({ id: 'a1', roles: ['accountant'], tenantId: 't1' }, 'create', invoice);
    expect(decision).toMatchObject({ allowed: true, matched: { role: 'accountant', grant: { permission: 'invoice:create' } } });
    expect(policy.grantsOf('accountant').map((grant) => grant.permission)).toContain('invoice:create');
  });

  it('should match a wildcard action only for its resource type', () => {
    const admin = { id: 'x', roles: ['admin'] };
    expect(policy.decide(admin, 'delete', invoice).allowed).toBe(true);
    expect(policy.decide(admin, 'delete', { type: 'user', id: 'u9' }).allowed).toBe(false);
  });

  it('should ignore unknown roles and say so', () => {
    const decision = policy.decide({ id: 'u1', roles: ['superuser'] }, 'read', invoice);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain('unknown roles ignored: superuser');
  });

  it('should reject inheritance cycles and unknown parents at start-up', () => {
    expect(() => createPolicy({ a: { inherits: ['b'], grants: [] }, b: { inherits: ['a'], grants: [] } })).toThrow(/cycle/);
    expect(() => createPolicy({ a: { inherits: ['missing'], grants: [] } })).toThrow(/unknown role "missing"/);
  });
});

describe('assertAllowed', () => {
  it('should throw the error built from the decision', () => {
    expect(() => assertAllowed({ allowed: false, reason: 'no' }, (decision) => new Error(decision.reason))).toThrow('no');
    expect(() => assertAllowed({ allowed: true, reason: 'ok' }, () => new Error('never'))).not.toThrow();
  });
});
