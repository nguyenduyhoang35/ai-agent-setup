import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeSpec,
  applyChange,
  buildContextPackage,
  checkpoint,
  classifyRequirement,
  contextDigest,
  contradictions,
  draftChange,
  draftConstitution,
  emptyState,
  lockSpec,
  parseChange,
  parseConstitution,
  parseSpec,
  planWork,
  readLockJson,
  rebaseState,
  renderSpec,
  resumePoint,
  reviewChange,
  roleOfTask,
  selectRoles,
  type LockContext,
  type SpecLock,
  agentFileState,
  bodyDigest,
  bodyOf,
} from '../../src/core/spec';
import { agentFiles } from '../../src/adapters/common/spec-agent-files';
import { contractProblem } from '../../src/quality';
import { SchemaValidator } from '../../src/registry/schema-validator';
import { REPO_ROOT } from '../helpers/v1-cli';

const CONTEXT: LockContext = {
  gates: new Set(['gate.unit-tests', 'gate.build', 'gate.no-regression', 'gate.design-system', 'gate.design-render']),
  agents: new Set(['agent.backend', 'agent.frontend', 'agent.reviewer']),
};
const NOW = new Date('2026-12-04T10:00:00Z');

const SPEC = `# Spec invoice-export: Accountants export invoices as CSV

## Request

Accountants export the invoices of a month as a CSV file from the invoices screen.

## Requirements

- FR-001: An accountant exports the invoices of one month as CSV from the invoices screen.
  - SC-001: Given 3 invoices in March, when the accountant exports March, then the CSV has 3 rows. Test: \`exports one row per invoice\`
  - SC-002: Given a user without the accountant role, when they export, then the request is denied with 403. Test: \`denies export without role\`
  - Screens: invoices
  - States: loading, empty, error
  - Roles: accountant
- NFR-001: The export of 10000 invoices completes within 5 seconds at p95.
  - SC-003: Given 10000 invoices, when exported, then p95 latency is under 5 seconds. Test: \`exports 10000 invoices within 5 seconds\`

## Scope

- CSV export of one month.

## Assumptions

- A-001: Invoices are stored in UTC.
  - Confirmed: finance lead, 2026-12-01

## Decisions

- D-001: Stream the CSV instead of building it in memory.
  - ADR: docs/adr/0042-stream-csv.md

## Risks

- R-001: A large export can exhaust memory.
  - Mitigation: stream rows.
  - Rollback: disable the export button with the feature flag.

## Contracts

- C-001: openapi contracts/invoices.yaml

## Tasks

- T-001: Add the export endpoint.
  - Covers: FR-001, NFR-001
  - After: none
  - Files: src/api/invoices.ts
  - Gates: gate.unit-tests
  - Agent: agent.backend
  - Effort: M
  - Risk: R-001
- T-002: Add the export button on the invoices screen.
  - Covers: SC-001
  - After: T-001
  - Files: src/pages/invoices.tsx
  - Gates: gate.unit-tests, gate.design-system
  - Agent: agent.frontend
  - Effort: S
- T-003: Review the change.
  - Covers: SC-002
  - After: T-001, T-002
  - Files: none
  - Gates: gate.build
  - Effort: S

## Out of scope

- PDF export.
`;

const lockOf = (text = SPEC): SpecLock => {
  const { lock, problems } = lockSpec(parseSpec(text).spec, text, CONTEXT, NOW);
  expect(problems.filter((problem) => problem.severity === 'error')).toEqual([]);
  return lock!;
};

