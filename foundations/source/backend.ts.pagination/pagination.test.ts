import { describe, expect, it } from 'vitest';
import { cursorCodec, pageResult, PaginationError, parsePage } from './pagination';

describe('parsePage', () => {
  it('should use defaults when nothing is sent', () => {
    expect(parsePage({})).toEqual({ page: 1, size: 20, offset: 0 });
  });

  it('should read Ant Design style current/pageSize as well as page/size', () => {
    expect(parsePage({ current: '3', pageSize: '10' })).toEqual({ page: 3, size: 10, offset: 20 });
    expect(parsePage({ page: 2, size: 5 })).toEqual({ page: 2, size: 5, offset: 5 });
  });

  it('should clamp a size above the ceiling', () => {
    expect(parsePage({ size: 10_000 }, { maxSize: 100 }).size).toBe(100);
    expect(parsePage({}, { defaultSize: 500, maxSize: 50 }).size).toBe(50);
  });

  it('should reject a page below 1, a size below 1 and non-integers', () => {
    expect(() => parsePage({ page: 0 })).toThrow(PaginationError);
    expect(() => parsePage({ size: 0 })).toThrow(/at least 1/);
    expect(() => parsePage({ page: '1.5' })).toThrow(/whole number/);
    expect(() => parsePage({ size: 'ten' })).toThrow(/whole number/);
    expect(() => parsePage({ page: ['2'] })).toThrow(/whole number/);
  });
});

describe('pageResult', () => {
  it('should report the server total, not the rows sent', () => {
    expect(pageResult([1, 2], { page: 3, size: 2, offset: 4 }, 5).pagination).toEqual({ page: 3, size: 2, total: 5, totalPages: 3 });
    expect(pageResult([], { page: 1, size: 20, offset: 0 }, 0).pagination.totalPages).toBe(0);
  });
});

describe('cursorCodec', () => {
  const codec = cursorCodec<{ createdAt: string; id: number }>('a-secret-of-16+chars');

  it('should round-trip a key', () => {
    const key = { createdAt: '2026-12-05T10:00:00Z', id: 42 };
    expect(codec.decode(codec.encode(key))).toEqual(key);
  });

  it('should refuse a tampered, foreign or malformed cursor', () => {
    const cursor = codec.encode({ createdAt: 'x', id: 1 });
    const [payload] = cursor.split('.');
    const forged = `${Buffer.from(JSON.stringify({ createdAt: 'x', id: 999 })).toString('base64url')}.${cursor.split('.')[1]}`;
    expect(codec.decode(forged)).toBeNull();
    expect(cursorCodec('another-secret-16chars').decode(cursor)).toBeNull();
    expect(codec.decode(`${payload}`)).toBeNull();
    expect(codec.decode('a.b.c')).toBeNull();
  });

  it('should require a secret long enough to resist guessing', () => {
    expect(() => cursorCodec('short')).toThrow(/16 characters/);
  });
});
