# Role-based access control with scopes (TypeScript)

Deny-by-default RBAC.
- Roles inherit grants.
- A grant is `<type>:<action>` with a scope: `own`, `tenant` or `any`.
- Every decision carries a reason for logs and audits.

Implements `std.security` SEC-2: authorize on the specific resource, not only the login.

## Use

```ts
const policy = createPolicy({
  member: { grants: [{ permission: 'invoice:read', scope: 'own' }] },
  accountant: { inherits: ['member'], grants: [{ permission: 'invoice:approve', scope: 'tenant' }] },
});

// In a use case: load the resource (or its owner and tenant) first.
const decision = policy.decide(currentUser, 'approve', { type: 'invoice', ...invoice });
assertAllowed(decision, () => AppError.forbidden()); // or NOT_FOUND to hide existence
audit.record({ action: 'invoice.approve', allowed: decision.allowed, reason: decision.reason });
```

`createPolicy` throws at start-up on an unknown parent role or an inheritance cycle.

## Files

| File | Purpose |
|---|---|
| `rbac.ts` | Implementation |
| `rbac.test.ts` | Tests |
| `example.ts` | Example policy and use case |

## Limits

- Role and grant data is static configuration. Loading it from a database is your adapter.
  Cache it and reload it on change.
- Field-level rules and conditions beyond owner and tenant need an ABAC engine. This file stays small
  on purpose.
- Pair it with the API layer (NestJS guard, Express middleware) yourself. Keep the decision in the use
  case, where the resource is loaded.
