// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.ts.rbac 1.0.0
import { assertAllowed, createPolicy, type Principal } from './rbac';

export const policy = createPolicy({
  member: { grants: [{ permission: 'invoice:read', scope: 'own' }, { permission: 'invoice:create', scope: 'tenant' }] },
  accountant: { inherits: ['member'], grants: [{ permission: 'invoice:read', scope: 'tenant' }, { permission: 'invoice:approve', scope: 'tenant' }] },
  admin: { grants: [{ permission: 'invoice:*', scope: 'any' }] },
});

/** A use case that loads the invoice first, then asks the policy, then acts. */
export function approveInvoice(user: Principal, invoice: { id: string; ownerId: string; tenantId: string; status: string }) {
  const decision = policy.decide(user, 'approve', { type: 'invoice', ...invoice });
  assertAllowed(decision, (denied) => Object.assign(new Error('Forbidden'), { status: 403, reason: denied.reason }));
  return { ...invoice, status: 'approved', approvedBy: user.id };
}
