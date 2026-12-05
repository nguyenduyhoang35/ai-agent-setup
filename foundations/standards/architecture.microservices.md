# Microservices

## Requirements

- **MS-1 (MUST)** Split by business capability, not by technical layer.
- **MS-2 (MUST)** Each service owns its data. No two services share a schema.
- **MS-3 (MUST)** Contracts are files under version control (OpenAPI, AsyncAPI, protobuf,
  GraphQL; machine check `contract-file`).
  - A breaking change gets a new version.
  - `gate.contract-compat` checks the difference against the base commit.
- **MS-4 (MUST)** Every remote call has a timeout, bounded retries with backoff and jitter, and a
  stated idempotency rule.
- **MS-5 (MUST)** Each service is deployed on its own, with health and readiness endpoints, logs
  with a correlation id, and RED metrics (rate, errors, duration).
- **MS-6 (SHOULD)** Cross-service consistency uses sagas or the outbox pattern, not distributed
  transactions.

## Signs it is a distributed monolith

- Services must be deployed together.
- A request crosses more than three services in a chain.
- Services read each other's database.
