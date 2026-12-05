# Idempotency keys (TypeScript)

Runs a side-effecting request (payment, email, external order) at most once per `Idempotency-Key`:
- A retry gets the stored result.
- The same key with another body is refused.
- A concurrent retry is refused while the first request runs.
- A failure releases the key.

Implements `std.api.rest` API-7.

## Use

```ts
const key = req.header('Idempotency-Key');
const { result, replayed } = await runIdempotent(store, key, fingerprint({ method: req.method, path: req.path, body: req.body }), () => payments.charge(req.body));
res.status(replayed ? 200 : 201).json(result);
```

Map `IdempotencyError`:
- `KEY_REUSED` → 422;
- `IN_PROGRESS` → 409;
- `INVALID_KEY` → 400.

## Store

`memoryStore` is for tests and single-process tools. In production, implement `IdempotencyStore`
on a shared store with an atomic insert-if-absent:
- SQL: `INSERT … ON CONFLICT DO NOTHING` on a unique key;
- Redis: `SET key value NX PX ttl`.

Keep the TTL longer than the client's retry window.

## Files

`idempotency.ts`, `idempotency.test.ts`, `example.ts`. Uses `node:crypto` only.
