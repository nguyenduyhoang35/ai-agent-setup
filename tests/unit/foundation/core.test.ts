import { describe, expect, it } from 'vitest';
import {
  checkCompatibility,
  classifyLicense,
  coerceVersion,
  detectArchitecture,
  foundationFacts,
  FoundationRegistry,
  licenseDecision,
  selectFoundations,
  TopicIndex,
  topicStem,
  upgradeAdvice,
  type EvidenceState,
  type FoundationEntry,
  type FoundationProjectFacts,
  type ImplementationEntry,
  type LoadedFoundation,
  type StandardEntry,
} from '../../../src/core/foundation';
import { detectProject } from '../../../src/core/project-detection';
import { compareVersions } from '../../../src/registry';
import { writeTree } from '../../helpers/fs-tree';

const base = {
  apiVersion: 'foundation.ai-agent-setup/v1' as const,
  version: '1.0.0',
  lifecycle: 'experimental' as const,
  owner: 'maintainers',
  tags: [] as string[],
  appliesTo: { languages: [] as string[], frameworks: [] as Array<{ name: string; versions: string }>, architectures: [] as StandardEntry['appliesTo']['architectures'], signals: [] as string[] },
  license: 'MIT',
  provenance: { origin: 'first-party' as const, source: 'here', author: 'us', confidence: 0.9 },
  dependencies: { runtime: [] as Array<{ name: string; version: string; license: string }>, dev: [] as Array<{ name: string; version: string; license: string }>, foundations: [] as string[] },
  security: { status: 'reviewed' as const },
  quality: { status: 'verified' as const },
  deprecation: null,
};

function standard(id: string, overrides: Partial<StandardEntry> = {}): StandardEntry {
  return { ...base, kind: 'Standard', id, name: id, description: `${id} standard text`, category: 'coding', body: 'body.md', rules: [], extends: [], precedence: 'project-first', checks: [], ...overrides };
}

function implementation(id: string, overrides: Partial<ImplementationEntry> = {}): ImplementationEntry {
  return { ...base, kind: 'Implementation', id, name: id, description: `${id} implementation`, category: 'backend', files: ['a.ts'], docs: 'README.md', example: 'example.ts', test: { toolchain: 'node', command: 'npx vitest run' }, target: 'src/x', ...overrides };
}

const load = (entries: FoundationEntry[]): LoadedFoundation[] => entries.map((entry) => ({ entry, file: `${entry.kind === 'Standard' ? 'standards' : 'source'}/${entry.id}.yaml`, dir: '/registry' }));
const facts = (overrides: Partial<FoundationProjectFacts> = {}): FoundationProjectFacts => ({ languages: ['typescript'], frameworks: [], versions: {}, architectures: [], signals: [], license: null, ...overrides });

describe('license policy', () => {
  it.each([
    ['MIT', 'permissive', 'allow'],
    ['(MIT AND Apache-2.0)', 'permissive', 'allow'],
    ['MIT OR GPL-3.0-only', 'permissive', 'allow'],
    ['MIT AND GPL-3.0-only', 'strong-copyleft', 'deny'],
    ['Apache-2.0 WITH LLVM-exception', 'permissive', 'allow'],
    ['MPL-2.0', 'weak-copyleft', 'review'],
    ['Elastic-2.0', 'source-available', 'deny'],
    ['BUSL-1.1', 'source-available', 'deny'],
    ['UNLICENSED', 'unknown', 'review'],
    ['', 'unknown', 'review'],
    ['SEE LICENSE IN LICENSE.txt', 'unknown', 'review'],
    ['Made-Up-1.0', 'unknown', 'review'],
  ])('%s should be %s → %s', (expression, licenseClass, decision) => {
    expect(classifyLicense(expression)).toBe(licenseClass);
    expect(licenseDecision(expression).decision).toBe(decision);
  });

  it('should treat a missing license as unknown', () => {
    expect(licenseDecision(null)).toMatchObject({ decision: 'review', reason: expect.stringContaining('no license') as unknown });
  });
});

