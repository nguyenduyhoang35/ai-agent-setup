# Performance standard

## Requirements

- **PERF-1 (MUST)** Measure before and after, on data the size of production, at least three runs.
  The first run (cold cache, hard parse) is recorded separately.
- **PERF-2 (MUST)** The number of database queries per request is constant. It must not grow with
  the number of rows.
- **PERF-3 (MUST)** Lists are paginated on the server. The client never downloads a large set to
  filter or count it.
- **PERF-4 (SHOULD)** Queries name their columns (machine check `no-select-star`). Count queries
  drop joins that only serve display.
- **PERF-5 (SHOULD)** Independent requests run in parallel. Responses that arrive late are
  discarded (abort or a request sequence number).
- **PERF-6 (SHOULD)** Frontend bundles load heavy screens, tabs, modals and viewers lazily. Compare
  the chunk size before and after.
- **PERF-7 (SHOULD)** Caches have an owner, a key that includes everything the value depends on,
  and an invalidation rule.

## Checks

- `no-select-star`: machine.
- `constant-queries`, `measured`: reviewer, with the numbers in the change description.
