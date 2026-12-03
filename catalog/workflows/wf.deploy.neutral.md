# Deploy Command

## Description

Prepare and run a deployment **with the project's own pipeline and with approval**.

## Usage

Tell the agent: "Run the deploy command" or "Deploy to [environment]".

## Steps

### 1. Find how this project deploys

Read the CI/CD configuration, deployment scripts and documentation. If there is no documented way, stop and ask; do
not invent commands.

### 2. Pre-deploy checklist

```bash
npx create-ai-agent-setup gates run --gate gate.build --gate gate.unit-tests --gate gate.lint --gate gate.security-scan
```

- [ ] Gates pass; every NOT_VERIFIED is explained
- [ ] Configuration and secrets exist in the target environment (never printed or committed)
- [ ] Database migrations are ready, backward compatible, and tested
- [ ] Order is clear when several services change (the API before its clients)
- [ ] A rollback plan exists and includes the database

### 3. Deploy

Show the exact command and target, get explicit approval, then run it. Staging before production.

### 4. Verify

- Health endpoint or equivalent responds
- The **new** version is the one running, not only merged
- Logs and metrics show no new errors
- Smoke tests of the changed behaviour pass

### 5. Roll back

If verification fails, use the project's documented rollback, with approval. Restore the service first, investigate after.
