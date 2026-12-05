import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  adoptStandards,
  appliedDrift,
  applyFoundation,
  checkStandards,
  evidenceState,
  FOUNDATIONS_DIR,
  FOUNDATIONS_LOCK,
  foundationRegistry,
  planApply,
  projectUpgrades,
  readFoundationsLock,
  scrubLocalPaths,
  selectForTask,
  verifyImplementation,
} from '../../../src/app/foundation';
import { rollback } from '../../../src/installer/rollback';
import { implementationDigest, loadFoundations, readEvidence } from '../../../src/app/foundation-registry';
import { writeTree } from '../../helpers/fs-tree';

const tsProject = () =>
  writeTree({ 'package.json': JSON.stringify({ name: 'demo', license: 'MIT', devDependencies: { typescript: '^5.4.0' } }), 'tsconfig.json': '{}', 'src/index.ts': 'export const a = 1;\n', 'README.md': '# Demo\n' });

/** A registry root with the bundled schemas and the given files. */
function registryWith(files: Record<string, string>): string {
  const root = writeTree(files, 'registry-');
  cpSync(join(FOUNDATIONS_DIR, 'schemas'), join(root, 'schemas'), { recursive: true });
  return root;
}

const standardYaml = (id: string, extra = '') => `apiVersion: foundation.ai-agent-setup/v1
kind: Standard
id: ${id}
name: Test standard
description: A standard used by the loader tests.
version: 1.0.0
category: coding
lifecycle: experimental
owner: tests
tags: []
appliesTo: { languages: [], frameworks: [], architectures: [], signals: [] }
license: MIT
provenance: { origin: first-party, source: tests, author: tests, confidence: 0.5 }
dependencies: { runtime: [], dev: [], foundations: [] }
security: { status: unreviewed }
quality: { status: unverified }
deprecation: null
body: body.md
rules: []
extends: []
precedence: project-first
checks: []
${extra}`;

const implementationYaml = (id: string, command: string, toolchain = 'python') => `apiVersion: foundation.ai-agent-setup/v1
kind: Implementation
id: ${id}
name: Test implementation
description: An implementation used by the loader tests.
version: 1.0.0
category: backend
lifecycle: experimental
owner: tests
tags: []
appliesTo: { languages: [], frameworks: [], architectures: [], signals: [] }
license: MIT
provenance: { origin: first-party, source: tests, author: tests, confidence: 0.5 }
dependencies: { runtime: [], dev: [], foundations: [] }
security: { status: unreviewed }
quality: { status: unverified }
deprecation: null
files: [lib.py]
docs: README.md
example: lib.py
test: { toolchain: ${toolchain}, command: '${command}' }
target: lib
`;

afterEach(() => {
  // Later tests use the bundled registry again.
  foundationRegistry();
});

describe('loadFoundations', () => {
  it('should load the bundled registry with no diagnostics', () => {
    const loaded = foundationRegistry();
    expect(loaded.diagnostics).toEqual([]);
    expect(loaded.registry.list().length).toBeGreaterThanOrEqual(37);
    for (const kind of ['Standard', 'Implementation', 'Template'] as const) expect(loaded.registry.list(kind).length).toBeGreaterThan(0);
  });

  it('should have passing, current evidence for every bundled implementation', () => {
    const loaded = foundationRegistry();
    for (const entry of loaded.registry.list('Implementation')) expect(evidenceState(loaded, entry.id), entry.id).toBe('pass');
  });

  it('should report parse, schema, location and file problems with the file they come from', () => {
    const root = registryWith({
      'standards/good.yaml': standardYaml('std.good'),
      'standards/body.md': '# Body\n',
      'standards/broken.yaml': 'kind: [unclosed\n',
      'standards/invalid.yaml': 'apiVersion: foundation.ai-agent-setup/v1\nkind: Standard\nid: std.invalid\n',
      'templates/misplaced.yaml': standardYaml('std.misplaced'),
      'templates/body.md': '',
      'standards/no-body.yaml': standardYaml('std.no-body').replace('body: body.md', 'body: missing.md'),
      'standards/escape.yaml': standardYaml('std.escape').replace('body: body.md', 'body: ../../outside.md'),
    });
    const { diagnostics, registry } = loadFoundations(root, root, new Set());
    const found = diagnostics.map((diagnostic) => `${diagnostic.file}:${diagnostic.code}`);
    expect(found).toEqual(
      expect.arrayContaining(['standards/broken.yaml:E_PARSE', 'standards/invalid.yaml:E_SCHEMA', 'templates/misplaced.yaml:E_LOCATION', 'standards/no-body.yaml:E_FILE', 'standards/escape.yaml:E_FILE']),
    );
    expect(found.filter((item) => item.startsWith('standards/good.yaml'))).toEqual([]);
    expect(registry.get('std.good')).toBeDefined();
    expect(registry.get('std.invalid')).toBeUndefined();
  });
});

