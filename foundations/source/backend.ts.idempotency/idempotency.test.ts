import { describe, expect, it } from 'vitest';
import { fingerprint, IdempotencyError, memoryStore, runIdempotent } from './idempotency';

const print = fingerprint({ method: 'post', path: '/x', body: { b: 1, a: [2, { d: 1, c: 2 }] } });

describe('fingerprint', () => {
  it('should ignore key order and method case', () => {
    expect(fingerprint({ method: 'POST', path: '/x', body: { a: [2, { c: 2, d: 1 }], b: 1 } })).toBe(print);
    expect(fingerprint({ method: 'POST', path: '/x', body: { a: [2, { c: 2, d: 1 }], b: 2 } })).not.toBe(print);
  });
});

describe('runIdempotent', () => {
  it('should run once and replay the stored result for the same request', async () => {
    const store = memoryStore<number>();
    let calls = 0;
    const operation = () => Promise.resolve((calls += 1));
    await expect(runIdempotent(store, 'key-00001', print, operation)).resolves.toEqual({ result: 1, replayed: false });
    await expect(runIdempotent(store, 'key-00001', print, operation)).resolves.toEqual({ result: 1, replayed: true });
    expect(calls).toBe(1);
  });

  it('should refuse the same key with another request', async () => {
    const store = memoryStore<number>();
    await runIdempotent(store, 'key-00002', print, () => Promise.resolve(1));
    await expect(runIdempotent(store, 'key-00002', 'other', () => Promise.resolve(2))).rejects.toMatchObject({ code: 'KEY_REUSED' });
  });

  it('should refuse a concurrent retry while the first is running', async () => {
    const store = memoryStore<number>();
    let release: (value: number) => void = () => undefined;
    const first = runIdempotent(store, 'key-00003', print, () => new Promise<number>((resolve) => (release = resolve)));
    await expect(runIdempotent(store, 'key-00003', print, () => Promise.resolve(9))).rejects.toMatchObject({ code: 'IN_PROGRESS' });
    release(7);
    await expect(first).resolves.toEqual({ result: 7, replayed: false });
  });

  it('should release the key when the operation fails', async () => {
    const store = memoryStore<number>();
    await expect(runIdempotent(store, 'key-00004', print, () => Promise.reject(new Error('card declined')))).rejects.toThrow('card declined');
    await expect(runIdempotent(store, 'key-00004', print, () => Promise.resolve(5))).resolves.toEqual({ result: 5, replayed: false });
  });

  it('should treat an expired record as absent', async () => {
    const store = memoryStore<number>();
    let clock = 0;
    await runIdempotent(store, 'key-00005', print, () => Promise.resolve(1), { ttlMs: 10, now: () => clock });
    clock = 11;
    await expect(runIdempotent(store, 'key-00005', print, () => Promise.resolve(2), { ttlMs: 10, now: () => clock })).resolves.toEqual({ result: 2, replayed: false });
  });

  it('should reject malformed keys', async () => {
    await expect(runIdempotent(memoryStore<number>(), 'short', print, () => Promise.resolve(1))).rejects.toBeInstanceOf(IdempotencyError);
    await expect(runIdempotent(memoryStore<number>(), 'has spaces in it', print, () => Promise.resolve(1))).rejects.toMatchObject({ code: 'INVALID_KEY' });
  });
});
