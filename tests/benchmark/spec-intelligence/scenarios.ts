/**
 * The eight benchmark scenarios of the spec-intelligence mission, as spec.md fixtures written the way
 * an analyst would write them, plus seeded defects (mutations of the fixture) that a checker should
 * catch. The fixtures and the seeds are ours: detection rates measure the checkers against these seeds,
 * not against defects found in real projects.
 */
export interface Defect {
  id: string;
  description: string;
  mutate: (text: string) => string;
}

export interface Scenario {
  id: string;
  title: string;
  spec: string;
  /** Seeded defects that apply to this fixture (see DEFECTS). */
  defects: string[];
  /** Scenarios 3 and 4: a change proposal against `spec`, and seeded change defects. */
  change?: { text: string; defects: string[] };
  /** Scenario 7: checkpoints to replay and the next tasks expected after each. */
  progress?: Array<{ task: string; state: 'in-progress' | 'done' | 'blocked' | 'deferred'; note?: string; next: string[] }>;
}

const replaceOnce = (text: string, from: string | RegExp, to: string) => text.replace(from, to);

export const DEFECTS: Record<string, Defect> = {
  'untested-scenario': { id: 'untested-scenario', description: 'a scenario names no test', mutate: (text) => replaceOnce(text, /( {2}- SC-001: [^\n]*?) Test: `[^`]+`/, '$1') },
  'uncovered-requirement': { id: 'uncovered-requirement', description: 'a requirement no task covers', mutate: (text) => replaceOnce(text, '\n## Tasks\n', '\n- FR-090: An auditor exports the activity log as CSV.\n  - SC-090: Given 3 events, when the auditor exports, then the CSV has 3 rows. Test: `exports the activity log`\n\n## Tasks\n') },
  'task-cycle': { id: 'task-cycle', description: 'tasks depend on each other in a cycle', mutate: (text) => replaceOnce(text, /(- T-001:[^\n]*\n {2}- Covers:[^\n]*\n {2}- After: )none/, '$1T-002') },
  'open-question': { id: 'open-question', description: 'a question is left unanswered', mutate: (text) => replaceOnce(text, '\n## Requirements\n', '\n## Questions\n\n- Q-1: Which currencies are supported?\n\n## Requirements\n') },
  'vague-nfr': { id: 'vague-nfr', description: 'a non-functional requirement has no number', mutate: (text) => replaceOnce(text, /(- NFR-001: )[^\n]+/, '$1The system is fast and scalable.') },
  contradiction: { id: 'contradiction', description: 'two requirements say the opposite', mutate: (text) => text.replace(/- FR-001: ([^\n]+)\n/, (line, body: string) => `${line}  - SC-098: Given x, when y, then z. Test: \`x\`\n- FR-098: ${body.replace(/^(\w+ \w+) /, '$1 does not ')}\n`) },
  'out-of-scope-conflict': { id: 'out-of-scope-conflict', description: 'a requirement is also listed out of scope', mutate: (text) => text.replace(/- FR-001: ([^\n]+)\n/, (line) => line).replace(/## Out of scope\n\n/, (heading) => `${heading}- ${/- FR-001: ([^\n]+)/.exec(text)![1]}\n`) },
  'nfr-as-fr': { id: 'nfr-as-fr', description: 'a performance target written as a functional requirement', mutate: (text) => text.replace('- NFR-001:', '- FR-097:') },
  'risky-no-rollback': { id: 'risky-no-rollback', description: 'a database migration task without a rollback', mutate: (text) => replaceOnce(text, '\n## Out of scope\n', '- T-099: Add a database migration for the new columns.\n  - Covers: FR-001\n  - After: none\n  - Files: migrations/0099_columns.sql\n  - Gates: gate.unit-tests\n\n## Out of scope\n') },
  'ui-no-states': { id: 'ui-no-states', description: 'a UI requirement lists no error or empty state', mutate: (text) => text.replace(/ {2}- States: [^\n]+\n/, '  - States: default\n') },
  'ui-no-design-gate': { id: 'ui-no-design-gate', description: 'a UI task names no design gate', mutate: (text) => text.replace(/, gate\.design-system(, gate\.design-render)?/g, '') },
  'unconfirmed-assumption': { id: 'unconfirmed-assumption', description: 'an assumption nobody confirmed', mutate: (text) => text.replace(/ {2}- Confirmed: [^\n]+\n/g, '') },
  'api-no-contract': { id: 'api-no-contract', description: 'an API requirement without a contract file', mutate: (text) => text.replace(/## Contracts\n\n(- C-\d{3}: [^\n]+\n)+\n/, '') },
};

export const CHANGE_DEFECTS: Record<string, Defect> = {
  'added-exists': { id: 'added-exists', description: 'ADDED reuses an existing requirement id', mutate: (text) => text.replace(/(## ADDED Requirements\n\n- )FR-\d{3}/, '$1FR-001') },
  'modified-unknown': { id: 'modified-unknown', description: 'MODIFIED names a requirement that does not exist', mutate: (text) => text.replace(/(## MODIFIED Requirements\n\n- )FR-\d{3}/, '$1FR-077') },
  'no-compatibility': { id: 'no-compatibility', description: 'existing behavior changes without a compatibility note', mutate: (text) => text.replace(/## Compatibility\n\n[^\n]+\n/, '## Compatibility\n\n') },
  'removed-no-migration': { id: 'removed-no-migration', description: 'a requirement is removed without a migration', mutate: (text) => text.replace('## REMOVED Requirements\n\n(none)', '## REMOVED Requirements\n\n- NFR-001: no longer needed').replace(/## Migration\n\n[^\n]+\n/, '## Migration\n\n') },
  'refactor-no-regression-gate': { id: 'refactor-no-regression-gate', description: 'a behavior-preserving change names no regression gate', mutate: (text) => text.replace(/gate\.(no-regression|unit-tests|regression-proof)/g, 'gate.build') },
  'no-test-plan': { id: 'no-test-plan', description: 'no test plan', mutate: (text) => text.replace(/## Test plan\n\n[^\n]+\n/, '## Test plan\n\n') },
};

const SAAS = `# Spec team-billing: Teams subscribe to a paid plan and manage seats

## Request

Build a SaaS billing module: a team owner subscribes to a monthly plan, adds and removes seats, and receives an invoice each month.

## Requirements

- FR-001: A team owner subscribes the team to a monthly plan with a card payment.
  - SC-001: Given a team without a plan, when the owner pays for the Pro plan, then the team is on Pro and an invoice is issued. Test: \`subscribes a team to pro\`
  - SC-002: Given a declined card, when the owner subscribes, then the subscription is refused with an error and no invoice exists. Test: \`refuses a declined card\`
- FR-002: A team owner adds or removes seats and the next invoice is prorated.
  - SC-003: Given 5 seats on day 15 of 30, when the owner adds 1 seat, then the next invoice adds half a seat. Test: \`prorates an added seat\`
  - SC-004: Given a member who is not the owner, when they add a seat, then the request is denied with 403. Test: \`denies seat change to members\`
- NFR-001: The billing API answers within 300 milliseconds at p95 for 200 requests per second.
  - SC-005: Given 200 requests per second, when the load test runs 5 minutes, then p95 latency is under 300 milliseconds. Test: \`billing p95 under 300 ms\`

## Scope

- Monthly plans, seats and invoices.

## Assumptions

- A-001: The payment provider confirms charges synchronously.
  - Confirmed: payments lead

## Decisions

- D-001: Invoices are immutable; corrections are credit notes.

## Risks

- R-001: A failed webhook leaves a plan unpaid.
  - Mitigation: reconcile nightly.
  - Rollback: switch the team back to the previous plan.

## Contracts

- C-001: openapi contracts/billing.yaml

## Tasks

- T-001: Add the subscription API and the payment call.
  - Covers: FR-001
  - After: none
  - Files: src/api/billing.ts, test/billing.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: M
  - Risk: R-001
- T-002: Add seat changes with proration.
  - Covers: FR-002
  - After: T-001
  - Files: src/services/seats.ts, test/seats.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: M
- T-003: Load test the billing API.
  - Covers: NFR-001
  - After: T-002
  - Files: test/load/billing.k6.js
  - Gates: gate.e2e-tests
  - Effort: S

## Out of scope

- Annual plans and coupons.
`;

const FEATURE = `# Spec saved-filters: Users save the filters of the orders list

## Request

In the existing React and Node.js app, a user saves the filters of the orders list under a name and applies them later.

## Requirements

- FR-001: A user saves the current filters of the orders list under a name.
  - SC-001: Given filters status=open and date=this week, when the user saves them as "Mine", then "Mine" appears in the saved list. Test: \`saves filters under a name\`
  - SC-002: Given an empty name, when the user saves, then an error says the name is required. Test: \`refuses an empty filter name\`
  - Screens: orders list
  - States: loading, empty, error
  - Roles: user
- FR-002: A user applies a saved filter and the list shows the matching orders.
  - SC-003: Given the saved filter "Mine", when the user applies it, then only open orders of this week are listed. Test: \`applies a saved filter\`
- NFR-001: Applying a saved filter shows the list within 1 second for 10000 orders.
  - SC-004: Given 10000 orders, when a saved filter is applied, then the list renders within 1 second. Test: \`applies a filter to 10000 orders within 1 s\`

## Assumptions

- A-001: Saved filters belong to one user and are not shared.
  - Confirmed: product owner

## Contracts

- C-001: openapi contracts/filters.yaml

## Tasks

- T-001: Add the saved-filters API and table.
  - Covers: FR-001, FR-002
  - After: none
  - Files: server/routes/filters.ts, server/db/filters.sql, server/test/filters.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: M
  - Rollback: drop the saved_filters table; the list works without it.
- T-002: Add the save and apply controls to the orders list.
  - Covers: SC-001, SC-002, SC-003
  - After: T-001
  - Files: web/src/pages/orders/SavedFilters.tsx, web/src/pages/orders/SavedFilters.test.tsx
  - Gates: gate.unit-tests, gate.design-system, gate.design-render
  - Agent: agent.frontend
  - Effort: M
- T-003: Measure the list with 10000 orders.
  - Covers: NFR-001
  - After: T-002
  - Files: web/test/perf/orders.test.ts
  - Gates: gate.e2e-tests
  - Effort: S

## Out of scope

- Sharing filters with other users.
`;

const API_CHANGE_BASE = `# Spec orders-api: Orders API returns orders with their items

## Request

Clients read orders with their items from the orders API.

## Requirements

- FR-001: A client reads one order with its items by id from the orders API endpoint.
  - SC-001: Given order 7 with 2 items, when the client gets /orders/7, then the response has 2 items. Test: \`returns an order with items\`
  - SC-002: Given an unknown id, when the client gets it, then the API answers 404. Test: \`answers 404 for an unknown order\`
- NFR-001: The orders endpoint answers within 200 milliseconds at p95.
  - SC-003: Given 100 requests per second, when they run 1 minute, then p95 is under 200 milliseconds. Test: \`orders p95 under 200 ms\`

## Contracts

- C-001: openapi contracts/orders.yaml

## Tasks

- T-001: Serve GET /orders/:id with items.
  - Covers: FR-001
  - After: none
  - Files: api/orders.ts, api/orders.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
- T-002: Load test the endpoint.
  - Covers: NFR-001
  - After: T-001
  - Files: test/load/orders.js
  - Gates: gate.e2e-tests

## Out of scope

- Writing orders.
`;

const API_CHANGE = `# Change money-object: Amounts become money objects
Spec: orders-api

## Why

Totals in floating point lose cents; clients need the currency.

## Current behavior

FR-001 returns item prices as numbers.

## Proposed behavior

Prices are objects with amount in cents and a currency, in the API, the web client and the mobile client.

## ADDED Requirements

- FR-002: Every price in the orders API is an object with an integer amount in cents and an ISO currency.
  - SC-004: Given an item of 12.30 EUR, when the order is read, then its price is {"amount":1230,"currency":"EUR"}. Test: \`returns prices as money objects\`

## MODIFIED Requirements

- FR-001: A client reads one order with its items by id from the orders API endpoint, prices as money objects.
  - SC-001: Given order 7 with 2 items, when the client gets /orders/7, then the response has 2 items. Test: \`returns an order with items\`
  - SC-002: Given an unknown id, when the client gets it, then the API answers 404. Test: \`answers 404 for an unknown order\`

## REMOVED Requirements

(none)

## Affected components

- api/orders.ts
- web/src/orders/OrderView.tsx
- mobile/src/screens/Order.tsx

## Compatibility

Breaking for clients that read prices as numbers: the web and mobile clients change in the same release; API v1 keeps numbers for 90 days.

## Migration

Serve /v2/orders with money objects; keep /v1/orders until the clients are released; remove v1 after 90 days.

## Test plan

New contract test for money objects; existing order tests must still pass on v1 and v2.

## Tasks

- T-101: Serve /v2/orders with money objects.
  - Covers: FR-002, FR-001
  - After: none
  - Files: api/v2/orders.ts, api/v2/orders.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
- T-102: Read money objects in the web client.
  - Covers: SC-004
  - After: T-101
  - Files: web/src/orders/OrderView.tsx
  - Gates: gate.unit-tests
  - Agent: agent.frontend
- T-103: Read money objects in the mobile client.
  - Covers: SC-004
  - After: T-101
  - Files: mobile/src/screens/Order.tsx
  - Gates: gate.unit-tests
  - Agent: agent.mobile

## Out of scope

- Currency conversion.
`;

const REFACTOR = `# Change split-exporter: Split the exporter into reader and writer
Spec: orders-api

## Why

api/orders.ts mixes reading and formatting; the next changes need them apart.

## Current behavior

FR-001 and NFR-001 as specified.

## Proposed behavior

Unchanged: same responses, same status codes, same latency.

## Affected components

- api/orders.ts

## Test plan

The existing order tests and the regression gate must pass unchanged.

## Tasks

- T-201: Move reading into api/orders-reader.ts and formatting into api/orders-format.ts.
  - Covers: FR-001
  - After: none
  - Files: api/orders.ts, api/orders-reader.ts, api/orders-format.ts
  - Gates: gate.no-regression

## Out of scope

- Any change to the responses.
`;

const COMPLEX = `# Spec claims-workflow: Insurance claims move through review, approval and payment

## Request

A claims system: an agent files a claim, a reviewer checks documents, a manager approves above 5000 EUR, finance pays, every step is audited.

## Requirements

- FR-001: An agent files a claim with a policy number, an amount and documents.
  - SC-001: Given a valid policy, when the agent files a claim of 800 EUR, then the claim is in review. Test: \`files a claim\`
  - SC-002: Given an expired policy, when the agent files, then the claim is refused with an error. Test: \`refuses a claim on an expired policy\`
- FR-002: A reviewer accepts or rejects a claim in review with a reason.
  - SC-003: Given a claim in review, when the reviewer rejects it with a reason, then the claim is rejected and the agent is notified. Test: \`rejects a claim with a reason\`
- FR-003: A manager approves a claim above 5000 EUR before it is paid.
  - SC-004: Given an accepted claim of 7000 EUR, when finance tries to pay it, then payment is refused until a manager approves. Test: \`requires approval above 5000\`
- FR-004: Finance pays an approved claim and the payment reference is stored.
  - SC-005: Given an approved claim, when finance pays it, then the claim is paid with a reference. Test: \`pays an approved claim\`
- FR-005: Every state change is written to an audit log with who, when and why.
  - SC-006: Given any transition, when it happens, then one audit entry is written. Test: \`audits every transition\`
- NFR-001: The audit log keeps entries for 10 years and cannot be edited.
  - SC-007: Given an audit entry, when anyone tries to update it, then the database refuses. Test: \`audit entries are append-only\`
- NFR-002: A claim decision page loads within 2 seconds for claims with 50 documents.
  - SC-008: Given 50 documents, when the reviewer opens the claim, then it loads within 2 seconds. Test: \`claim page with 50 documents within 2 s\`

## Assumptions

- A-001: Policies come from the policy system by API, read-only.
  - Confirmed: integration owner

## Decisions

- D-001: Claim states are a finite state machine stored with each transition.

## Risks

- R-001: The audit table migration locks the claims table.
  - Mitigation: create the table online.
  - Rollback: drop the new table; claims keep working without audit.

## Contracts

- C-001: openapi contracts/claims.yaml

## Tasks

- T-001: Claim state machine and audit log table.
  - Covers: FR-005, NFR-001
  - After: none
  - Files: migrations/0010_claims_audit.sql, src/claims/state.ts, test/claims/state.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: L
  - Risk: R-001
- T-002: File a claim.
  - Covers: FR-001
  - After: T-001
  - Files: src/claims/file.ts, test/claims/file.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: M
- T-003: Review a claim.
  - Covers: FR-002
  - After: T-002
  - Files: src/claims/review.ts, test/claims/review.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: M
- T-004: Manager approval above 5000.
  - Covers: FR-003
  - After: T-003
  - Files: src/claims/approve.ts, test/claims/approve.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: S
- T-005: Pay an approved claim.
  - Covers: FR-004
  - After: T-004
  - Files: src/claims/pay.ts, test/claims/pay.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: M
- T-006: Claim page performance.
  - Covers: NFR-002
  - After: T-003
  - Files: test/perf/claim-page.test.ts
  - Gates: gate.e2e-tests
  - Effort: S

## Out of scope

- Fraud scoring.
`;

const UI_PERMISSION = `# Spec leave-requests: Employees request leave and managers approve it

## Request

Employees request days off on a leave screen; their manager approves or rejects; HR sees all requests.

## Requirements

- FR-001: An employee requests leave for a date range on the leave screen.
  - SC-001: Given 10 days left, when the employee requests 3 days, then the request is pending and 7 days remain reserved. Test: \`requests three days\`
  - SC-002: Given 2 days left, when the employee requests 3 days, then the form shows an error and nothing is saved. Test: \`refuses more days than left\`
  - Screens: leave request form
  - States: loading, empty, error, submitted
  - Roles: employee
- FR-002: A manager approves or rejects the pending requests of their own team.
  - SC-003: Given a pending request of their team, when the manager approves it, then it is approved and the employee is notified. Test: \`manager approves own team request\`
  - SC-004: Given a request of another team, when a manager opens it, then access is denied. Test: \`denies another team's request\`
  - Screens: approvals inbox
  - States: loading, empty, error
  - Roles: manager
- FR-003: HR sees every request of the company and exports them.
  - SC-005: Given 3 teams, when HR opens the requests list, then requests of all teams are listed. Test: \`hr sees all requests\`
  - Screens: all requests
  - States: loading, empty, error
  - Roles: hr
- NFR-001: The leave screens meet WCAG 2.2 AA.
  - SC-006: Given the leave screens, when the accessibility check runs, then it reports no AA violation. Test: \`leave screens pass axe AA\`

## Assumptions

- A-001: The team of an employee comes from the HR directory.
  - Confirmed: HR lead

## Tasks

- T-001: Leave request API with balance and team permission checks.
  - Covers: SC-001, SC-002, SC-003, SC-004, SC-005
  - After: none
  - Files: src/api/leave.ts, src/auth/team-scope.ts, test/leave.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: M
  - Rollback: disable the leave routes with the feature flag.
- T-002: Leave request form.
  - Covers: FR-001
  - After: T-001
  - Files: web/src/pages/leave/RequestForm.tsx, web/src/pages/leave/RequestForm.test.tsx
  - Gates: gate.unit-tests, gate.design-system, gate.design-render
  - Agent: agent.frontend
  - Effort: M
- T-003: Approvals inbox and HR list.
  - Covers: FR-002, FR-003
  - After: T-001
  - Files: web/src/pages/leave/Inbox.tsx, web/src/pages/leave/AllRequests.tsx, web/src/pages/leave/Inbox.test.tsx
  - Gates: gate.unit-tests, gate.design-system, gate.design-render
  - Agent: agent.frontend
  - Effort: M
- T-004: Accessibility check of the leave screens.
  - Covers: NFR-001
  - After: T-002, T-003
  - Files: web/test/a11y/leave.test.ts
  - Gates: gate.accessibility
  - Effort: S

## Out of scope

- Half days.
`;

const LONG_TASK = `# Spec data-import: Import customer records from the old CRM

## Request

Import 2 million customer records from the old CRM in batches that can stop and resume.

## Requirements

- FR-001: An operator imports customer records in batches of 10000 and the import resumes after the last finished batch.
  - SC-001: Given an import stopped after batch 12, when it is started again, then it starts at batch 13. Test: \`resumes after the last batch\`
  - SC-002: Given a record with an invalid email, when its batch runs, then it is written to the reject file and the batch continues. Test: \`rejects invalid records\`
- FR-002: The import report lists imported, rejected and skipped counts per batch.
  - SC-003: Given 3 batches, when the import ends, then the report has 3 rows with counts. Test: \`reports counts per batch\`
- NFR-001: A batch of 10000 records completes within 60 seconds.
  - SC-004: Given 10000 records, when a batch runs, then it ends within 60 seconds. Test: \`batch of 10000 within 60 s\`

## Tasks

- T-001: Read the old CRM export in batches.
  - Covers: SC-001
  - After: none
  - Files: src/import/reader.ts, test/import/reader.test.ts
  - Gates: gate.unit-tests
  - Effort: M
- T-002: Validate and map records.
  - Covers: SC-002
  - After: T-001
  - Files: src/import/map.ts, test/import/map.test.ts
  - Gates: gate.unit-tests
  - Effort: M
- T-003: Write batches with a checkpoint table.
  - Covers: FR-001
  - After: T-002
  - Files: migrations/0020_import_checkpoint.sql, src/import/writer.ts, test/import/writer.test.ts
  - Gates: gate.unit-tests
  - Effort: L
  - Rollback: drop import_checkpoint and the imported rows by import id.
- T-004: Import report.
  - Covers: FR-002
  - After: T-003
  - Files: src/import/report.ts, test/import/report.test.ts
  - Gates: gate.unit-tests
  - Effort: S
- T-005: Batch performance test.
  - Covers: NFR-001
  - After: T-003
  - Files: test/perf/import.test.ts
  - Gates: gate.e2e-tests
  - Effort: S

## Out of scope

- Importing orders.
`;

const MULTI_AGENT = `# Spec product-search: Shoppers search the catalog with filters

## Request

Shoppers search products by text with category and price filters on web and mobile; the search service indexes the catalog.

## Requirements

- FR-001: The search service indexes every product within 5 minutes of a change.
  - SC-001: Given a product renamed at 10:00, when a shopper searches the new name at 10:05, then it is found. Test: \`indexes a change within 5 minutes\`
- FR-002: A shopper searches by text with category and price filters through the search API endpoint.
  - SC-002: Given 3 red shoes under 50 EUR, when the shopper searches "red shoes" under 50, then 3 results are returned. Test: \`filters by text, category and price\`
  - SC-003: Given an empty query, when the shopper searches, then the API answers 400 with an error. Test: \`refuses an empty query\`
- FR-003: The web and mobile search screens show results, an empty state and an error state.
  - SC-004: Given no result, when the search ends, then the empty state suggests removing a filter. Test: \`shows the empty state\`
  - Screens: search
  - States: loading, empty, error
  - Roles: shopper
- NFR-001: Search answers within 150 milliseconds at p95 for 1 million products.
  - SC-005: Given 1 million products, when 50 searches per second run, then p95 is under 150 milliseconds. Test: \`search p95 under 150 ms\`

## Contracts

- C-001: openapi contracts/search.yaml

## Tasks

- T-001: Define the search API contract.
  - Covers: SC-003
  - After: none
  - Files: contracts/search.yaml
  - Gates: gate.unit-tests
  - Agent: agent.architect
  - Effort: S
- T-002: Indexer.
  - Covers: FR-001
  - After: T-001
  - Files: services/search/indexer.ts, services/search/indexer.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: L
- T-003: Search endpoint.
  - Covers: FR-002
  - After: T-001
  - Files: services/search/api.ts, services/search/api.test.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: M
- T-004: Web search screen.
  - Covers: FR-003
  - After: T-003
  - Files: web/src/pages/search/Search.tsx, web/src/pages/search/Search.test.tsx
  - Gates: gate.unit-tests, gate.design-system, gate.design-render
  - Agent: agent.frontend
  - Effort: M
- T-005: Mobile search screen.
  - Covers: SC-004
  - After: T-003
  - Files: mobile/src/screens/Search.tsx, mobile/src/screens/Search.test.tsx
  - Gates: gate.unit-tests, gate.design-system
  - Agent: agent.mobile
  - Effort: M
- T-006: Load test search.
  - Covers: NFR-001
  - After: T-002, T-003
  - Files: test/load/search.js
  - Gates: gate.e2e-tests
  - Agent: agent.tester
  - Effort: S

## Out of scope

- Personalised ranking.
`;

const SPEC_DEFECTS = ['untested-scenario', 'uncovered-requirement', 'task-cycle', 'open-question', 'vague-nfr', 'contradiction', 'out-of-scope-conflict', 'nfr-as-fr', 'risky-no-rollback', 'unconfirmed-assumption'];

export const SCENARIOS: Scenario[] = [
  { id: 's1-saas', title: 'New SaaS from business requirements', spec: SAAS, defects: [...SPEC_DEFECTS, 'api-no-contract'] },
  { id: 's2-feature', title: 'Feature in an existing React/Node.js codebase', spec: FEATURE, defects: [...SPEC_DEFECTS, 'ui-no-states', 'ui-no-design-gate', 'api-no-contract'] },
  { id: 's3-api-change', title: 'API change affecting several modules', spec: API_CHANGE_BASE, defects: ['untested-scenario', 'vague-nfr', 'contradiction', 'nfr-as-fr', 'api-no-contract'], change: { text: API_CHANGE, defects: ['added-exists', 'modified-unknown', 'no-compatibility', 'removed-no-migration', 'no-test-plan'] } },
  { id: 's4-refactor', title: 'Refactor without behavior change', spec: API_CHANGE_BASE, defects: [], change: { text: REFACTOR, defects: ['refactor-no-regression-gate', 'no-test-plan'] } },
  { id: 's5-complex', title: 'Complex business management system', spec: COMPLEX, defects: [...SPEC_DEFECTS, 'api-no-contract'] },
  { id: 's6-ui-permission', title: 'Feature with UX/UI, permissions and workflow', spec: UI_PERMISSION, defects: [...SPEC_DEFECTS, 'ui-no-states', 'ui-no-design-gate'] },
  {
    id: 's7-long-task',
    title: 'Long task with checkpoint and resume',
    spec: LONG_TASK,
    defects: ['untested-scenario', 'uncovered-requirement', 'task-cycle', 'vague-nfr', 'risky-no-rollback'],
    progress: [
      { task: 'T-001', state: 'done', next: ['T-002'] },
      { task: 'T-002', state: 'in-progress', next: [] },
      { task: 'T-002', state: 'done', next: ['T-003'] },
      { task: 'T-003', state: 'blocked', note: 'checkpoint table needs DBA approval', next: [] },
      { task: 'T-003', state: 'done', next: ['T-004', 'T-005'] },
    ],
  },
  { id: 's8-multi-agent', title: 'Several agents on dependent tasks', spec: MULTI_AGENT, defects: [...SPEC_DEFECTS.filter((id) => id !== 'unconfirmed-assumption'), 'ui-no-design-gate', 'api-no-contract'] },
];
