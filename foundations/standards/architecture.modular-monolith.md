# Modular monolith

One deployable, several modules under `modules/<name>/`, each with a public interface in
`modules/<name>/index.*`.

## Requirements

- **MOD-1 (MUST)** A module imports another module only through that module's `index` (machine
  check `public-module-api`, on relative imports that climb out of the module).
- **MOD-2 (MUST)** A module owns its data. Another module asks through the public interface or an
  event. It never queries the owner's tables.
- **MOD-3 (SHOULD)** Modules communicate synchronously through the public interface, or
  asynchronously through in-process events with the same contract a queue would carry.
- **MOD-4 (SHOULD)** No cyclic dependency between modules. Extract the shared concept into its own
  module or into a shared kernel with a named owner.

## Exit to services

A module becomes a service when its scaling, release cadence or team ownership differs, and a
number shows it. MOD-1 and MOD-2 make that move mechanical.