describe('Spec intelligence: parse v2 sections', () => {
  it('should read NFRs, UI facets, assumptions, decisions, risks, contracts and task effort, risk and rollback', () => {
    const { spec, problems } = parseSpec(SPEC);

    expect(problems).toEqual([]);
    expect(spec.requirements.map((requirement) => [requirement.id, requirement.kind ?? 'functional'])).toEqual([
      ['FR-001', 'functional'],
      ['NFR-001', 'non-functional'],
    ]);
    expect(spec.requirements[0]!.ui).toEqual({ screens: ['invoices'], states: ['loading', 'empty', 'error'], roles: ['accountant'] });
    expect(spec.assumptions).toEqual([{ id: 'A-001', text: 'Invoices are stored in UTC.', confirmed: 'finance lead, 2026-12-01' }]);
    expect(spec.decisions).toEqual([{ id: 'D-001', text: 'Stream the CSV instead of building it in memory.', adr: 'docs/adr/0042-stream-csv.md' }]);
    expect(spec.risks).toEqual([{ id: 'R-001', text: 'A large export can exhaust memory.', mitigation: 'stream rows.', rollback: 'disable the export button with the feature flag.' }]);
    expect(spec.contracts).toEqual([{ id: 'C-001', kind: 'openapi', path: 'contracts/invoices.yaml' }]);
    expect(spec.tasks[0]).toMatchObject({ effort: 'M', risk: ['R-001'] });
  });

  it('should render a spec that parses back to the same spec', () => {
    const { spec } = parseSpec(SPEC);

    expect(parseSpec(renderSpec(spec)).spec).toEqual(spec);
  });

  it('should refuse an unknown risk and an unsafe contract path', () => {
    const text = SPEC.replace('  - Risk: R-001', '  - Risk: R-009').replace('contracts/invoices.yaml', '../secrets.yaml');
    const codes = lockSpec(parseSpec(text).spec, text, CONTEXT, NOW).problems.map((problem) => problem.code);

    expect(codes).toContain('E_SPEC_UNKNOWN_REF');
    expect(codes).toContain('E_SPEC_PATH');
  });
});

describe('Spec intelligence: lock v2 and v1 compatibility', () => {
  it('should write spec-lock/v2 with the new sections and extras', () => {
    const { spec } = parseSpec(SPEC);
    const { lock } = lockSpec(spec, SPEC, CONTEXT, NOW, null, { constitutionSha256: 'a'.repeat(64), roles: ['backend'] });

    expect(lock).toMatchObject({ schemaVersion: 'spec-lock/v2', constitutionSha256: 'a'.repeat(64), roles: ['backend'], contracts: [{ id: 'C-001' }] });
  });

  it('should still read a spec-lock/v1 written by the previous release', () => {
    const v1 = { ...lockOf(), schemaVersion: 'spec-lock/v1' };
    for (const key of ['scope', 'assumptions', 'decisions', 'risks', 'contracts']) delete (v1 as Record<string, unknown>)[key];

    expect(readLockJson(v1, 'invoice-export')).toMatchObject({ schemaVersion: 'spec-lock/v1', id: 'invoice-export' });
    expect(readLockJson({ ...v1, schemaVersion: 'spec-lock/v9' }, 'invoice-export')).toBeNull();
    expect(readLockJson({ ...v1, id: 'other' }, 'invoice-export')).toBeNull();
  });
});

