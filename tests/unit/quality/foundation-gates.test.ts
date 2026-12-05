import { utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adoptStandards, applyFoundation, planApply } from '../../../src/app/foundation';
import { runQualityGates } from '../../../src/app/gates';
import type { CheckResult } from '../../../src/core/foundation';
import { FoundationGates, gateById, type FoundationSource } from '../../../src/quality';
import { writeTree } from '../../helpers/fs-tree';

const sink = () => {
  const written: Record<string, string> = {};
  return { written, write: (gate: string, name: string, content: string) => ((written[`${gate}.${name}`] = content), { path: `evidence/${gate}.${name}`, checksum: 'sha256:x' }) };
};

const run = (id: string, root: string, foundations?: FoundationSource) => new FoundationGates({ root, evidence: sink(), ...(foundations ? { foundations } : {}) }).run(gateById(id)!);

const check = (status: CheckResult['status'], severity: CheckResult['severity'] = 'error', type: CheckResult['type'] = 'required-file'): CheckResult => ({ standard: 'std.x', check: `c-${status}`, title: 't', type, severity, status, reason: 'why', findings: [] });

const source = (overrides: Partial<FoundationSource>): FoundationSource => ({
  checkAdopted: () => ({ standards: [], results: [], status: 'NOT_VERIFIED', counts: { PASS: 0, FAIL: 0, NOT_VERIFIED: 0 } }),
  applied: () => [],
  ...overrides,
});

const adopted = (results: CheckResult[], status: CheckResult['status']) => source({ checkAdopted: () => ({ standards: ['std.x'], results, status, counts: { PASS: results.filter((r) => r.status === 'PASS').length, FAIL: results.filter((r) => r.status === 'FAIL').length, NOT_VERIFIED: results.filter((r) => r.status === 'NOT_VERIFIED').length } }) });

type Applied = ReturnType<FoundationSource['applied']>[number];
const item: Applied = { id: 'impl.a', version: '1.0.0', license: 'MIT', inRegistry: true, evidence: 'pass', drift: [] };

describe('gate.foundation-standards', () => {
  const root = writeTree({ 'README.md': '' });

  it('should not verify without a registry or without adopted standards', () => {
    expect(run('gate.foundation-standards', root).status).toBe('NOT_VERIFIED');
    expect(run('gate.foundation-standards', root, source({})).reason).toMatch(/adopted no standard/);
  });

  it('should follow the check summary and name what failed or stayed open', () => {
    expect(run('gate.foundation-standards', root, adopted([check('PASS'), check('NOT_VERIFIED', 'error', 'manual')], 'PASS'))).toMatchObject({ status: 'PASS', reason: expect.stringMatching(/manual points for a reviewer/) as unknown });
    expect(run('gate.foundation-standards', root, adopted([check('FAIL')], 'FAIL'))).toMatchObject({ status: 'FAIL', reason: expect.stringContaining('std.x c-FAIL: why') as unknown });
    expect(run('gate.foundation-standards', root, adopted([check('NOT_VERIFIED')], 'NOT_VERIFIED')).status).toBe('NOT_VERIFIED');
  });
});

describe('gate.foundation-provenance', () => {
  const root = writeTree({ 'README.md': '' });
  const applied = (items: Array<Partial<Applied>>) => source({ applied: () => items.map((value) => ({ ...item, ...value })) });

  it('should pass for allowed, verified code and list edits without failing', () => {
    expect(run('gate.foundation-provenance', root, applied([{}])).status).toBe('PASS');
    const edited = run('gate.foundation-provenance', root, applied([{ drift: [{ path: 'src/a.ts', state: 'edited' }] }]));
    expect(edited).toMatchObject({ status: 'PASS', reason: expect.stringContaining('src/a.ts (impl.a) edited since apply') as unknown });
  });

  it('should fail on a denied license or failed tests and not verify what cannot be checked', () => {
    expect(run('gate.foundation-provenance', root, applied([{ license: 'AGPL-3.0-only' }])).status).toBe('FAIL');
    expect(run('gate.foundation-provenance', root, applied([{ evidence: 'fail' }])).status).toBe('FAIL');
    for (const value of [{ evidence: 'stale' }, { inRegistry: false }, { license: 'MPL-2.0' }, { drift: [{ path: 'x', state: 'missing' }] }] as Array<Partial<Applied>>) {
      expect(run('gate.foundation-provenance', root, applied([value])).status, JSON.stringify(value)).toBe('NOT_VERIFIED');
    }
    expect(run('gate.foundation-provenance', root, applied([])).reason).toMatch(/applied no implementation/);
  });
});

