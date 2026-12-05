import { describe, expect, it } from 'vitest';
import { AppError, toHttpError, withErrorBoundary } from './app-error';

describe('AppError', () => {
  it('should carry a stable code and its HTTP status', () => {
    const error = AppError.validation([{ field: 'email', message: 'must be an email' }]);
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.status).toBe(422);
    expect(error.details).toEqual([{ field: 'email', message: 'must be an email' }]);
  });

  it('should keep the cause for logs without exposing it', () => {
    const cause = new Error('ORA-00001 unique constraint');
    const mapped = toHttpError(new AppError('CONFLICT', 'Email already used', { cause }), 'r1');
    expect(mapped).toEqual({ status: 409, body: { success: false, error: { code: 'CONFLICT', message: 'Email already used', requestId: 'r1' } }, unexpected: false });
    expect(JSON.stringify(mapped)).not.toContain('ORA-00001');
  });
});

describe('toHttpError', () => {
  it('should turn an unexpected error into a generic 500 without its message', () => {
    const mapped = toHttpError(new TypeError('cannot read properties of undefined (reading "password")'));
    expect(mapped.status).toBe(500);
    expect(mapped.unexpected).toBe(true);
    expect(mapped.body.error).toEqual({ code: 'INTERNAL', message: 'An unexpected error occurred' });
  });

  it('should treat thrown non-errors as unexpected', () => {
    expect(toHttpError('boom').status).toBe(500);
    expect(toHttpError(undefined).body.error.code).toBe('INTERNAL');
  });

  it('should omit details when there are none', () => {
    expect(toHttpError(AppError.forbidden()).body.error).toEqual({ code: 'FORBIDDEN', message: 'You do not have permission to do this' });
  });
});

describe('withErrorBoundary', () => {
  it('should return the value on success', async () => {
    await expect(withErrorBoundary(() => Promise.resolve(42))).resolves.toEqual({ ok: true, value: 42 });
  });
});
