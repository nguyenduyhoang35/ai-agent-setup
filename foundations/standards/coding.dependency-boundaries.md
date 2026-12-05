# Dependency boundaries

A boundary written only in a document is not a boundary. This standard holds the rules that apply
to every project. The architecture standards add their own layer rules. All of them are checked on
the project's import graph (`repo index`).

## Requirements

- **DEP-1 (MUST)** Production code never imports test code: tests, fixtures, mocks (machine check
  `no-test-imports`).
- **DEP-2 (MUST)** Each new dependency (package, module edge) has a reason in the change.
  - Before adding a package, check its license against the project policy (`gate.license-compliance`).
  - Also check its maintenance and its size.
- **DEP-3 (SHOULD)** No cycles between top-level modules. Break a cycle by extracting the shared
  concept, not by a late `require`.
- **DEP-4 (SHOULD)** Shared code has an owner and a public interface. A `utils` folder that every
  module imports is a design smell.

## How layers are matched

A file belongs to the first layer whose globs match it. Imports inside one layer are always
allowed. An import from layer A to layer B is allowed only if `allow.A` lists B.
