# Security standard

Builds on `rule.security`. The secret scan and the dependency audit are toolkit gates
(`gate.security-scan`, `gate.dependency-audit`). This standard does not repeat them.

## Requirements

- **SEC-1 (MUST)** Validate every input at the boundary (HTTP, CLI, files, queues, third-party
  responses) against a schema. Reject; do not "fix up".
- **SEC-2 (MUST)** Authorize every protected action on the specific resource.
  - Authentication alone is not enough.
  - Deny by default.
  - Answer 404 for resources the caller may not know exist.
- **SEC-3 (MUST)** No secret in code, config committed to the repository, logs or error messages.
  Secrets come from the environment or a vault.
- **SEC-4 (MUST)** No dynamic code execution (`eval`, `new Function`; machine check
  `no-dynamic-code`).
  - Shell commands take argument arrays.
  - Shell commands never take a string built from input.
- **SEC-5 (MUST)** Output is encoded for its context. Raw HTML injection
  (`dangerouslySetInnerHTML`, `v-html`) needs a sanitiser and a reason (machine check `no-raw-html`).
- **SEC-6 (MUST)** Passwords are hashed with a slow, salted algorithm (bcrypt, scrypt, argon2).
  Tokens are short-lived and can be revoked.
- **SEC-7 (SHOULD)** Log security events (login, permission denied, data export) without personal
  data, with who, what and when.

## Review

A change touching authentication, authorization, payment, personal data or file paths needs an
independent security review before release. An agent does not mark its own security work PASS.