describe('gate.license-compliance', () => {
  const lock = (packages: Record<string, unknown>) => JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'p' }, ...packages } });

  it('should pass when every shipped package is allowed, ignoring dev-only packages', () => {
    const root = writeTree({ 'package-lock.json': lock({ 'node_modules/a': { license: 'MIT' }, 'node_modules/b/node_modules/c': { license: '(MIT OR Apache-2.0)' }, 'node_modules/gpl-dev': { license: 'GPL-3.0-only', dev: true } }) });
    expect(run('gate.license-compliance', root)).toMatchObject({ status: 'PASS', reason: '2 shipped package(s) (npm 2 from package-lock.json), every license allowed by the policy' });
  });

  it('should fail on a denied license and ask a person about unknown ones', () => {
    const denied = writeTree({ 'package-lock.json': lock({ 'node_modules/a': { license: 'MIT' }, 'node_modules/copyleft': { license: 'AGPL-3.0-only' } }) });
    expect(run('gate.license-compliance', denied)).toMatchObject({ status: 'FAIL', reason: expect.stringContaining('copyleft (AGPL-3.0-only)') as unknown });
    const unknown = writeTree({ 'package-lock.json': lock({ 'node_modules/mystery': {} }) });
    expect(run('gate.license-compliance', unknown)).toMatchObject({ status: 'NOT_VERIFIED', reason: expect.stringContaining('mystery (no license field)') as unknown });
  });

  it('should not verify other ecosystems, lockfile v1, or a broken lockfile', () => {
    expect(run('gate.license-compliance', writeTree({ 'pom.xml': '<project/>' }))).toMatchObject({ status: 'NOT_VERIFIED', reason: expect.stringMatching(/pom\.xml not read: generate a CycloneDX SBOM \(cyclonedx-maven-plugin/) as unknown });
    expect(run('gate.license-compliance', writeTree({ 'README.md': '# x\n' })).reason).toBe('no lockfile, SBOM or virtualenv to read licenses from');
    expect(run('gate.license-compliance', writeTree({ 'package-lock.json': JSON.stringify({ lockfileVersion: 1, dependencies: {} }) })).reason).toMatch(/lockfile v1/);
    expect(run('gate.license-compliance', writeTree({ 'package-lock.json': '{' })).reason).toMatch(/does not parse/);
    const mixed = writeTree({ 'package-lock.json': lock({ 'node_modules/a': { license: 'MIT' } }), 'requirements.txt': 'flask\n' });
    expect(run('gate.license-compliance', mixed)).toMatchObject({ status: 'NOT_VERIFIED', reason: expect.stringContaining('requirements.txt not read: install the dependencies in .venv or venv') as unknown });
  });
});