describe('Spec intelligence: analysis', () => {
  it('should score a complete spec as ready and list every check', () => {
    const analysis = analyzeSpec(parseSpec(SPEC).spec);

    expect(analysis.readiness).toBe('ready');
    expect(analysis.score).toBeGreaterThanOrEqual(80);
    expect(analysis.checks.find((check) => check.id === 'assumptions')!.ok).toBe(true);
  });

  it('should mark a spec with errors as not ready whatever its score', () => {
    expect(analyzeSpec(parseSpec(SPEC).spec, [{ severity: 'error', code: 'E_X', at: 'x', message: 'x' }]).readiness).toBe('not-ready');
  });

  it('should count an unconfirmed assumption as open', () => {
    const analysis = analyzeSpec(parseSpec(SPEC.replace('  - Confirmed: finance lead, 2026-12-01\n', '')).spec);

    expect(analysis.checks.find((check) => check.id === 'assumptions')).toMatchObject({ ok: false });
    expect(analysis.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'W_SPEC_ASSUMPTION_OPEN', at: 'A-001' })]));
  });

  it('should ask for a contract when an endpoint is built and no contract is named', () => {
    const withContract = analyzeSpec(parseSpec(SPEC).spec).findings.map((finding) => finding.code);
    const without = analyzeSpec(parseSpec(SPEC.replace('## Contracts\n\n- C-001: openapi contracts/invoices.yaml\n\n', '')).spec).findings;

    expect(withContract).not.toContain('W_SPEC_NO_CONTRACT');
    expect(without).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'W_SPEC_NO_CONTRACT', at: 'T-001' })]));
  });

  it('should find a negated requirement, a conflicting number and a requirement that is out of scope', () => {
    const text = SPEC.replace(
      '- NFR-001:',
      '- FR-002: An accountant does not export the invoices of one month as CSV from the invoices screen.\n  - SC-009: Given x, when y, then z. Test: `t`\n- NFR-001:',
    ).replace('- PDF export.', '- PDF export.\n- An accountant exports the invoices of one month as CSV from the invoices screen.');
    const found = contradictions(parseSpec(text).spec).map((problem) => problem.code);

    expect(found.filter((code) => code === 'W_SPEC_CONTRADICTION').length).toBeGreaterThanOrEqual(2);
  });

  it('should flag an NFR written as FR, vague wording and a UI task without a design gate', () => {
    const text = SPEC.replace('- NFR-001: The export of 10000', '- FR-002: The export of 10000')
      .replace('An accountant exports the invoices', 'An accountant quickly exports the invoices')
      .replace('  - Gates: gate.unit-tests, gate.design-system', '  - Gates: gate.unit-tests');
    const codes = analyzeSpec(parseSpec(text).spec).findings.map((finding) => finding.code);

    expect(classifyRequirement(parseSpec(text).spec.requirements[1]!)).toMatchObject({ kind: 'non-functional', category: 'performance' });
    expect(codes).toEqual(expect.arrayContaining(['W_SPEC_KIND', 'W_SPEC_VAGUE', 'W_SPEC_UI_NO_DESIGN_GATE']));
  });

  it('should ask for a rollback on a risky task', () => {
    const text = SPEC.replace('- T-003: Review the change.', '- T-003: Add a database migration for the export log.').replace('  - Files: none', '  - Files: migrations/0007_export_log.sql');
    const codes = analyzeSpec(parseSpec(text).spec).findings.map((finding) => finding.code);

    expect(codes).toContain('W_SPEC_NO_ROLLBACK');
  });
});

describe('Spec intelligence: work plan', () => {
  it('should build packages per requirement, waves and an effort-weighted critical path', () => {
    const plan = planWork(parseSpec(SPEC).spec);

    expect(plan.waves).toEqual([['T-001'], ['T-002'], ['T-003']]);
    expect(plan.criticalPath).toEqual({ tasks: ['T-001', 'T-002', 'T-003'], length: 4, weighted: true });
    expect(plan.packages.map((item) => item.id)).toEqual(expect.arrayContaining(['WP-FR-001', 'WP-NFR-001']));
    expect(plan.cycle).toEqual([]);
  });

  it('should count tasks, not invent effort, when an effort is missing', () => {
    const plan = planWork(parseSpec(SPEC.replace('  - Effort: M\n', '')).spec);

    expect(plan.criticalPath).toMatchObject({ length: 3, weighted: false });
  });
});

describe('Spec intelligence: roles', () => {
  it('should select roles with the reason for each and map them to catalog agents', () => {
    const { roles } = selectRoles(parseSpec(SPEC).spec);
    const ids = roles.map((selection) => selection.role.id);

    expect(ids).toEqual(expect.arrayContaining(['ux', 'security', 'backend', 'frontend']));
    expect(roles.every((selection) => selection.reasons.length > 0 && selection.role.agent.startsWith('agent.'))).toBe(true);
  });

  it('should give a UI task to the frontend role and an API task to the backend role', () => {
    const { spec } = parseSpec(SPEC);

    expect(roleOfTask(spec.tasks[0]!)?.id).toBe('backend');
    expect(roleOfTask(spec.tasks[1]!)?.id).toBe('frontend');
  });
});

