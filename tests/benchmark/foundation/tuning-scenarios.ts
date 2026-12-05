import type { Scenario } from './scenarios';

/**
 * Tuning set: the only scenarios used to choose and tune selection thresholds. The benchmark's ten
 * scenarios (scenarios.ts) stay held out, so a threshold is never fitted to the numbers it is judged by.
 * Ground truth was written before any measurement. Several tasks are phrased without the entry's own
 * words, so a lexical selector is expected to miss some of them; those misses are kept, not hidden.
 */
export const TUNING_SCENARIOS: readonly Scenario[] = [
  { id: 'T01-owner-delete', project: 'ts-express', role: 'backend-engineer', task: 'Restrict deleting a project to admins and the project owner', expect: ['impl.backend.ts.rbac'], required: ['std.security'], forbidden: [] },
  { id: 'T02-stable-errors', project: 'ts-express', role: 'backend-engineer', task: 'Wrap unexpected exceptions so clients get a stable error code and message', expect: ['impl.backend.ts.app-error'], required: ['std.error-handling'], forbidden: [] },
  { id: 'T03-page-size', project: 'ts-express', role: 'backend-engineer', task: 'The customers endpoint returns too many rows; add page and size parameters', expect: ['impl.backend.ts.pagination'], required: ['std.api.rest'], forbidden: [] },
  { id: 'T04-double-charge', project: 'ts-express', role: 'backend-engineer', task: 'Avoid charging twice when the client resends the checkout request', expect: ['impl.backend.ts.idempotency'], required: [], forbidden: [] },
  { id: 'T05-json-logs', project: 'ts-express', role: 'backend-engineer', task: 'Write logs as JSON lines and hide tokens and passwords', expect: ['impl.backend.ts.structured-logger'], required: ['std.observability'], forbidden: [] },
  { id: 'T06-filter-race', project: 'react-vite', role: 'frontend-engineer', task: 'Typing quickly in the filter field fires many requests and old results overwrite new ones', expect: ['impl.frontend.ts.request-control'], required: [], forbidden: [] },
  { id: 'T07-python-rfc', project: 'python-fastapi', role: 'backend-engineer', task: 'Errors from the API should follow RFC 9457', expect: ['impl.backend.py.problem-details'], required: ['std.error-handling'], forbidden: ['impl.backend.ts.app-error'] },
  { id: 'T08-spring-validation', project: 'java-spring', role: 'backend-engineer', task: 'Map validation exceptions in Spring controllers to a JSON error body', expect: ['impl.backend.java.api-errors'], required: ['std.error-handling'], forbidden: ['impl.backend.ts.app-error'] },
  { id: 'T09-docker-base', project: 'ts-express', role: 'backend-engineer', task: 'Upgrade the Docker base image to the latest Node LTS', expect: [], required: [], forbidden: [] },
  { id: 'T10-translate-emails', project: 'ts-express', role: 'backend-engineer', task: 'Translate the onboarding emails into Vietnamese', expect: [], required: [], forbidden: [] },
  { id: 'T11-sidebar', project: 'react-vite', role: 'frontend-engineer', task: 'Make the sidebar collapse on small screens', expect: [], required: [], forbidden: [] },
  { id: 'T12-archive-job', project: 'python-fastapi', role: 'backend-engineer', task: 'Add a nightly job that archives old reports to S3', expect: [], required: [], forbidden: [] },
  { id: 'T13-rename-artifact', project: 'java-spring', role: 'backend-engineer', task: 'Rename the Maven artifact and update the README', expect: [], required: [], forbidden: [] },
  { id: 'T14-go-errors', project: 'go-http', role: 'backend-engineer', task: 'Return JSON errors from the HTTP handlers', expect: [], required: [], forbidden: ['impl.backend.ts.app-error'] },
];
