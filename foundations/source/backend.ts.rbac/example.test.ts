import { describe, expect, it } from 'vitest';
import { approveInvoice } from './example';

describe('example', () => {
  it('should let an accountant approve in their tenant and stop a member', () => {
    const record = { id: 'i1', ownerId: 'u1', tenantId: 't1', status: 'pending' };
    expect(approveInvoice({ id: 'a1', roles: ['accountant'], tenantId: 't1' }, record)).toMatchObject({ status: 'approved', approvedBy: 'a1' });
    expect(() => approveInvoice({ id: 'u1', roles: ['member'], tenantId: 't1' }, record)).toThrow('Forbidden');
  });
});
