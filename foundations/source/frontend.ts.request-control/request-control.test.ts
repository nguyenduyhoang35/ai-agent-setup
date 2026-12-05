import { describe, expect, it, vi } from 'vitest';
import { dedupe, isSuperseded, latestOnly, SupersededError } from './request-control';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => ((resolve = ok), (reject = fail)));
  return { promise, resolve, reject };
}

describe('latestOnly', () => {
  it('should reject a slow older call that resolves after a newer one', async () => {
    const slow = deferred<string>();
    const signals: AbortSignal[] = [];
    const run = latestOnly((signal, value: string) => {
      signals.push(signal);
      return value === 'old' ? slow.promise : Promise.resolve(value);
    });
    const old = run('old');
    await expect(run('new')).resolves.toBe('new');
    expect(signals[0]?.aborted).toBe(true);
    slow.resolve('old');
    await expect(old).rejects.toBeInstanceOf(SupersededError);
  });

  it('should pass through the latest call’s own error', async () => {
    const run = latestOnly(() => Promise.reject(new Error('500')));
    await expect(run()).rejects.toThrow('500');
  });

  it('should abort on cancel', async () => {
    const pending = deferred<number>();
    let seen: AbortSignal | undefined;
    const run = latestOnly((signal) => ((seen = signal), pending.promise));
    const call = run();
    run.cancel();
    expect(seen?.aborted).toBe(true);
    pending.resolve(1);
    await expect(call).rejects.toSatisfy(isSuperseded);
  });
});

describe('dedupe', () => {
  it('should share one in-flight request per key and forget it once settled', async () => {
    const fetcher = vi.fn((id: number) => Promise.resolve(`row ${id}`));
    const get = dedupe(fetcher);
    const [a, b, c] = await Promise.all([get(1), get(1), get(2)]);
    expect([a, b, c]).toEqual(['row 1', 'row 1', 'row 2']);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(get.pending()).toBe(0);
    await get(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('should forget a failed request so it can be retried', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue('ok');
    const get = dedupe(fetcher as (key: string) => Promise<string>);
    await expect(get('k')).rejects.toThrow('down');
    await expect(get('k')).resolves.toBe('ok');
  });
});
