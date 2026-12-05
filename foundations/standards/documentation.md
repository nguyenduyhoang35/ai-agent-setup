# Documentation standard

## Requirements

- **DOC-1 (MUST)** The project has a README (machine check `readme`). It says what the project is,
  how to run it locally, how to test it, and where the rest of the docs are.
- **DOC-2 (SHOULD)** Decisions are recorded as ADRs (machine check `decision-records`, warning).
- **DOC-3 (MUST)** Docs change in the same change as the behaviour they describe.
- **DOC-4 (SHOULD)** API docs are generated from the contract (OpenAPI), not written twice.
- **DOC-5 (SHOULD)** Docs state facts that can be checked: commands that run, file paths that
  exist, numbers with their source.
