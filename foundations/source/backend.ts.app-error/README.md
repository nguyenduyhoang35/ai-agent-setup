# AppError and the error boundary (TypeScript)

Typed, expected failures with a stable code. One mapping to an HTTP error envelope at the boundary.
Unexpected errors become a generic 500 that never leaks a message, stack or SQL. Implements
`std.error-handling` (ERR-2, ERR-3, ERR-4) and the envelope of `std.api.rest` (API-3).

## Use

```ts
import { AppError, toHttpError } from './app-error';

// In a use case
if (!order) throw AppError.notFound('Order');

// Express
app.use((err, req, res, _next) => {
  const mapped = toHttpError(err, req.id);
  if (mapped.unexpected) logger.error({ err, requestId: req.id }, 'unexpected error');
  res.status(mapped.status).json(mapped.body);
});

// NestJS: call toHttpError inside an ExceptionFilter's catch(); Fastify: setErrorHandler.
```

## Files

| File | Purpose |
|---|---|
| `app-error.ts` | `AppError`, `ERROR_STATUS`, `toHttpError`, `withErrorBoundary` |
| `app-error.test.ts` | Tests (vitest; the API also matches jest) |
| `example.ts` | A handler behind the boundary |

## Compatibility

- TypeScript 5+, Node 18+ (uses `Error` `cause`).
- No runtime dependency.
- Imports are written without extensions. Under native Node ESM, add `.js` or use a bundler.

## Limits

- The code list is a starting set. Add codes for your domain and never reuse one.
- Logging is left to your logger: see `impl.backend.ts.structured-logger`.