describe('coerceVersion', () => {
  it.each([
    ['^18.3.1', '18.3.1'],
    ['~5.4', '5.4.0'],
    ['18', '18.0.0'],
    ['>=1.2 <2', '1.2.0'],
    ['latest', null],
    ['workspace:^1.0.0', null],
    ['git+https://example.test/x.git#v1.2.3', null],
    ['github:acme/lib#v2.0.0', null],
    ['acme/lib#v2.0.0', null],
    ['npm:other@1.2.3', null],
    [undefined, null],
  ])('%s → %s', (declared, expected) => {
    expect(coerceVersion(declared)).toBe(expected);
  });
});

describe('checkCompatibility', () => {
  const nest = implementation('impl.nest', { appliesTo: { ...base.appliesTo, languages: ['typescript'], frameworks: [{ name: 'nestjs', versions: '>=10.0.0 <11.0.0' }] } });

  it('should accept a framework in range and rank it above a generic entry', () => {
    const fit = checkCompatibility(nest, facts({ frameworks: ['nestjs'], versions: { nestjs: '10.3.0' } }));
    expect(fit).toMatchObject({ compatible: true, problems: [] });
    expect(fit.fit).toBeGreaterThan(checkCompatibility(implementation('impl.any'), facts()).fit);
  });

  it('should refuse another language, a missing framework and a version out of range', () => {
    expect(checkCompatibility(nest, facts({ languages: ['python'] })).problems.join()).toMatch(/needs typescript/);
    expect(checkCompatibility(nest, facts({ frameworks: ['express'] })).problems.join()).toMatch(/needs nestjs/);
    expect(checkCompatibility(nest, facts({ frameworks: ['nestjs'], versions: { nestjs: '9.4.0' } })).problems.join()).toMatch(/9\.4\.0 is outside/);
  });

  it('should leave an unpinned version unverified instead of refusing it', () => {
    const result = checkCompatibility(nest, facts({ frameworks: ['nestjs'], versions: { nestjs: null } }));
    expect(result.compatible).toBe(true);
    expect(result.unverified.join()).toMatch(/do not pin/);
  });

  it('should accept JavaScript entries in a TypeScript project but not the other way round', () => {
    const js = implementation('impl.js', { appliesTo: { ...base.appliesTo, languages: ['javascript'] } });
    expect(checkCompatibility(js, facts()).compatible).toBe(true);
    expect(checkCompatibility(implementation('impl.ts', { appliesTo: { ...base.appliesTo, languages: ['typescript'] } }), facts({ languages: ['javascript'] })).compatible).toBe(false);
  });

  it('should lower the fit for an architecture mismatch without refusing, and say when the layout shows none', () => {
    const clean = standard('std.clean', { appliesTo: { ...base.appliesTo, architectures: ['clean'] } });
    const layered = checkCompatibility(clean, facts({ architectures: [{ style: 'layered', confidence: 0.6, evidence: ['dirs'] }] }));
    const matching = checkCompatibility(clean, facts({ architectures: [{ style: 'clean', confidence: 0.75, evidence: ['dirs'] }] }));
    expect(layered.compatible).toBe(true);
    expect(layered.fit).toBeLessThan(matching.fit);
    expect(checkCompatibility(clean, facts()).unverified.join()).toMatch(/does not show a style/);
  });
});

