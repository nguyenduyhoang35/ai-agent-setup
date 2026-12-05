# Clean Architecture

## Layers

| Layer | Holds | May import |
|---|---|---|
| domain | entities, value objects, domain services, domain errors | nothing outside the domain |
| application | use cases, input/output models, ports (interfaces) the use cases need | domain |
| infrastructure | repositories, ORM mappings, HTTP clients, message brokers, implementations of ports | application, domain |
| interface | controllers, CLI, GraphQL resolvers, presenters | application, domain |

Folder names used by the machine check:
- `domain/`;
- `application/` or `usecases/`;
- `infrastructure/` or `persistence/`;
- `controllers/`, `presentation/` or `web/`.

Projects with other names can adopt the standard by copying the check with their globs into a
project standard.

## Requirements

- **CLEAN-1 (MUST)** Source dependencies point inward (machine check `inward-dependencies`).
- **CLEAN-2 (MUST)** Use cases receive ports through their constructor or parameters. They never
  create a repository or client themselves.
- **CLEAN-3 (MUST)** Domain and application code are testable without a database, network or
  framework container.
- **CLEAN-4 (SHOULD)** One use case per user action, with explicit input and output models. Do not
  pass ORM entities or HTTP requests through a use case.
- **CLEAN-5 (SHOULD)** Map errors once, at the interface layer (see `std.error-handling`).

## Signs it is broken

- A domain file imports an ORM decorator or an HTTP type.
- A controller calls a repository directly.
- Tests of a use case need a running database.
