# Request control for UIs (TypeScript)

Two small helpers that stop common front-end request bugs. Both are framework-free, so they work
with React, Vue or plain TypeScript. They implement `std.performance` PERF-5.

| Helper | Problem it stops |
|---|---|
| `latestOnly(run)` | A slow, older response overwrites a newer one: search boxes, fast tab or filter switching. Each call aborts the previous request's `AbortSignal`. A previous call that still resolves rejects with an `AbortError`. |
| `dedupe(run, keyOf?)` | Several components ask for the same data at once and send the same request several times. Callers with the same key share one in-flight promise. The entry is dropped when the promise settles, so this is not a cache. |

## Use

```ts
const search = latestOnly((signal, term: string) => fetch(`/api/items?q=${encodeURIComponent(term)}`, { signal }).then((r) => r.json()));
try { setRows(await search(term)); } catch (e) { if (!isSuperseded(e)) throw e; }

const getCase = dedupe((id: number) => api.get(`/cases/${id}`));
```

In React, create the helper once per component instance with `useMemo` or `useRef`, not on every
render.

## Files

`request-control.ts`, `request-control.test.ts`, `example.ts`. Uses only `AbortController`
(browsers, and Node 16 and later).
