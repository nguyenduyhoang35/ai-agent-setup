# Database standard

Builds on `rule.database` and `rule.sql-patterns`.

## Requirements

- **DB-1 (MUST)** Schema changes are versioned migration files under version control (machine
  check `versioned-migrations`).
  - Never edit an applied migration.
  - Never change a shared database by hand.
- **DB-2 (MUST)** Values reach SQL as bind parameters. No SQL is built by concatenating or
  interpolating variables (machine check `no-string-built-sql`).
  - Table or column names chosen at run time come from a fixed allow-list.
- **DB-3 (MUST)** Multi-step writes that must succeed together run in one transaction. The
  transaction is opened by the use case, not inside a repository loop.
- **DB-4 (MUST)** Every list query is bounded (limit, pagination).
  - Large `IN` lists are split into chunks the database accepts (Oracle: 1,000).
- **DB-5 (SHOULD)** The number of queries per request does not grow with rows (no N+1).
  Batch-load by ids into a map.
- **DB-6 (SHOULD)** Index the columns used in joins and filters of hot queries, measured with the
  plan. Indexes are created through migrations.
- **DB-7 (SHOULD)** Each migration states how it is rolled back, or why it cannot be.

## Signs it is broken

- A query inside a `for` loop over rows.
- `SELECT *` in a hot path.
- A migration that deletes data without a backup step.
