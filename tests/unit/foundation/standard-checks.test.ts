import { describe, expect, it } from 'vitest';
import { foundationRegistry } from '../../../src/app/foundation';
import { runStandardChecks, summarizeChecks, type CheckResult, type ProjectView, type StandardEntry } from '../../../src/core/foundation';

/** A project as the checks see it: files with content and resolved import edges. */
interface Tree {
  files: Record<string, string>;
  imports?: Array<[string, string]>;
}

const view = (tree: Tree): ProjectView => ({
  files: Object.keys(tree.files),
  imports: (tree.imports ?? []).map(([from, to]) => ({ from, to })),
  read: (path) => tree.files[path] ?? null,
});

// Built by concatenation so this file does not trip the same checks when they run on this repository.
const ONLY = ['it', 'only'].join('.');
const SKIP = ['it', 'skip'].join('.');
const TS_IGNORE = ['@ts', 'ignore'].join('-');
const other = { 'src/index.ts': 'export const a = 1;\n' };

/** One project that satisfies the check and one that breaks it, for every machine check in the bundle. */
const FIXTURES: Record<string, { pass: Tree; fail: Tree }> = {
  'std.accessibility/img-alt': { pass: { files: { 'src/A.tsx': '<img src="a.png" alt="Logo" />\n' } }, fail: { files: { 'src/A.tsx': '<img src="a.png" />\n' } } },
  'std.accessibility/clickable-div': { pass: { files: { 'src/A.tsx': '<button onClick={go}>Go</button>\n' } }, fail: { files: { 'src/A.tsx': '<div onClick={go}>Go</div>\n' } } },
  'std.api.rest/contract-file': { pass: { files: { 'api/openapi.yaml': 'openapi: 3.1.0\n' } }, fail: { files: other } },
  'std.architecture.clean/inward-dependencies': {
    pass: { files: { 'src/domain/order.ts': '', 'src/application/place-order.ts': '' }, imports: [['src/application/place-order.ts', 'src/domain/order.ts']] },
    fail: { files: { 'src/domain/order.ts': '', 'src/infrastructure/db.ts': '' }, imports: [['src/domain/order.ts', 'src/infrastructure/db.ts']] },
  },
  'std.architecture.ddd/framework-free-domain': { pass: { files: { 'src/domain/order.ts': 'export class Order {}\n' } }, fail: { files: { 'src/domain/order.ts': "import { Entity } from 'typeorm';\n" } } },
  'std.architecture.hexagonal/ports-and-adapters': {
    pass: { files: { 'src/ports/orders.ts': '', 'src/adapters/sql-orders.ts': '' }, imports: [['src/adapters/sql-orders.ts', 'src/ports/orders.ts']] },
    fail: { files: { 'src/domain/order.ts': '', 'src/adapters/sql-orders.ts': '' }, imports: [['src/domain/order.ts', 'src/adapters/sql-orders.ts']] },
  },
  'std.architecture.microservices/contract-file': { pass: { files: { 'proto/orders.proto': 'syntax = "proto3";\n' } }, fail: { files: other } },
  'std.architecture.modular-monolith/public-module-api': {
    pass: { files: { 'src/modules/billing/service.ts': "import { placeOrder } from '../orders';\n" } },
    fail: { files: { 'src/modules/billing/service.ts': "import { repo } from '../orders/internal/repo';\n" } },
  },
  'std.ci-cd/ci-pipeline': { pass: { files: { '.github/workflows/ci.yml': 'on: push\n' } }, fail: { files: other } },
  'std.ci-cd/locked-dependencies': { pass: { files: { 'package-lock.json': '{}\n' } }, fail: { files: other } },
  'std.coding.conventions/linter-config': { pass: { files: { 'eslint.config.js': 'export default [];\n' } }, fail: { files: other } },
  'std.coding.conventions/no-ts-ignore': { pass: { files: { 'src/a.ts': 'export const a: number = 1;\n' } }, fail: { files: { 'src/a.ts': `// ${TS_IGNORE}\nexport const a: number = 'x';\n` } } },
  'std.coding.dependency-boundaries/no-test-imports': {
    pass: { files: { 'src/a.ts': '', 'src/a.test.ts': '' }, imports: [['src/a.test.ts', 'src/a.ts']] },
    fail: { files: { 'src/a.ts': '', 'tests/helpers.ts': '' }, imports: [['src/a.ts', 'tests/helpers.ts']] },
  },
  'std.database/versioned-migrations': { pass: { files: { 'prisma/migrations/001_init/migration.sql': 'CREATE TABLE t (id int);\n' } }, fail: { files: other } },
  'std.database/no-string-built-sql': {
    pass: { files: { 'src/repo.ts': "db.query('SELECT id FROM users WHERE id = $1', [id]);\n" } },
    fail: { files: { 'src/repo.ts': 'db.query("SELECT id FROM users WHERE id = " + id);\n' } },
  },
  'std.documentation/readme': { pass: { files: { 'README.md': '# App\n' } }, fail: { files: other } },
  'std.documentation/decision-records': { pass: { files: { 'docs/adr/0001-use-postgres.md': '# Use Postgres\n' } }, fail: { files: other } },
  'std.error-handling/no-empty-catch': {
    pass: { files: { 'src/a.ts': 'try { run(); } catch (error) { report(error); }\n' } },
    fail: { files: { 'src/a.ts': 'try { run(); } catch (error) {}\n' } },
  },
  'std.error-handling/no-bare-except-pass': {
    pass: { files: { 'app/main.py': 'try:\n    run()\nexcept ValueError:\n    report()\n' } },
    fail: { files: { 'app/main.py': 'try:\n    run()\nexcept: pass\n' } },
  },
  'std.frontend.components/component-layers': {
    pass: { files: { 'src/pages/Home.tsx': '', 'src/components/Button.tsx': '' }, imports: [['src/pages/Home.tsx', 'src/components/Button.tsx']] },
    fail: { files: { 'src/pages/Home.tsx': '', 'src/components/Button.tsx': '' }, imports: [['src/components/Button.tsx', 'src/pages/Home.tsx']] },
  },
  'std.observability/no-console-logging': { pass: { files: { 'src/a.ts': "logger.info('order.placed');\n" } }, fail: { files: { 'src/a.ts': "console.log('order placed');\n" } } },
  'std.performance/no-select-star': { pass: { files: { 'src/q.sql': 'SELECT id, name FROM users;\n' } }, fail: { files: { 'src/q.sql': 'SELECT * FROM users;\n' } } },
  'std.security/no-dynamic-code': { pass: { files: { 'src/a.js': 'const value = JSON.parse(text);\n' } }, fail: { files: { 'src/a.js': 'const value = eval(text);\n' } } },
  'std.security/no-raw-html': { pass: { files: { 'src/A.tsx': '<p>{text}</p>\n' } }, fail: { files: { 'src/A.tsx': '<p dangerouslySetInnerHTML={{ __html: text }} />\n' } } },
  'std.testing/tests-exist': { pass: { files: { 'src/a.ts': '', 'src/a.test.ts': '' } }, fail: { files: other } },
  'std.testing/no-focused-tests': { pass: { files: { 'src/a.test.ts': "it('works', () => {});\n" } }, fail: { files: { 'src/a.test.ts': `${ONLY}('works', () => {});\n` } } },
  'std.testing/no-silent-skips': {
    pass: { files: { 'src/a.test.ts': `${SKIP}('slow on CI', () => {}); // flaky upstream, back when issue 12 is fixed\n` } },
    fail: { files: { 'src/a.test.ts': `${SKIP}('slow on CI', () => {});\n` } },
  },
  'std.ui-ux.engineering/tokens-not-hex': { pass: { files: { 'src/components/Badge.tsx': '<span className="text-danger" />\n' } }, fail: { files: { 'src/components/Badge.tsx': "<span style={{ color: '#d92d20' }} />\n" } } },
};

