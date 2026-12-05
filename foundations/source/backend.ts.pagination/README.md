# Server-side pagination (TypeScript)

Parses page parameters with a hard ceiling and wraps a page with the server's total. It also
provides an HMAC-signed cursor for keyset pagination. Implements `std.api.rest` API-4 and
`std.performance` PERF-3.

## Use

```ts
const page = parsePage(req.query, { defaultSize: 20, maxSize: 100 }); // throws PaginationError → 400/422
const [rows, total] = await Promise.all([repo.findPage(page.offset, page.size), repo.count(filter)]);
res.json(pageResult(rows, page, total));
```

- Accepts `page`/`size` and Ant Design's `current`/`pageSize`. Pages are 1-based.
- A size above `maxSize` is clamped rather than rejected.

For large tables, prefer keyset pagination:

```ts
const cursors = cursorCodec<{ createdAt: string; id: number }>(process.env.CURSOR_SECRET!);
const after = req.query.after ? cursors.decode(String(req.query.after)) : null; // null → 400 if a cursor was sent
// WHERE (created_at, id) < (:createdAt, :id) ORDER BY created_at DESC, id DESC LIMIT :size
```

## Files

| File | Purpose |
|---|---|
| `pagination.ts` | Implementation |
| `pagination.test.ts` | Tests |
| `example.ts` | Example |

Uses `node:crypto` only (Node 16+).