describe('Spec intelligence: constitution', () => {
  it('should draft a constitution that parses without problems', () => {
    const { constitution, problems } = parseConstitution(draftConstitution('shop', { languages: ['typescript'], testRunners: ['vitest'], ui: true }));

    expect(problems).toEqual([]);
    expect(constitution.project).toBe('shop');
    expect(constitution.principles.filter((principle) => principle.level === 'MUST').length).toBeGreaterThanOrEqual(4);
  });

  it('should report a malformed principle and a duplicate id', () => {
    const codes = parseConstitution('# Constitution: x\n\n- P-001 [MUST]: a\n- P-001 [SHOULD]: b\n- P-2: c\n').problems.map((problem) => problem.code);

    expect(codes).toEqual(['E_CONSTITUTION_LINE', 'E_SPEC_DUPLICATE']);
  });
});

const CHANGE = `# Change add-pdf: Export invoices as PDF too
Spec: invoice-export

## Why

Auditors ask for PDF.

## Current behavior

FR-001 exports CSV only.

## Proposed behavior

The accountant chooses CSV or PDF.

## ADDED Requirements

- FR-002: An accountant exports the invoices of one month as PDF.
  - SC-004: Given 3 invoices, when exported as PDF, then the PDF lists 3 invoices. Test: \`exports a pdf\`

## MODIFIED Requirements

- FR-001: An accountant exports the invoices of one month as CSV or PDF from the invoices screen.
  - SC-001: Given 3 invoices in March, when the accountant exports March, then the CSV has 3 rows. Test: \`exports one row per invoice\`
  - SC-002: Given a user without the accountant role, when they export, then the request is denied with 403. Test: \`denies export without role\`

## REMOVED Requirements

(none)

## Affected components

- src/api/invoices.ts

## Compatibility

Compatible: the CSV export is unchanged.

## Migration

(none)

## Test plan

New PDF test; the CSV tests must still pass.

## Tasks

- T-101: Add the PDF renderer.
  - Covers: FR-002
  - After: none
  - Files: src/api/pdf.ts
  - Gates: gate.unit-tests
- T-102: Keep the CSV tests green.
  - Covers: SC-001
  - After: T-101
  - Files: none
  - Gates: gate.no-regression

## Out of scope

- Excel.
`;

describe('Spec intelligence: change-driven', () => {
  const base = parseSpec(SPEC).spec;

  it('should read the deltas and pass review against the living spec', () => {
    const { change, problems } = parseChange(CHANGE);

    expect(problems).toEqual([]);
    expect([change.added.map((item) => item.id), change.modified.map((item) => item.id), change.removed]).toEqual([['FR-002'], ['FR-001'], []]);
    expect(reviewChange(change, base, CONTEXT).filter((problem) => problem.severity === 'error')).toEqual([]);
  });

  it('should refuse an ADDED id that exists, a MODIFIED id that does not, and a reused task id', () => {
    const text = CHANGE.replace('- FR-002: An accountant exports', '- FR-001: An accountant exports').replace('- FR-001: An accountant exports the invoices of one month as CSV or PDF', '- FR-007: x').replace('- T-101:', '- T-001:').replace('Covers: FR-002', 'Covers: FR-001');
    const codes = reviewChange(parseChange(text).change, base, CONTEXT).map((problem) => problem.code);

    expect(codes).toEqual(expect.arrayContaining(['E_CHANGE_ADDED_EXISTS', 'E_CHANGE_UNKNOWN', 'E_CHANGE_TASK_EXISTS']));
  });

  it('should require compatibility and migration for a removal, and a regression gate for a refactor', () => {
    const removal = CHANGE.replace('## REMOVED Requirements\n\n(none)', '## REMOVED Requirements\n\n- NFR-001: no longer measured').replace('Compatible: the CSV export is unchanged.', '');
    const refactor = `# Change tidy: Tidy the exporter\nSpec: invoice-export\n\n## Why\n\nReadability.\n\n## Current behavior\n\nFR-001 as specified.\n\n## Proposed behavior\n\nUnchanged.\n\n## Test plan\n\nExisting tests.\n\n## Tasks\n\n- T-201: Split the exporter.\n  - Covers: FR-001\n  - After: none\n  - Files: src/api/invoices.ts\n  - Gates: gate.unit-tests\n`;

    expect(reviewChange(parseChange(removal).change, base, CONTEXT).map((problem) => problem.code)).toEqual(expect.arrayContaining(['E_CHANGE_COMPATIBILITY', 'E_CHANGE_MIGRATION']));
    expect(reviewChange(parseChange(refactor).change, base, CONTEXT).filter((problem) => problem.severity === 'error')).toEqual([]);
    expect(reviewChange(parseChange(refactor.replace('gate.unit-tests', 'gate.build')).change, base, CONTEXT).map((problem) => problem.code)).toContain('E_CHANGE_REGRESSION_GATE');
  });

  it('should apply the deltas into the living spec', () => {
    const merged = applyChange(base, parseChange(CHANGE).change);

    expect(merged.requirements.map((item) => item.id)).toEqual(['FR-001', 'NFR-001', 'FR-002']);
    expect(merged.requirements[0]!.text).toContain('CSV or PDF');
    expect(merged.tasks.map((task) => task.id)).toEqual(['T-001', 'T-002', 'T-003', 'T-101', 'T-102']);
    expect(lockSpec(merged, renderSpec(merged), CONTEXT, NOW).problems.filter((problem) => problem.severity === 'error')).toEqual([]);
  });

  it('should draft a change that parses', () => {
    const { change, problems } = parseChange(draftChange('add-pdf', 'invoice-export', 'Export PDF', 'Auditors ask for PDF.', base, ['src/api/invoices.ts']));

    expect(problems).toEqual([]);
    expect(change).toMatchObject({ id: 'add-pdf', spec: 'invoice-export', why: 'Auditors ask for PDF.', affected: ['src/api/invoices.ts'] });
  });
});

