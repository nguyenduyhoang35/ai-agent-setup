# Error handling

Builds on `rule.error-handling`.

## Requirements

- **ERR-1 (MUST)** Errors are never swallowed: no empty `catch`, no bare `except: pass` (machine
  checks `no-empty-catch`, `no-bare-except-pass`). Catch only what you can handle. Rethrow or log
  the rest.
- **ERR-2 (MUST)** Known failures are typed errors with a stable code (`NOT_FOUND`,
  `VALIDATION_FAILED`, `FORBIDDEN`) and an HTTP status, if any.
- **ERR-3 (MUST)** Errors are mapped once, at the boundary (HTTP filter, CLI main, message handler).
  - Clients see the code and a safe message.
  - Logs keep the cause.
- **ERR-4 (MUST)** Unexpected errors become a generic 500 to the client, logged with the stack and
  request id.
- **ERR-5 (SHOULD)** Async code awaits or returns every promise. Unhandled rejections fail tests.