describe('evidence', () => {
  it('should bind evidence to the code: docs and metadata do not count, code does', () => {
    const root = registryWith({ 'source/x/foundation.yaml': implementationYaml('impl.x', 'python3 -c pass'), 'source/x/lib.py': 'A = 1\n', 'source/x/README.md': '# X\n' });
    const dir = join(root, 'source/x');
    const before = implementationDigest(dir);
    writeFileSync(join(dir, 'README.md'), '# X, reworded\n');
    expect(implementationDigest(dir)).toBe(before);
    writeFileSync(join(dir, 'lib.py'), 'A = 2\n');
    expect(implementationDigest(dir)).not.toBe(before);
  });

  it('should be missing, then pass, then stale after the code changes', () => {
    const root = registryWith({ 'source/x/foundation.yaml': implementationYaml('impl.x', 'python3 -c pass'), 'source/x/lib.py': 'A = 1\n', 'source/x/README.md': '# X\n' });
    const loaded = foundationRegistry(root);
    expect(loaded.diagnostics).toEqual([]);
    expect(evidenceState(loaded, 'impl.x')).toBe('missing');
    mkdirSync(join(root, 'evidence'));
    writeFileSync(join(root, 'evidence/impl.x.json'), JSON.stringify({ schemaVersion: 'foundation-evidence/v1', id: 'impl.x', version: '1.0.0', digest: implementationDigest(join(root, 'source/x')), status: 'PASS' }));
    expect(evidenceState(loaded, 'impl.x')).toBe('pass');
    writeFileSync(join(root, 'source/x/lib.py'), 'A = 3\n');
    expect(evidenceState(loaded, 'impl.x')).toBe('stale');
    expect(evidenceState(loaded, 'std.none')).toBe('not-applicable');
    writeFileSync(join(root, 'evidence/impl.y.json'), JSON.stringify({ schemaVersion: 'foundation-evidence/v1', id: 'impl.x' }));
    expect(readEvidence(root, 'impl.y')).toBeNull();
  });

  it('should record PASS and FAIL from the real exit code, in a copy, with machine paths scrubbed', async () => {
    const root = registryWith({
      'source/ok/foundation.yaml': implementationYaml('impl.ok', 'python3 -c "import os; print(os.getcwd())"'),
      'source/ok/lib.py': '',
      'source/ok/README.md': '',
      'source/bad/foundation.yaml': implementationYaml('impl.bad', 'python3 -c "raise SystemExit(3)"'),
      'source/bad/lib.py': '',
      'source/bad/README.md': '',
    });
    const loaded = foundationRegistry(root);
    const ok = await verifyImplementation(loaded, 'impl.ok');
    expect(ok).toMatchObject({ status: 'PASS', exitCode: 0, digest: implementationDigest(join(root, 'source/ok')) });
    expect(ok.output.trim()).toBe('<work>');
    expect(ok.output).not.toContain(tmpdir());
    const bad = await verifyImplementation(loaded, 'impl.bad');
    expect(bad).toMatchObject({ status: 'FAIL', exitCode: 3, reason: 'exit code 3' });
    expect(existsSync(join(root, 'source/ok/__pycache__'))).toBe(false);
  });

  it('should not verify a Node implementation whose runner is not installed, and never download it', async () => {
    const root = registryWith({ 'source/n/foundation.yaml': implementationYaml('impl.n', 'npx no-such-runner-xyz run', 'node'), 'source/n/lib.py': '', 'source/n/README.md': '' });
    const evidence = await verifyImplementation(foundationRegistry(root), 'impl.n');
    expect(evidence).toMatchObject({ status: 'NOT_VERIFIED', exitCode: null });
    expect(evidence.reason).toMatch(/no-such-runner-xyz is not installed in the package/);
  });

  it('should scrub the longest path first', () => {
    expect(scrubLocalPaths(`${homedir()}/work/app and ${homedir()}`, [[homedir(), '~'], [`${homedir()}/work/app`, '<work>'], ['ab', 'x']])).toBe('<work> and ~');
  });
});