describe('detectArchitecture and foundationFacts', () => {
  it('should find clean architecture, modules and a Next.js renderer with evidence', () => {
    const root = writeTree({ 'src/domain/a.ts': '', 'src/application/b.ts': '', 'src/infrastructure/c.ts': '', 'src/modules/orders/x.ts': '', 'src/modules/billing/y.ts': '' });
    const styles = detectArchitecture(root, { workspaces: [], frameworks: ['nextjs'] });
    expect(styles.map((style) => style.style)).toEqual(['clean', 'modular-monolith', 'ssr', 'ddd']);
    for (const style of styles) {
      expect(style.confidence).toBeLessThan(1);
      expect(style.evidence.length).toBeGreaterThan(0);
    }
  });

  it('should find layered Java under the package path and nothing in an empty project', () => {
    const java = writeTree({ 'src/main/java/com/acme/controller/A.java': '', 'src/main/java/com/acme/service/B.java': '', 'src/main/java/com/acme/repository/C.java': '' });
    expect(detectArchitecture(java, { workspaces: [], frameworks: [] }).map((style) => style.style)).toEqual(['layered']);
    expect(detectArchitecture(writeTree({ 'README.md': '' }), { workspaces: [], frameworks: [] })).toEqual([]);
  });

  it('should read versions and the license from npm, Maven and Python manifests', () => {
    const npm = writeTree({ 'package.json': JSON.stringify({ license: 'MIT', dependencies: { next: '^14.2.3', react: '18.3.1' }, devDependencies: { typescript: '~5.4.0' } }), 'tsconfig.json': '{}', 'src/a.ts': '' });
    const npmFacts = foundationFacts(npm, detectProject(npm));
    expect(npmFacts.versions).toMatchObject({ nextjs: '14.2.3', react: '18.3.1', typescript: '5.4.0' });
    expect(npmFacts.license).toBe('MIT');
    expect(npmFacts.frameworks).toEqual(expect.arrayContaining(['nextjs', 'react']));
    expect(npmFacts.frameworks).not.toContain('typescript');

    const pom = '<project><parent><artifactId>spring-boot-starter-parent</artifactId><version>3.5.7</version></parent><properties><java.version>17</java.version></properties><licenses><license><name>Apache-2.0</name></license></licenses></project>';
    const maven = writeTree({ 'pom.xml': pom, 'src/main/java/A.java': 'class A {}' });
    expect(foundationFacts(maven, detectProject(maven))).toMatchObject({ versions: { 'spring-boot': '3.5.7', java: '17.0.0' }, license: 'Apache-2.0' });

    const python = writeTree({ 'requirements.txt': 'djangorestframework==3.15\nflask-cors==4.0\nfastapi>=0.110\n', 'main.py': '' });
    const pythonFacts = foundationFacts(python, detectProject(python));
    expect(pythonFacts.versions.fastapi).toBe('0.110.0');
    // detectProject matches keywords as substrings and still lists django and flask; the manifest
    // reader must not attach another package's version to them.
    expect(pythonFacts.versions.django ?? null).toBeNull();
    expect(pythonFacts.versions.flask ?? null).toBeNull();
  });
});

