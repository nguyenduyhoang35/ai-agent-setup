// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.ts.idempotency 1.0.0
import { fingerprint, memoryStore, runIdempotent } from './idempotency';

const store = memoryStore<{ paymentId: string }>();
export const charges: Array<{ amount: number }> = [];

/** POST /payments with an Idempotency-Key: a network retry must not charge twice. */
export function createPayment(key: string, body: { amount: number }) {
  return runIdempotent(store, key, fingerprint({ method: 'POST', path: '/payments', body }), () => {
    charges.push(body);
    return Promise.resolve({ paymentId: `p${charges.length}` });
  });
}
