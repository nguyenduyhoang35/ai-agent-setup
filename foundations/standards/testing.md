# Testing standard

Builds on `rule.testing`.

## Requirements

- **TEST-1 (MUST)** The project has automated tests that CI runs (machine check `tests-exist`).
- **TEST-2 (MUST)** Every bug fix comes with a test that fails without the fix.
  `gate.no-regression` and `gate.fix-proves` check this.
- **TEST-3 (MUST)** No focused tests are committed (`.only`, `fit`, `fdescribe`; machine check
  `no-focused-tests`). A skipped test says why and when it returns, in a comment on the same line (machine check `no-silent-skips`).
- **TEST-4 (MUST)** Tests cover failure paths: invalid input, denied permission, missing resource,
  timeout.
- **TEST-5 (SHOULD)** Pick the cheapest level that proves the behaviour:
  - unit for rules;
  - integration for queries and adapters;
  - end-to-end for the few journeys that must never break.
- **TEST-6 (SHOULD)** Unit tests do not touch real networks or shared databases. Use in-memory
  adapters or mocks at the boundary.
- **TEST-7 (MUST NOT)** Do not weaken an assertion, delete a test or change expected values to
  make a change pass.

## Coverage

The profile sets the threshold (`gate.coverage-80` in the standard profile). Coverage that drops is
a regression (`gate.coverage-no-drop`).
