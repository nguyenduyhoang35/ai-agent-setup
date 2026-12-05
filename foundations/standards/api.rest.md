# REST API standard

Builds on `rule.api-conventions`.

## Requirements

- **API-1 (MUST)** The API has an OpenAPI contract file in the repository (machine check
  `contract-file`). The contract is the source for clients and docs.
  - Breaking changes are caught by `gate.contract-compat`.
- **API-2 (MUST)** Resources are plural nouns. Methods keep HTTP meaning: GET safe, PUT and DELETE
  idempotent, POST creates or runs an action.
- **API-3 (MUST)** One error envelope for every endpoint: a stable machine `code`, a human `message`,
  and optional `details`.
  - No stack traces.
  - No SQL.
  - No internal ids that the caller cannot use.
- **API-4 (MUST)** Lists are paginated on the server with a maximum page size. The response carries
  the total or a cursor.
- **API-5 (MUST)** Every endpoint authorizes the caller for the specific resource (see
  `std.security`).
- **API-6 (SHOULD)** Version breaking changes (`/v2`, or a media type). Deprecate with a date.
- **API-7 (SHOULD)** POST endpoints that charge, send or create external side effects accept an
  `Idempotency-Key`.

## Status codes

200/201/204 for success. 400 malformed, 401 unauthenticated, 403 forbidden, 404 not found (also for
resources the caller may not see), 409 conflict, 422 validation, 429 rate limit, 500 unexpected.
