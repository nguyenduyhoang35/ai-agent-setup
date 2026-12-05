import { describe, expect, it } from 'vitest';
import { createLogger, redact } from './logger';

const capture = (options: Parameters<typeof createLogger>[0] = {}) => {
  const out: Record<string, unknown>[] = [];
  const logger = createLogger({ now: () => new Date('2026-12-05T00:00:00Z'), write: (line) => out.push(JSON.parse(line) as Record<string, unknown>), ...options });
  return { logger, out };
};

describe('createLogger', () => {
  it('should write one JSON object with level, time, event, base and fields', () => {
    const { logger, out } = capture({ base: { service: 's' } });
    logger.info('order.placed', { orderId: 7 });
    expect(out).toEqual([{ level: 'info', time: '2026-12-05T00:00:00.000Z', event: 'order.placed', service: 's', orderId: 7 }]);
  });

  it('should drop lines below the level', () => {
    const { logger, out } = capture({ level: 'warn' });
    logger.debug('a');
    logger.info('b');
    logger.warn('c');
    logger.error('d');
    expect(out.map((line) => line.event)).toEqual(['c', 'd']);
  });

  it('should bind child fields without changing the parent', () => {
    const { logger, out } = capture();
    logger.child({ requestId: 'r1' }).child({ userId: 'u1' }).info('x');
    logger.info('y');
    expect(out[0]).toMatchObject({ requestId: 'r1', userId: 'u1' });
    expect(out[1]).not.toHaveProperty('requestId');
  });

  it('should redact sensitive keys at any depth and in bound fields', () => {
    const { logger, out } = capture();
    logger.child({ authorization: 'Bearer abc' }).info('x', { user: { name: 'a', Password: 'p', apiKey: 'k' }, list: [{ accessToken: 't' }] });
    expect(JSON.stringify(out[0])).not.toMatch(/Bearer abc|"p"|"k"|"t"/);
    expect(out[0]).toMatchObject({ authorization: '[REDACTED]', user: { name: 'a', Password: '[REDACTED]', apiKey: '[REDACTED]' }, list: [{ accessToken: '[REDACTED]' }] });
  });
});

describe('redact', () => {
  it('should expand errors, dates and bigints and cut cycles and depth', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(redact(cyclic)).toEqual({ a: 1, self: '[Circular]' });
    expect(redact(new Date('2026-01-01T00:00:00Z'))).toBe('2026-01-01T00:00:00.000Z');
    expect(redact(10n)).toBe('10');
    expect(redact(new TypeError('bad'))).toMatchObject({ name: 'TypeError', message: 'bad' });
    expect(JSON.stringify(redact({ a: { b: { c: { d: { e: { f: { g: 1 } } } } } } }))).toContain('[Truncated]');
  });
});