describe('apply, drift and rollback', () => {
  it('should write the implementation and its lock in one transaction that rollback undoes', () => {
    const root = tsProject();
    const plan = planApply(root, 'impl.backend.ts.app-error');
    expect(plan).toMatchObject({ refusals: [], conflicts: [], order: ['std.error-handling', 'std.api.rest', 'impl.backend.ts.app-error'] });
    expect(plan.writes.map((write) => write.path)).toEqual(['src/shared/errors/app-error.ts', 'src/shared/errors/app-error.test.ts']);
    applyFoundation(root, plan);
    const written = readFileSync(join(root, 'src/shared/errors/app-error.ts'), 'utf8');
    expect(written).toMatch(/^\/\/ SPDX-License-Identifier: MIT/);
    const lock = readFoundationsLock(root);
    expect(lock.implementations).toEqual([expect.objectContaining({ id: 'impl.backend.ts.app-error', version: '1.0.0', license: 'MIT', origin: 'first-party', target: 'src/shared/errors' })]);
    expect(lock.implementations[0]?.files).toHaveLength(2);
    expect(lock.standards.map((item) => item.id)).toEqual(['std.api.rest', 'std.error-handling']);
    expect(appliedDrift(root)).toEqual([]);

    expect(planApply(root, 'impl.backend.ts.app-error').writes.every((write) => write.action === 'same')).toBe(true);
    writeFileSync(join(root, 'src/shared/errors/app-error.ts'), `${written}\nexport const local = 1;\n`);
    expect(appliedDrift(root)).toEqual([{ id: 'impl.backend.ts.app-error', path: 'src/shared/errors/app-error.ts', state: 'edited' }]);
    expect(planApply(root, 'impl.backend.ts.app-error').conflicts).toEqual(['src/shared/errors/app-error.ts']);
    expect(() => applyFoundation(root, planApply(root, 'impl.backend.ts.app-error'))).toThrow(/exists with other content/);

    writeFileSync(join(root, 'src/shared/errors/app-error.ts'), written);
    rollback(root);
    expect(existsSync(join(root, 'src/shared/errors/app-error.ts'))).toBe(false);
    expect(existsSync(join(root, FOUNDATIONS_LOCK))).toBe(false);
  });

  it('should honour --to and refuse a target outside the project', () => {
    const root = tsProject();
    expect(planApply(root, 'impl.backend.ts.pagination', { target: 'lib/paging' }).writes[0]?.path).toBe('lib/paging/pagination.ts');
    expect(planApply(root, 'impl.backend.ts.pagination', { target: '../elsewhere' }).refusals.join()).toMatch(/outside the project/);
  });

  it('should refuse an implementation for another stack unless forced, and then keep the warning', () => {
    const root = tsProject();
    const refused = planApply(root, 'impl.backend.java.api-errors');
    expect(refused.refusals.join()).toMatch(/does not fit this project: needs java/);
    const forced = planApply(root, 'impl.backend.java.api-errors', { force: true });
    expect(forced.refusals).toEqual([]);
    expect(forced.cautions.join()).toMatch(/does not fit/);
    expect(forced.writes[0]?.path).toBe('src/main/java/foundation/errors/ErrorCode.java');
  });

  it('should reject ids that are not implementations', () => {
    expect(() => planApply(tsProject(), 'std.security')).toThrow(/not an implementation/);
  });

  it('should advise upgrades and removals from the lock', () => {
    const root = tsProject();
    mkdirSync(join(root, '.ai-agent-setup'), { recursive: true });
    const item = { license: 'MIT', origin: 'first-party', source: 's', digest: 'd', target: 't', appliedAt: '2026-01-01T00:00:00Z', files: [] };
    writeFileSync(join(root, FOUNDATIONS_LOCK), JSON.stringify({ schemaVersion: 'foundations-lock/v1', standards: [], implementations: [{ id: 'impl.backend.ts.rbac', version: '0.9.0', ...item }, { id: 'impl.gone', version: '1.0.0', ...item }] }));
    expect(projectUpgrades(root).map((advice) => [advice.id, advice.action])).toEqual([['impl.backend.ts.rbac', 'upgrade'], ['impl.gone', 'remove']]);
    writeFileSync(join(root, FOUNDATIONS_LOCK), '{"schemaVersion":"other"}');
    expect(() => readFoundationsLock(root)).toThrow(/not a foundations lock/);
  });
});

describe('adopt and check standards', () => {
  it('should adopt a standard with those it extends, once', () => {
    const root = tsProject();
    expect(adoptStandards(root, ['std.ui-ux.engineering'])).toEqual({ adopted: ['std.accessibility', 'std.ui-ux.engineering'], already: [] });
    expect(adoptStandards(root, ['std.ui-ux.engineering'])).toEqual({ adopted: [], already: ['std.ui-ux.engineering'] });
    expect(readFoundationsLock(root).standards.map((item) => item.id)).toEqual(['std.accessibility', 'std.ui-ux.engineering']);
    expect(() => adoptStandards(root, ['impl.backend.ts.rbac'])).toThrow(/not a standard/);
  });

  it('should check adopted standards on the project as it is, and fail on a real violation', () => {
    const root = tsProject();
    expect(checkStandards(root).status).toBe('NOT_VERIFIED');
    adoptStandards(root, ['std.documentation', 'std.security']);
    const clean = checkStandards(root);
    expect(clean.standards).toEqual(['std.documentation', 'std.security']);
    expect(clean.results.find((result) => result.check === 'readme')?.status).toBe('PASS');
    expect(clean.status).not.toBe('FAIL');
    writeFileSync(join(root, 'src/run.js'), 'module.exports = (code) => eval(code);\n');
    const broken = checkStandards(root);
    expect(broken.status).toBe('FAIL');
    expect(broken.results.find((result) => result.check === 'no-dynamic-code')?.findings[0]).toMatchObject({ file: 'src/run.js', line: 1 });
  });
});

describe('selectForTask', () => {
  it('should recommend the tested RBAC implementation for a TypeScript API task and reject the Java one for the stack', () => {
    const selection = selectForTask(tsProject(), 'add role based authorization (RBAC) to the REST API');
    expect(selection.recommended[0]?.id).toBe('impl.backend.ts.rbac');
    expect(selection.recommended.map((candidate) => candidate.id)).not.toContain('impl.backend.java.api-errors');
  });
});
