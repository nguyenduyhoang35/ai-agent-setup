# Hexagonal Architecture (ports and adapters)

## Structure

- **domain**: the model and its rules.
- **ports**: interfaces the domain or application needs (driven ports: repository, payment, clock)
  and the ones it offers (driving ports: use-case interfaces).
- **adapters**: implementations of ports for a technology.
  - Driving adapters: REST controller, CLI, message consumer.
  - Driven adapters: SQL repository, HTTP client.

## Requirements

- **HEX-1 (MUST)** Domain imports nothing outside itself. Ports import only the domain. Adapters
  import ports and domain (machine check `ports-and-adapters`).
- **HEX-2 (MUST)** Every external system is reached through a port. Swapping the adapter (in-memory
  for SQL) needs no change in domain or ports.
- **HEX-3 (SHOULD)** Each driven port has an in-memory adapter used by the application tests.
- **HEX-4 (SHOULD)** Adapters translate errors and data at the edge. The domain never sees a driver
  exception or a transport DTO.

## Relation to Clean Architecture

Same dependency rule, different vocabulary. Pick one per project and use its folder names
consistently. Do not mix `application/` and `ports/` for the same role.