describe('Spec intelligence: context packages and checkpoints', () => {
  const files = [{ path: 'src/api/invoices.ts', bytes: 120, sha256: 'b'.repeat(64) }];

  it('should hold the task, its requirements and scenarios, and record the input digest', () => {
    const lock = lockOf();
    const context = buildContextPackage(lock, 'T-001', { constitution: null, constitutionSha256: null, files });

    expect(context.items.map((item) => `${item.kind}:${item.id}`)).toEqual(expect.arrayContaining(['task:T-001', 'requirement:FR-001', 'scenario:SC-001', 'requirement:NFR-001', 'risk:R-001', 'decision:D-001']));
    expect(context.agent).toBe('agent.backend');
    expect(context.inputsSha256).toBe(contextDigest(lock, null, files));
    expect(contextDigest(lock, null, [{ ...files[0]!, sha256: 'c'.repeat(64) }])).not.toBe(context.inputsSha256);
  });

  it('should drop low-priority items to fit the budget and never drop the task or its scenarios', () => {
    const context = buildContextPackage(lockOf(), 'T-001', { constitution: null, constitutionSha256: null, files, budgetBytes: 600 });

    expect(context.dropped.length).toBeGreaterThan(0);
    expect(context.items.map((item) => item.kind)).toEqual(expect.arrayContaining(['task', 'scenario']));
  });

  it('should carry files linked by imports, drop them first, and keep old digests when there are none', () => {
    const lock = lockOf();
    const related = [{ path: 'src/api/client.ts', relation: 'dependent' as const }, { path: 'src/db/invoices.ts', relation: 'dependency' as const }];
    const context = buildContextPackage(lock, 'T-001', { constitution: null, constitutionSha256: null, files, related });
    expect(context.items.filter((item) => item.kind === 'related')).toEqual([
      { kind: 'related', id: 'src/api/client.ts', text: 'imports a file of this task' },
      { kind: 'related', id: 'src/db/invoices.ts', text: 'imported by a file of this task' },
    ]);
    expect(context.inputsSha256).toBe(contextDigest(lock, null, files, [], related));
    expect(contextDigest(lock, null, files, [], [])).toBe(contextDigest(lock, null, files));
    expect(contextDigest(lock, null, files, [], related.slice(1))).not.toBe(context.inputsSha256);
    const tight = buildContextPackage(lock, 'T-001', { constitution: null, constitutionSha256: null, files, related, budgetBytes: context.bytes - 1 });
    expect(tight.dropped[0]).toEqual({ kind: 'related', id: 'src/db/invoices.ts' });
  });

  it('should match its schema when memory and related items were dropped', () => {
    const memory = [{ id: 'M-001', version: 1, text: 'Keep invoice totals in minor units.' }];
    const related = [{ path: 'src/api/client.ts', relation: 'dependent' as const }];
    const full = buildContextPackage(lockOf(), 'T-001', { constitution: null, constitutionSha256: null, files, memory, related });
    const tight = buildContextPackage(lockOf(), 'T-001', { constitution: null, constitutionSha256: null, files, memory, related, budgetBytes: 900 });
    expect(tight.dropped.map((item) => item.kind)).toEqual(expect.arrayContaining(['related', 'memory']));
    const validator = new SchemaValidator(join(REPO_ROOT, 'catalog', 'schemas'));
    for (const context of [full, tight]) expect(validator.validate('urn:ai-agent-setup:contracts:v1:spec-context', context)).toEqual({ valid: true, errors: [] });
  });

  it('should resume at the next ready task and hold back tasks behind a blocked one', () => {
    const lock = lockOf();
    let state = emptyState(lock);
    state = checkpoint(state, 'T-001', { state: 'done', now: NOW });

    expect(resumePoint(lock, state)).toMatchObject({ next: ['T-002'], done: ['T-001'], waiting: [] });
    state = checkpoint(state, 'T-002', { state: 'blocked', note: 'design not approved', now: NOW });
    expect(resumePoint(lock, state)).toMatchObject({ next: [], blocked: [{ task: 'T-002', note: 'design not approved' }], waiting: ['T-003'] });
    expect(() => checkpoint(state, 'T-003', { state: 'deferred', now: NOW })).toThrow(/reason/);
    expect(() => checkpoint(state, 'T-404', { state: 'done', now: NOW })).toThrow(/no task/);
  });

  it('should carry task states over a re-lock and drop removed tasks', () => {
    const lock = lockOf();
    const state = checkpoint(emptyState(lock), 'T-001', { state: 'done', now: NOW });
    const relocked = { ...lock, specSha256: 'd'.repeat(64), tasks: lock.tasks.filter((task) => task.id !== 'T-003') };
    const rebased = rebaseState(state, relocked);

    expect(Object.keys(rebased.tasks)).toEqual(['T-001', 'T-002']);
    expect(rebased.tasks['T-001']!.state).toBe('done');
    expect(rebased.log.at(-1)!.text).toMatch(/re-locked/);
  });
});