describe('FoundationRegistry', () => {
  const security = standard('std.security', { tags: ['baseline'], description: 'Validate input and authorize every request' });
  const api = standard('std.api', { extends: ['std.security'], description: 'REST API conventions, pagination and errors' });
  const rbac = implementation('impl.rbac', { description: 'Role based access control policy for authorization', dependencies: { ...base.dependencies, foundations: ['std.security'] } });
  const oldRbac = implementation('impl.rbac-old', { lifecycle: 'deprecated', deprecation: { since: '2026-01-01', replacedBy: 'impl.rbac', reason: 'replaced' } });
  const registry = new FoundationRegistry(load([security, api, rbac, oldRbac]));

  it('should derive relations in both directions', () => {
    expect(registry.relations('std.security')).toEqual({ dependsOn: [], usedBy: ['impl.rbac'], extends: [], extendedBy: ['std.api'], replacedBy: null, replaces: [] });
    expect(registry.relations('impl.rbac')).toMatchObject({ dependsOn: ['std.security'], replaces: ['impl.rbac-old'] });
    expect(registry.relations('impl.rbac-old').replacedBy).toBe('impl.rbac');
  });

  it('should order a standard after those it extends and resolve dependencies first', () => {
    expect(registry.standardChain('std.api').map((entry) => entry.id)).toEqual(['std.security', 'std.api']);
    expect(registry.resolveDependencies('impl.rbac')).toEqual({ order: ['std.security', 'impl.rbac'], missing: [] });
    const broken = new FoundationRegistry(load([implementation('impl.x', { dependencies: { ...base.dependencies, foundations: ['std.gone'] } })]));
    expect(broken.resolveDependencies('impl.x')).toEqual({ order: ['impl.x'], missing: ['std.gone'] });
  });

  it('should search by text and filter by kind', () => {
    expect(registry.search('authorization policy')[0]?.id).toBe('impl.rbac');
    expect(registry.search('authorization policy', { kind: 'Standard' }).every((hit) => hit.kind === 'Standard')).toBe(true);
    expect(registry.list('Implementation').map((entry) => entry.id)).toEqual(['impl.rbac', 'impl.rbac-old']);
  });

  it('should report every semantic problem the schema cannot see', () => {
    const bad = new FoundationRegistry(
      load([
        standard('std.a', { extends: ['std.b'], rules: ['rule.missing'], checks: [
          { id: 'c', title: 'Some check', type: 'boundary', layers: { x: ['x/**'] }, allow: { x: ['y'] } },
          { id: 'c', title: 'Some check', type: 'forbidden-pattern', files: ['**'], pattern: '(' },
        ] }),
        standard('std.b', { extends: ['std.a'] }),
        implementation('impl.dup'),
        implementation('impl.dup'),
        implementation('impl.gpl', { license: 'GPL-3.0-only', dependencies: { runtime: [{ name: 'agpl-lib', version: '1', license: 'AGPL-3.0-only' }], dev: [{ name: 'mpl-lib', version: '1', license: 'MPL-2.0' }], foundations: ['std.none'] } }),
        implementation('impl.dep', { lifecycle: 'deprecated', deprecation: null }),
        implementation('impl.adapted', { provenance: { origin: 'adapted', source: 'elsewhere', author: 'them', confidence: 1 }, deprecation: { since: '2026', replacedBy: 'impl.none', reason: 'x' } }),
      ]),
    );
    const codes = bad.validate(new Set(['rule.known'])).map((diagnostic) => `${diagnostic.id}:${diagnostic.code}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        'std.a:E_REF',
        'std.a:E_CYCLE',
        'std.a:E_CHECK_ID',
        'std.a:E_CHECK_LAYER',
        'std.a:E_CHECK_PATTERN',
        'impl.dup:E_DUPLICATE_ID',
        'impl.gpl:E_LICENSE',
        'impl.gpl:E_DEPENDENCY_LICENSE',
        'impl.gpl:W_DEPENDENCY_LICENSE',
        'impl.gpl:E_REF',
        'impl.dep:E_DEPRECATION',
        'impl.adapted:E_DEPRECATION',
        'impl.adapted:E_REF',
        'impl.adapted:W_PROVENANCE',
      ]),
    );
    expect(registry.validate(new Set())).toEqual([]);
  });
});

describe('selectFoundations', () => {
  const rbac = implementation('impl.rbac', { description: 'Role based access control policy for authorization checks', tags: ['authorization'] });
  const gpl = implementation('impl.rbac-gpl', { description: 'Role based access control authorization (GPL)', license: 'GPL-3.0-only' });
  const java = implementation('impl.rbac-java', { description: 'Role based access control authorization in Java', appliesTo: { ...base.appliesTo, languages: ['java'] } });
  const risky = implementation('impl.rbac-risky', { description: 'Role based access control authorization with a known bug', security: { status: 'known-issues', notes: 'CVE-0000' } });
  const baseline = standard('std.docs', { tags: ['baseline'], description: 'Readme and decision records' });
  const unrelated = standard('std.ui', { description: 'Colour tokens and typography' });
  const registry = new FoundationRegistry(load([rbac, gpl, java, risky, baseline, unrelated]));
  const evidence = (states: Record<string, EvidenceState>) => (id: string) => states[id] ?? 'not-applicable';

  it('should recommend the compatible, licensed, tested entry and explain every rejection', () => {
    const selection = selectFoundations(registry, 'add role based authorization', facts(), { evidence: evidence({ 'impl.rbac': 'pass', 'impl.rbac-gpl': 'pass', 'impl.rbac-java': 'pass', 'impl.rbac-risky': 'pass' }) });
    expect(selection.recommended.map((candidate) => candidate.id)).toEqual(['impl.rbac']);
    expect(selection.recommended[0]?.reasons.join()).toMatch(/tests passed/);
    const reasons = Object.fromEntries(selection.rejected.map((candidate) => [candidate.id, candidate.rejections.join(' | ')]));
    expect(reasons['impl.rbac-gpl']).toMatch(/strong copyleft/);
    expect(reasons['impl.rbac-java']).toMatch(/needs java/);
    expect(reasons['impl.rbac-risky']).toMatch(/known security issues/);
    expect(selection.standards.map((candidate) => candidate.id)).toEqual(['std.docs']);
  });

  it('should refuse an implementation without passing evidence unless asked, and then flag it', () => {
    for (const state of ['missing', 'stale', 'not-verified'] as const) {
      const strict = selectFoundations(registry, 'role based authorization', facts(), { evidence: evidence({ 'impl.rbac': state }) });
      expect(strict.recommended).toEqual([]);
      expect(strict.rejected.find((candidate) => candidate.id === 'impl.rbac')?.rejections.join()).toMatch(new RegExp(`no passing test evidence.*${state}`));
      const loose = selectFoundations(registry, 'role based authorization', facts(), { evidence: evidence({ 'impl.rbac': state }), allowUnverified: true });
      expect(loose.recommended[0]?.cautions.join()).toMatch(/not verified/);
    }
    const failed = selectFoundations(registry, 'role based authorization', facts(), { evidence: evidence({ 'impl.rbac': 'fail' }), allowUnverified: true });
    expect(failed.recommended).toEqual([]);
  });

  it('should offer no code for a task that does not name its topic, however close the text match', () => {
    const selection = selectFoundations(registry, 'change the footer text of the invoice PDF', facts(), { evidence: evidence({ 'impl.rbac': 'pass' }) });
    expect(selection.recommended).toEqual([]);
    expect(selection.rejected).toEqual([]);
    expect(selection.standards.map((candidate) => candidate.id)).toContain('std.docs');
  });

  it('should say which topic words chose the code', () => {
    const selection = selectFoundations(registry, 'add role based authorization', facts(), { evidence: evidence({ 'impl.rbac': 'pass' }) });
    expect(selection.recommended[0]?.reasons.join()).toMatch(/names its topic \(role, based, author/);
    expect(selectFoundations(registry, 'add role based authorization', facts(), { evidence: evidence({ 'impl.rbac': 'pass' }), minTopicMatches: 4 }).recommended).toEqual([]);
  });

  it('should keep only the kinds asked for', () => {
    const selection = selectFoundations(registry, 'role based authorization', facts(), { evidence: evidence({ 'impl.rbac': 'pass' }), kinds: ['Standard'] });
    expect(selection.recommended).toEqual([]);
    expect(selection.standards.length).toBe(1);
  });
});

describe('upgradeAdvice', () => {
  it('should say upgrade, replace, remove or none', () => {
    const registry = new FoundationRegistry(load([implementation('impl.a', { version: '1.2.0' }), implementation('impl.b', { lifecycle: 'deprecated', deprecation: { since: '2026', replacedBy: 'impl.a', reason: 'merged' } }), implementation('impl.c')]));
    const advice = upgradeAdvice(registry, [{ id: 'impl.a', version: '1.0.0' }, { id: 'impl.b', version: '1.0.0' }, { id: 'impl.gone', version: '1.0.0' }, { id: 'impl.c', version: '1.0.0' }], compareVersions);
    expect(advice.map((item) => item.action)).toEqual(['upgrade', 'replace', 'remove', 'none']);
    expect(advice[1]?.reason).toMatch(/replacement impl\.a/);
  });
});

describe('TopicIndex', () => {
  const logger = implementation('impl.logger', { name: 'Structured JSON logger (TypeScript)', description: 'JSON-lines logger for the API backend with redaction of passwords', tags: ['logging', 'redaction'], appliesTo: { ...base.appliesTo, languages: ['typescript'] } });
  const index = new TopicIndex([logger]);

  it('should fold plurals and long word forms to one stem', () => {
    expect(topicStem('errors')).toBe(topicStem('error'));
    expect(topicStem('paginate')).toBe(topicStem('pagination'));
    expect(topicStem('access')).toBe('access');
  });

  it('should match topic words and ignore function, layer and stack words', () => {
    expect(index.matches('impl.logger', 'hide passwords in the logs')).toEqual(['passwords']);
    expect(index.isAbout('impl.logger', 'redact passwords')).toBe(true);
    expect(index.isAbout('impl.logger', 'add the API backend for TypeScript')).toBe(false);
    expect(index.isAbout('impl.unknown', 'logging')).toBe(false);
  });
});
