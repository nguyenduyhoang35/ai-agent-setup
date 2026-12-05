// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.ts.pagination 1.0.0 (https://github.com/nguyenduyhoang35/ai-agent-setup)
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface PageOptions {
  /** Page size when the client sends none. */
  defaultSize?: number;
  /** Hard ceiling: a client never gets more rows per page. */
  maxSize?: number;
}

export interface OffsetPage {
  /** 1-based page number. */
  page: number;
  size: number;
  offset: number;
}

export interface PageResult<T> {
  data: T[];
  pagination: { page: number; size: number; total: number; totalPages: number };
}

export class PaginationError extends Error {
  constructor(readonly field: string, message: string) {
    super(message);
    this.name = 'PaginationError';
  }
}

function integer(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'number' && typeof value !== 'string') throw new PaginationError(field, `${field} must be a whole number`);
  const number = typeof value === 'number' ? value : Number(value.trim());
  if (!Number.isInteger(number)) throw new PaginationError(field, `${field} must be a whole number`);
  return number;
}

/**
 * Reads `page`/`size` (or `current`/`pageSize`) from query parameters. Out-of-range values are
 * errors, except a size above the ceiling, which is clamped: clients may ask, the server decides.
 */
export function parsePage(query: Record<string, unknown>, options: PageOptions = {}): OffsetPage {
  const maxSize = options.maxSize ?? 100;
  const defaultSize = Math.min(options.defaultSize ?? 20, maxSize);
  const page = integer(query.page ?? query.current, 'page') ?? 1;
  const requested = integer(query.size ?? query.pageSize ?? query.limit, 'size') ?? defaultSize;
  if (page < 1) throw new PaginationError('page', 'page starts at 1');
  if (requested < 1) throw new PaginationError('size', 'size must be at least 1');
  const size = Math.min(requested, maxSize);
  return { page, size, offset: (page - 1) * size };
}

/** Wraps one page of rows with the total the server counted (never the number of rows sent). */
export function pageResult<T>(data: T[], page: OffsetPage, total: number): PageResult<T> {
  return { data, pagination: { page: page.page, size: page.size, total, totalPages: total === 0 ? 0 : Math.ceil(total / page.size) } };
}

/** Opaque, tamper-evident cursor for keyset pagination (`WHERE (created_at, id) < (:createdAt, :id)`). */
export interface CursorCodec<K> {
  encode(key: K): string;
  /** Null for a cursor that was altered, signed with another secret, or is not a cursor. */
  decode(cursor: string): K | null;
}

export function cursorCodec<K>(secret: string): CursorCodec<K> {
  if (secret.length < 16) throw new Error('the cursor secret must be at least 16 characters');
  const sign = (payload: string) => createHmac('sha256', secret).update(payload).digest('base64url');
  return {
    encode: (key) => {
      const payload = Buffer.from(JSON.stringify(key)).toString('base64url');
      return `${payload}.${sign(payload)}`;
    },
    decode: (cursor) => {
      const [payload, signature, extra] = cursor.split('.');
      if (!payload || !signature || extra !== undefined) return null;
      const expected = Buffer.from(sign(payload));
      const given = Buffer.from(signature);
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
      try {
        return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as K;
      } catch {
        return null;
      }
    },
  };
}
