# SOLID principles

## Requirements

- **SOLID-S (MUST)** Single responsibility: a class or module has one reason to change.
  - Smell: the name holds "Manager", "Helper" or "And".
  - Smell: tests need unrelated fixtures.
- **SOLID-O (SHOULD)** Open/closed: add behaviour by adding a strategy or handler, not by growing
  a `switch` on a type in many places.
  - One `switch` in a factory is fine.
- **SOLID-L (MUST)** Liskov substitution: a subtype keeps the base contract (pre-conditions no
  stronger, post-conditions no weaker, no new exceptions).
  - If a subclass throws `NotSupported`, the hierarchy is wrong.
- **SOLID-I (SHOULD)** Interface segregation: clients depend on the narrow interface they use.
  Split a port with methods that only one caller needs.
- **SOLID-D (MUST)** Dependency inversion: policy code owns the interfaces it needs (repository,
  clock, mailer); infrastructure implements them and is injected.

## When not to apply

- A script, a one-off migration or a 50-line module does not need interfaces for testability.
- Plain functions with explicit parameters satisfy SOLID-D in functional code.

## Checks

- `single-responsibility`, `dependency-inversion`: reviewer.
- Inversion at module level is machine-checked by the boundary standards.