describe('gate.license-compliance with SBOMs and virtualenvs', () => {
  const bom = (components: unknown[]) => JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.5', components });
  const maven = (name: string, license: unknown, extra: Record<string, unknown> = {}) => ({ group: 'org.example', name, version: '1.0', purl: `pkg:maven/org.example/${name}@1.0`, licenses: [license], ...extra });
  const meta = (name: string, lines: string[] = []) => [`Metadata-Version: 2.1`, `Name: ${name}`, 'Version: 1.0', ...lines, '', 'Long description'].join('\n');

  it('should read a Maven project from its CycloneDX SBOM, leaving out excluded components', () => {
    const root = writeTree({ 'pom.xml': '<project/>', 'target/bom.json': bom([maven('core', { license: { id: 'Apache-2.0' } }), maven('junit', { license: { id: 'EPL-2.0' } }, { scope: 'excluded' }), { ...maven('parent', { expression: 'MIT OR GPL-2.0-only' }), components: [maven('child', { license: { id: 'MIT' } })] }]) });
    expect(run('gate.license-compliance', root)).toMatchObject({ status: 'PASS', reason: '3 shipped package(s) (maven 3 from target/bom.json), every license allowed by the policy' });
    const denied = writeTree({ 'pom.xml': '<project/>', 'bom.json': bom([maven('gpl', { license: { id: 'GPL-3.0-only' } })]) });
    expect(run('gate.license-compliance', denied)).toMatchObject({ status: 'FAIL', reason: expect.stringContaining('maven org.example:gpl (GPL-3.0-only)') as unknown });
    const named = writeTree({ 'pom.xml': '<project/>', 'bom.json': bom([maven('odd', { license: { name: 'Some Custom License' } }), { name: 'bare', purl: 'pkg:maven/x/bare@1' }]) });
    expect(run('gate.license-compliance', named)).toMatchObject({ status: 'NOT_VERIFIED', reason: expect.stringMatching(/odd \(Some Custom License\).*bare \(no license field\)/) as unknown });
  });

  it('should not trust an SBOM older than its manifest, or one that is not CycloneDX', () => {
    const root = writeTree({ 'pom.xml': '<project/>', 'bom.json': bom([maven('core', { license: { id: 'MIT' } })]) });
    utimesSync(join(root, 'bom.json'), new Date(2020, 0, 1), new Date(2020, 0, 1));
    expect(run('gate.license-compliance', root)).toMatchObject({ status: 'NOT_VERIFIED', reason: expect.stringContaining('bom.json is older than pom.xml: regenerate it') as unknown });
    expect(run('gate.license-compliance', writeTree({ 'pom.xml': '<project/>', 'bom.json': '{"bomFormat":"SPDX"}' })).reason).toMatch(/bom\.json is not a CycloneDX JSON SBOM.*pom\.xml not read/);
  });

  it('should read the runtime closure of a Python project from its virtualenv', () => {
    const site = '.venv/lib/python3.12/site-packages';
    const root = writeTree({
      'pyproject.toml': '[project]\nname = "app"\ndependencies = [\n  "requests>=2",\n]\n\n[project.optional-dependencies]\ndev = ["pytest"]\n',
      [`${site}/requests-2.32.0.dist-info/METADATA`]: meta('requests', ['License: Apache 2.0', 'Requires-Dist: idna (<4,>=2.5)', "Requires-Dist: PySocks!=1.5.7,>=1.5.6 ; extra == 'socks'", "Requires-Dist: win-inet-pton ; sys_platform == 'win32'"]),
      [`${site}/idna-3.7.dist-info/METADATA`]: meta('idna', ['Classifier: License :: OSI Approved :: BSD License', 'License-Expression: BSD-3-Clause']),
      [`${site}/pytest-8.0.dist-info/METADATA`]: meta('pytest', ['License: GPL-3.0-only']),
    });
    expect(run('gate.license-compliance', root)).toMatchObject({ status: 'PASS', reason: `2 shipped package(s) (pypi 2 from ${site}), every license allowed by the policy` });
    const missing = writeTree({ 'requirements.txt': 'flask\n', [`${site}/other-1.0.dist-info/METADATA`]: meta('other', ['License: MIT']) });
    expect(run('gate.license-compliance', missing)).toMatchObject({ status: 'NOT_VERIFIED', reason: expect.stringContaining(`flask is not installed in ${site}`) as unknown });
  });
});

describe('foundation gates in a real run', () => {
  it('should check adopted standards and applied code through the app layer', async () => {
    const root = writeTree({ 'package.json': JSON.stringify({ name: 'p', devDependencies: { typescript: '^5.4.0' } }), 'tsconfig.json': '{}', 'src/index.ts': 'export const a = 1;\n', 'README.md': '# P\n' }, 'foundation-gates-');
    adoptStandards(root, ['std.documentation']);
    applyFoundation(root, planApply(root, 'impl.backend.ts.rbac'));
    writeFileSync(join(root, 'src/shared/authz/rbac.ts'), '// edited locally\n');
    const { report } = await runQualityGates({ root, gates: ['gate.foundation-standards', 'gate.foundation-provenance'] });
    const status = Object.fromEntries(report.records.map((record) => [record.gate, record]));
    expect(status['gate.foundation-standards']?.status).not.toBe('FAIL');
    expect(status['gate.foundation-provenance']).toMatchObject({ status: 'PASS', reason: expect.stringContaining('src/shared/authz/rbac.ts (impl.backend.ts.rbac) edited since apply') as unknown });
    expect(status['gate.foundation-provenance']?.evidence[0]?.artifact).toMatch(/gate\.foundation-provenance\.summary\.json$/);
  });
});
