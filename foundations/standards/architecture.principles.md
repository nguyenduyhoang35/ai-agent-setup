# Architecture principles

Baseline for every project. Stack-specific standards (Clean, Hexagonal, DDD, modular monolith,
microservices) extend it.

## Requirements

- **ARCH-1 (MUST)** Name the boundaries: every top-level module has one responsibility and one owner.
  If its purpose needs "and", split it.
- **ARCH-2 (MUST)** Dependencies point toward policy. Business rules do not import frameworks,
  drivers or delivery code. Infrastructure depends on the core, never the reverse.
- **ARCH-3 (MUST)** Record each decision that is costly to reverse as an ADR. An ADR names the
  context, the decision, the alternative rejected and the consequences.
- **ARCH-4 (MUST)** Choose the simplest structure that meets the measured need. A layer, service or
  queue is added for a named requirement, not for "later".
- **ARCH-5 (SHOULD)** State non-functional targets as numbers (latency, throughput, availability,
  data volume) before choosing an architecture.
- **ARCH-6 (SHOULD)** Keep cross-module communication explicit: function calls through a public
  interface inside a process, versioned contracts across processes.
- **ARCH-7 (SHOULD)** Design for failure at every remote boundary: timeouts, bounded retries,
  idempotency, and what the user sees when the dependency is down.

## Choosing a style

| Situation | Start with |
|---|---|
| One team, one deployable, domain still moving | Layered or modular monolith |
| Rich domain rules that must outlive frameworks | Clean or Hexagonal, with DDD tactics |
| Independent teams, different scaling or release cadence per capability | Microservices (each one still clean inside) |

Moving right in this table costs operations, testing and consistency. Do it when a number says so.

## Checks

- `decisions-recorded`, `one-owner-per-module`: reviewer.
- Boundary rules are machine-checked by the standard that defines the layers
  (`std.architecture.clean`, `std.architecture.hexagonal`, `std.frontend.components`).

## Precedence

`project-first`: a project's recorded ADRs win over this standard where they differ. A deviation is
recorded as an ADR, not silently applied.