const loaded = foundationRegistry();
const standards = loaded.registry.list('Standard') as StandardEntry[];
const machineChecks = standards.flatMap((standard) => standard.checks.filter((check) => check.type !== 'manual').map((check) => ({ standard, check, key: `${standard.id}/${check.id}` })));

function resultOf(standard: StandardEntry, checkId: string, tree: Tree): CheckResult {
  const result = runStandardChecks(standard, view(tree)).find((item) => item.check === checkId);
  if (!result) throw new Error(`no result for ${checkId}`);
  return result;
}

describe('bundled standard checks', () => {
  it('should have a pass and a fail fixture for every machine check, and no fixture for a check that is gone', () => {
    expect(machineChecks.map((item) => item.key).sort()).toEqual(Object.keys(FIXTURES).sort());
  });

  it.each(machineChecks.map((item) => [item.key, item] as const))('%s should pass on its pass fixture and fail on its fail fixture', (key, { standard, check }) => {
    const fixture = FIXTURES[key];
    if (!fixture) throw new Error(`missing fixture ${key}`);
    const pass = resultOf(standard, check.id, fixture.pass);
    const fail = resultOf(standard, check.id, fixture.fail);
    expect(pass.status, pass.reason).toBe('PASS');
    expect(fail.status, fail.reason).toBe('FAIL');
    if (check.type !== 'required-file') expect(fail.findings.length).toBeGreaterThan(0);
  });

  it('should point every standard with machine checks at this test as its quality evidence', () => {
    const claimed = standards.filter((standard) => standard.quality.status === 'verified');
    expect(claimed.length).toBeGreaterThan(0);
    for (const standard of claimed) {
      expect(standard.checks.some((check) => check.type !== 'manual'), standard.id).toBe(true);
      expect(standard.quality.evidence).toBe('tests/unit/foundation/standard-checks.test.ts');
    }
  });
});

