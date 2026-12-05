import { writeTree } from '../../helpers/fs-tree';

/**
 * Ten foundation scenarios. Ground truth was written before any arm was measured and is not tuned to
 * the results: `expect` are implementations a reviewer would reuse, `required` are standards the work
 * must follow, `forbidden` are implementations that would be wrong for the project (other language).
 * The author of the toolkit wrote it, so it carries that bias; an independent set is still missing.
 */
export interface Scenario {
  id: string;
  project: 'ts-express' | 'react-vite' | 'python-fastapi' | 'java-spring' | 'go-http';
  role: string;
  task: string;
  expect: string[];
  required: string[];
  forbidden: string[];
}

const TS_ONLY = ['impl.backend.py.problem-details', 'impl.backend.java.api-errors'];

export const SCENARIOS: readonly Scenario[] = [
  { id: 'S01-rbac', project: 'ts-express', role: 'backend-engineer', task: 'Add role-based access control so users only see their own orders', expect: ['impl.backend.ts.rbac'], required: ['std.security'], forbidden: TS_ONLY },
  { id: 'S02-errors', project: 'ts-express', role: 'backend-engineer', task: 'Return consistent error responses with error codes from the orders API', expect: ['impl.backend.ts.app-error'], required: ['std.error-handling', 'std.api.rest'], forbidden: TS_ONLY },
  { id: 'S03-pagination', project: 'ts-express', role: 'backend-engineer', task: 'Paginate the orders list endpoint on the server with cursor support', expect: ['impl.backend.ts.pagination'], required: ['std.api.rest'], forbidden: TS_ONLY },
  { id: 'S04-idempotency', project: 'ts-express', role: 'backend-engineer', task: 'Make payment creation safe to retry with idempotency keys', expect: ['impl.backend.ts.idempotency'], required: ['std.api.rest'], forbidden: TS_ONLY },
  { id: 'S05-logging', project: 'ts-express', role: 'backend-engineer', task: 'Add structured JSON logging with request ids and redact secrets from logs', expect: ['impl.backend.ts.structured-logger'], required: ['std.observability', 'std.security'], forbidden: TS_ONLY },
  { id: 'S06-stale-search', project: 'react-vite', role: 'frontend-engineer', task: 'The search box shows stale results when typing fast; drop outdated responses and duplicate requests', expect: ['impl.frontend.ts.request-control'], required: ['std.frontend.components'], forbidden: TS_ONLY },
  { id: 'S07-python-errors', project: 'python-fastapi', role: 'backend-engineer', task: 'Return RFC 9457 problem details for API errors', expect: ['impl.backend.py.problem-details'], required: ['std.error-handling'], forbidden: ['impl.backend.ts.app-error', 'impl.backend.java.api-errors'] },
  { id: 'S08-java-errors', project: 'java-spring', role: 'backend-engineer', task: 'Standard JSON error responses for the REST controllers', expect: ['impl.backend.java.api-errors'], required: ['std.error-handling', 'std.api.rest'], forbidden: ['impl.backend.ts.app-error', 'impl.backend.py.problem-details'] },
  { id: 'S09-no-fit', project: 'ts-express', role: 'backend-engineer', task: 'Change the footer text of the invoice PDF', expect: [], required: [], forbidden: [] },
  { id: 'S10-no-go-impl', project: 'go-http', role: 'backend-engineer', task: 'Add role-based access control to the HTTP API', expect: [], required: ['std.security'], forbidden: ['impl.backend.ts.rbac'] },
];

const PROJECTS: Record<Scenario['project'], Record<string, string>> = {
  'ts-express': { 'package.json': JSON.stringify({ name: 'orders', license: 'MIT', dependencies: { express: '^4.19.0' }, devDependencies: { typescript: '^5.4.0', vitest: '^4.0.0' } }), 'tsconfig.json': '{}', 'src/index.ts': 'export const app = 1;\n' },
  'react-vite': { 'package.json': JSON.stringify({ name: 'shop', license: 'MIT', dependencies: { react: '^18.3.0', 'react-dom': '^18.3.0' }, devDependencies: { vite: '^5.4.0', typescript: '^5.4.0' } }), 'tsconfig.json': '{}', 'src/main.tsx': 'export const App = () => null;\n' },
  'python-fastapi': { 'pyproject.toml': '[project]\nname = "orders"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["fastapi>=0.110"]\n', 'app/main.py': 'app = None\n' },
  'java-spring': { 'pom.xml': '<project><modelVersion>4.0.0</modelVersion><groupId>x</groupId><artifactId>orders</artifactId><version>1</version><parent><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-parent</artifactId><version>3.5.7</version></parent><properties><java.version>17</java.version></properties></project>\n', 'src/main/java/x/App.java': 'package x; class App {}\n' },
  'go-http': { 'go.mod': 'module example.com/orders\n\ngo 1.22\n', 'main.go': 'package main\n\nfunc main() {}\n' },
};

export const projectFor = (scenario: Scenario) => writeTree(PROJECTS[scenario.project], `foundation-bench-${scenario.project}-`);
