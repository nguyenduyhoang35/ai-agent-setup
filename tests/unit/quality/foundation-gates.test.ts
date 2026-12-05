import { writeFileSync } from 'node:fs';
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
    expect(run('gate.license-compliance', root)).toMatchObject({ status: 'PASS', reason: '2 shipped npm package(s), every license allowed by the policy' });
  });

  it('should fail on a denied license and ask a person about unknown ones', () => {
    const denied = writeTree({ 'package-lock.json': lock({ 'node_modules/a': { license: 'MIT' }, 'node_modules/copyleft': { license: 'AGPL-3.0-only' } }) });
    expect(run('gate.license-compliance', denied)).toMatchObject({ status: 'FAIL', reason: expect.stringContaining('copyleft (AGPL-3.0-only)') as unknown });
    const unknown = writeTree({ 'package-lock.json': lock({ 'node_modules/mystery': {} }) });
    expect(run('gate.license-compliance', unknown)).toMatchObject({ status: 'NOT_VERIFIED', reason: expect.stringContaining('mystery (no license field)') as unknown });
  });

  it('should not verify other ecosystems, lockfile v1, or a broken lockfile', () => {
    expect(run('gate.license-compliance', writeTree({ 'pom.xml': '<project/>' })).reason).toMatch(/pom\.xml need a license tool/);
    expect(run('gate.license-compliance', writeTree({ 'package-lock.json': JSON.stringify({ lockfileVersion: 1, dependencies: {} }) })).reason).toMatch(/lockfile v1/);
    expect(run('gate.license-compliance', writeTree({ 'package-lock.json': '{' })).reason).toMatch(/does not parse/);
    const mixed = writeTree({ 'package-lock.json': lock({ 'node_modules/a': { license: 'MIT' } }), 'requirements.txt': 'flask\n' });
    expect(run('gate.license-compliance', mixed)).toMatchObject({ status: 'NOT_VERIFIED', reason: expect.stringContaining('not read: requirements.txt') as unknown });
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