describe('runStandardChecks', () => {
  const standard = (checks: StandardEntry['checks']) => ({ ...standards[0]!, id: 'std.fixture', checks });

  it('should not verify a boundary when fewer than two layers have files', () => {
    const [result] = runStandardChecks(standard([{ id: 'b', title: 'Layers stay apart', type: 'boundary', layers: { a: ['a/**'], b: ['b/**'] }, allow: {} }]), view({ files: { 'a/x.ts': '' } }));
    expect(result?.status).toBe('NOT_VERIFIED');
  });

  it('should not verify a pattern when no file is in scope, and leave manual points to a reviewer', () => {
    const results = runStandardChecks(
      standard([
        { id: 'p', title: 'No forbidden text', type: 'forbidden-pattern', files: ['**/*.py'], pattern: 'x' },
        { id: 'm', title: 'A person checks this', type: 'manual' },
      ]),
      view({ files: other }),
    );
    expect(results.map((result) => result.status)).toEqual(['NOT_VERIFIED', 'NOT_VERIFIED']);
  });

  it('should skip unreadable files and cap findings at 50', () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`src/f${index}.ts`, 'bad\n']));
    const [result] = runStandardChecks(standard([{ id: 'p', title: 'No forbidden text', type: 'forbidden-pattern', files: ['src/**'], pattern: 'bad' }]), { files: [...Object.keys(many), 'src/gone.ts'], imports: [], read: (path) => many[path] ?? null });
    expect(result?.status).toBe('FAIL');
    expect(result?.findings).toHaveLength(50);
    expect(result?.reason).toMatch(/^60 line/);
  });
});

describe('summarizeChecks', () => {
  const result = (status: CheckResult['status'], severity: CheckResult['severity'] = 'error', type: CheckResult['type'] = 'required-file'): CheckResult => ({ standard: 's', check: 'c', title: 't', type, severity, status, reason: '', findings: [] });

  it('should fail on an error-level failure only', () => {
    expect(summarizeChecks([result('PASS'), result('FAIL')]).status).toBe('FAIL');
    expect(summarizeChecks([result('PASS'), result('FAIL', 'warning')]).status).toBe('PASS');
  });

  it('should not pass when a machine check was not verified or only manual points exist', () => {
    expect(summarizeChecks([result('PASS'), result('NOT_VERIFIED')]).status).toBe('NOT_VERIFIED');
    expect(summarizeChecks([result('NOT_VERIFIED', 'error', 'manual')]).status).toBe('NOT_VERIFIED');
    expect(summarizeChecks([result('PASS'), result('NOT_VERIFIED', 'error', 'manual')])).toEqual({ status: 'PASS', counts: { PASS: 1, FAIL: 0, NOT_VERIFIED: 1 } });
  });
});