describe('Spec intelligence: contract files', () => {
  it('should accept an OpenAPI document and a JSON Schema, and name what is wrong otherwise', () => {
    expect(contractProblem('openapi', 'api.yaml', 'openapi: 3.1.0\npaths: {}\n')).toBeNull();
    expect(contractProblem('openapi', 'api.yaml', 'title: x\n')).toMatch(/no "openapi"/);
    expect(contractProblem('json-schema', 's.json', '{"type":"object","properties":{"a":{"type":"string"}}}')).toBeNull();
    expect(contractProblem('json-schema', 's.json', '{"type":"nope"}')).toMatch(/does not parse/);
    expect(contractProblem('graphql', 's.graphql', 'type Query { a: String }')).toBeNull();
    expect(contractProblem('proto', 's.proto', 'nothing here')).toMatch(/no protobuf/);
  });
});

describe('Spec intelligence: agent instructions', () => {
  it('should give every host the same body and tell generated, edited and foreign files apart', () => {
    const files = agentFiles();
    const [claude, codex, cursor, windsurf] = files.map((file) => file.content);

    expect(files.map((file) => file.host)).toEqual(['claude-code', 'codex', 'cursor', 'windsurf']);
    expect(new Set(files.map((file) => bodyDigest(bodyOf(file.content)!)))).toEqual(new Set([bodyDigest()]));
    expect(claude).toBe(codex);
    expect([agentFileState(cursor!), agentFileState(windsurf!), agentFileState(null), agentFileState('# mine\n')]).toEqual(['current', 'current', 'missing', 'unmanaged']);
    expect(agentFileState(`${cursor!}\nextra\n`)).toBe('edited');
    expect(agentFileState(agentFiles('# older body\n')[0]!.content)).toBe('outdated');
  });
});
