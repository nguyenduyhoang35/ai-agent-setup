// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.frontend.ts.request-control 1.0.0 (https://github.com/nguyenduyhoang35/ai-agent-setup)

/** Thrown (as an AbortError) to a caller whose request a newer one replaced. */
export class SupersededError extends Error {
  constructor() {
    super('A newer request replaced this one');
    this.name = 'AbortError';
  }
}

export const isSuperseded = (error: unknown): boolean => error instanceof SupersededError || (error instanceof Error && error.name === 'AbortError');

/**
 * Keeps only the latest call's result (search box, fast tab switching). Each call aborts the previous
 * one's signal; a previous call that still resolves is rejected with SupersededError, so a slow old
 * response never overwrites a newer one.
 */
export function latestOnly<A extends unknown[], R>(run: (signal: AbortSignal, ...args: A) => Promise<R>) {
  let current: AbortController | null = null;
  const call = async (...args: A): Promise<R> => {
    current?.abort();
    const controller = new AbortController();
    current = controller;
    try {
      const result = await run(controller.signal, ...args);
      if (controller !== current) throw new SupersededError();
      return result;
    } catch (error) {
      if (controller !== current) throw new SupersededError();
      throw error;
    } finally {
      if (controller === current) current = null;
    }
  };
  return Object.assign(call, { cancel: () => { current?.abort(); current = null; } });
}

/**
 * Shares one in-flight promise among callers with the same key, so a screen that asks for the same
 * data from three components sends one request. The entry is dropped when the promise settles.
 */
export function dedupe<K, R>(run: (key: K) => Promise<R>, keyOf: (key: K) => string = (key) => JSON.stringify(key)) {
  const inFlight = new Map<string, Promise<R>>();
  const call = (key: K): Promise<R> => {
    const id = keyOf(key);
    const existing = inFlight.get(id);
    if (existing) return existing;
    const promise = run(key).finally(() => inFlight.delete(id));
    inFlight.set(id, promise);
    return promise;
  };
  return Object.assign(call, { pending: () => inFlight.size });
}
