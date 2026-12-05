# CI/CD standard

## Requirements

- **CI-1 (MUST)** A pipeline in the repository builds, lints, type-checks and tests every change
  (machine check `ci-pipeline`).
- **CI-2 (MUST)** Builds use a locked dependency set (machine check `locked-dependencies`) and
  install with the frozen lockfile (`npm ci`, `pnpm i --frozen-lockfile`, `poetry install --sync`).
- **CI-3 (MUST)** Secrets come from the CI secret store, are never printed, and are not available
  to pull requests from forks.
- **CI-4 (SHOULD)** The pipeline runs the security scan and dependency audit, and fails on high
  findings.
- **CI-5 (MUST)** Deployments are staged (preview or staging, then production). Each deployment
  names its rollback (machine-unverifiable: `rollback-path`).
- **CI-6 (SHOULD)** Database migrations run as a separate, observable step before the code that
  needs them.
