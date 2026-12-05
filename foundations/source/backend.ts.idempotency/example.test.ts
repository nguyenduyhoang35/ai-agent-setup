import { describe, expect, it } from 'vitest';
import { charges, createPayment } from './example';

describe('example', () => {
  it('should charge once for a retried payment', async () => {
    const first = await createPayment('pay-abc-123', { amount: 10 });
    const retry = await createPayment('pay-abc-123', { amount: 10 });
    expect(retry).toEqual({ result: first.result, replayed: true });
    expect(charges).toHaveLength(1);
  });
});
