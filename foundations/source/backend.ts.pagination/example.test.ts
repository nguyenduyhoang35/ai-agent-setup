import { describe, expect, it } from 'vitest';
import { listOrders } from './example';

describe('example', () => {
  it('should page in the store and clamp the size', () => {
    const second = listOrders({ page: '2', size: '20' });
    expect(second.data.map((order) => order.id)).toEqual(Array.from({ length: 20 }, (_, index) => index + 21));
    expect(second.pagination).toEqual({ page: 2, size: 20, total: 45, totalPages: 3 });
    expect(listOrders({ size: 1000 }).pagination.size).toBe(50);
    expect(listOrders({ page: 1 }).data[0]).toEqual({ id: 1 });
    expect(listOrders({ page: 2 }).data[0]).toEqual({ id: 21 });
  });
});
