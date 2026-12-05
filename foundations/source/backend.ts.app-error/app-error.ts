// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.ts.app-error 1.0.0 (https://github.com/nguyenduyhoang35/ai-agent-setup)

/** Stable error codes a client may branch on. Add codes; never change the meaning of one. */
export const ERROR_STATUS = {
  VALIDATION_FAILED: 422,
  BAD_REQUEST: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export interface ErrorDetail {
  field?: string;
  message: string;
}

/** A known, expected failure. Anything else that reaches the boundary is a bug and becomes INTERNAL. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: readonly ErrorDetail[];
  /** Safe to show the client. Internal context goes in `cause`, which is logged and never sent. */
  readonly expose = true;

  constructor(code: ErrorCode, message: string, options: { details?: ErrorDetail[]; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = options.details ?? [];
  }

  static notFound(resource: string): AppError {
    return new AppError('NOT_FOUND', `${resource} not found`);
  }

  static forbidden(): AppError {
    return new AppError('FORBIDDEN', 'You do not have permission to do this');
  }

  static validation(details: ErrorDetail[]): AppError {
    return new AppError('VALIDATION_FAILED', 'The request is not valid', { details });
  }
}

/** The one error envelope every endpoint returns. */
export interface ErrorBody {
  success: false;
  error: { code: ErrorCode; message: string; details?: ErrorDetail[]; requestId?: string };
}

export interface MappedError {
  status: number;
  body: ErrorBody;
  /** True for unexpected errors: log them with the stack and alert on their rate. */
  unexpected: boolean;
}

/**
 * Maps any thrown value to a response, once, at the boundary (HTTP filter, middleware, handler wrapper).
 * Unexpected errors never leak their message, stack or SQL to the client.
 */
export function toHttpError(error: unknown, requestId?: string): MappedError {
  const withId = (body: ErrorBody['error']): ErrorBody => ({ success: false, error: requestId ? { ...body, requestId } : body });
  if (error instanceof AppError) {
    const body: ErrorBody['error'] = { code: error.code, message: error.message };
    if (error.details.length) body.details = [...error.details];
    return { status: error.status, body: withId(body), unexpected: false };
  }
  return { status: 500, body: withId({ code: 'INTERNAL', message: 'An unexpected error occurred' }), unexpected: true };
}

/** Runs a handler and maps its failure; for frameworks without an error filter. */
export async function withErrorBoundary<T>(handler: () => Promise<T>, requestId?: string): Promise<{ ok: true; value: T } | ({ ok: false } & MappedError)> {
  try {
    return { ok: true, value: await handler() };
  } catch (error) {
    return { ok: false, ...toHttpError(error, requestId) };
  }
}
