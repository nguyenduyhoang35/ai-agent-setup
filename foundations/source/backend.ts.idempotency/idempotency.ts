// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.ts.idempotency 1.0.0 (https://github.com/nguyenduyhoang35/ai-agent-setup)
import { createHash } from 'node:crypto';

export type StoredState<R> = { state: 'in-progress'; fingerprint: string; expiresAt: number } | { state: 'done'; fingerprint: string; expiresAt: number; result: R };

/** Persistence port: an atomic "insert if absent" is required (SQL unique key, Redis SET NX). */
export interface IdempotencyStore<R> {
  /** Stores `value` only if no live record exists for the key; returns the record that is there. */
  putIfAbsent(key: string, value: StoredState<R>, now: number): Promise<{ created: boolean; current: StoredState<R> }>;
  set(key: string, value: StoredState<R>): Promise<void>;
  delete(key: string): Promise<void>;
}

export class IdempotencyError extends Error {
  constructor(readonly code: 'KEY_REUSED' | 'IN_PROGRESS' | 'INVALID_KEY', message: string) {
    super(message);
    this.name = 'IdempotencyError';
  }
}

const KEY = /^[A-Za-z0-9_-]{8,128}$/;

/** Fingerprint of the request a key was first used with: method, path and canonical JSON body. */
export function fingerprint(parts: { method: string; path: string; body?: unknown }): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])])) : value;
  return createHash('sha256').update(`${parts.method.toUpperCase()} ${parts.path}\n${JSON.stringify(canonical(parts.body ?? null))}`).digest('hex');
}

/**
 * Runs `operation` at most once per idempotency key. A retry with the same key and request gets the
 * stored result; the same key with another request is refused; a retry while the first is running is
 * refused (the client waits and retries). A failed operation releases the key so the client may retry.
 */
export async function runIdempotent<R>(store: IdempotencyStore<R>, key: string, requestFingerprint: string, operation: () => Promise<R>, options: { ttlMs?: number; now?: () => number } = {}): Promise<{ result: R; replayed: boolean }> {
  if (!KEY.test(key)) throw new IdempotencyError('INVALID_KEY', 'Idempotency-Key must be 8–128 letters, digits, "-" or "_"');
  const now = options.now ?? Date.now;
  const ttl = options.ttlMs ?? 24 * 60 * 60 * 1000;
  const { created, current } = await store.putIfAbsent(key, { state: 'in-progress', fingerprint: requestFingerprint, expiresAt: now() + ttl }, now());
  if (!created) {
    if (current.fingerprint !== requestFingerprint) throw new IdempotencyError('KEY_REUSED', 'This Idempotency-Key was used with a different request');
    if (current.state === 'in-progress') throw new IdempotencyError('IN_PROGRESS', 'A request with this Idempotency-Key is still running');
    return { result: current.result, replayed: true };
  }
  try {
    const result = await operation();
    await store.set(key, { state: 'done', fingerprint: requestFingerprint, expiresAt: now() + ttl, result });
    return { result, replayed: false };
  } catch (error) {
    await store.delete(key);
    throw error;
  }
}

/** In-memory store for tests and single-process tools. Production needs a shared store. */
export function memoryStore<R>(): IdempotencyStore<R> {
  const records = new Map<string, StoredState<R>>();
  return {
    putIfAbsent(key, value, now) {
      const existing = records.get(key);
      if (existing && existing.expiresAt > now) return Promise.resolve({ created: false, current: existing });
      records.set(key, value);
      return Promise.resolve({ created: true, current: value });
    },
    set(key, value) {
      records.set(key, value);
      return Promise.resolve();
    },
    delete(key) {
      records.delete(key);
      return Promise.resolve();
    },
  };
}
