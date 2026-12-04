import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020';
import { parse as parseYaml } from 'yaml';
import { analyzeSpec, parseChange, parseSpec, readLockJson, reviewChange, specDigest, type ChangeDoc, type LockContext, type SpecLock, type SpecState, type SpecTask } from '../core/spec';
import { isRefusal, listProjectDirectory, readProjectFile } from '../shared/project-fs';
import type { EvidenceSink, GateEvidenceItem, GateOutcome } from './engine';
import { GATES, type GateDefinition } from './gates';
import { LOCK_COPIES_DIR, SPECS_DIR } from './spec-design-gates';

/**
 * Gates over the spec itself (ADR-018 addendum): quality of the locked specs, the contract files they
 * name, the state of their tasks, and the active change proposals. They read files only, run no command,
 * and are opt-in: no profile requires them.
 */
export const SPEC_GATE_IDS = ['gate.spec-quality', 'gate.spec-contracts', 'gate.spec-tasks', 'gate.spec-change'] as const;
export type SpecGateId = (typeof SPEC_GATE_IDS)[number];
export const isSpecGate = (id: string): id is SpecGateId => (SPEC_GATE_IDS as readonly string[]).includes(id);

/** Change locks written by `spec change apply`, where a sandboxed agent cannot write. */
export const CHANGE_LOCK_COPIES_DIR = '.ai-agent-setup/spec-change-locks';
/** Task checkpoints (`spec checkpoint`): claims of progress, never a PASS by themselves. */
export const SPEC_STATE_DIR = '.ai-agent-setup/spec-state';
export const DEFAULT_SPEC_QUALITY = 80;

export interface SpecGatesContext {
  root: string;
  evidence: EvidenceSink;
}

/** Gates are checked against the registry; agents were checked against the catalog when the change was applied. */
const gateContext = (tasks: SpecTask[]): LockContext => ({ gates: new Set(GATES.map((gate) => gate.id)), agents: new Set(tasks.flatMap((task) => (task.agent ? [task.agent] : []))) });

export interface LockedSpec {
  id: string;
  lock: SpecLock;
  text: string | null;
  /** Why the project lock cannot be trusted (missing, or different from the authority copy). */
  mismatch: string | null;
}

export interface ActiveChange {
  spec: string;
  id: string;
  dir: string;
  text: string;
}

const LISTED = 10;
const list = (items: string[]) => `${items.slice(0, LISTED).join('; ')}${items.length > LISTED ? `; … ${items.length - LISTED} more` : ''}`;
const result = (status: GateOutcome['status'], reason: string | null, command: string, evidence: GateEvidenceItem[], checksum: string | null = null): GateOutcome => ({ status, reason, command, exitCode: null, evidence, checksum });

function listing(root: string, dir: string): string[] {
  try {
    return listProjectDirectory(root, dir);
  } catch (error) {
    if (isRefusal(error)) return [];
    throw error;
  }
}

const text = (root: string, path: string): string | null => readProjectFile(root, path)?.toString('utf8') ?? null;

function json(root: string, path: string): unknown {
  const raw = text(root, path);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** Every locked spec; the copy under .ai-agent-setup is the authority (as for gate.spec-trace). */
export function lockedSpecs(root: string): { specs: LockedSpec[]; bad: string[] } {
  const copies = listing(root, LOCK_COPIES_DIR).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -'.json'.length));
  const ids = [...new Set([...listing(root, SPECS_DIR), ...copies])].sort();
  const specs: LockedSpec[] = [];
  const bad: string[] = [];
  for (const id of ids) {
    const projectPath = `${SPECS_DIR}/${id}/spec.lock.json`;
    const copyPath = `${LOCK_COPIES_DIR}/${id}.json`;
    const project = json(root, projectPath);
    const copy = copies.includes(id) ? json(root, copyPath) : undefined;
    const lock = readLockJson(copy ?? project, id);
    if (!lock) {
      if (copy !== undefined || project !== undefined) bad.push(copy !== undefined ? copyPath : projectPath);
      continue;
    }
    const same = copy === undefined || JSON.stringify(project) === JSON.stringify(copy);
    specs.push({ id, lock, text: text(root, `${SPECS_DIR}/${id}/spec.md`), mismatch: same ? null : `${projectPath} ${project === undefined ? 'is missing' : 'differs from the copy kept by spec plan'}` });
  }
  return { specs, bad };
}

/** Change folders that are not archived: `specs/<spec>/changes/<id>/change.md`. */
export function activeChanges(root: string): ActiveChange[] {
  return listing(root, SPECS_DIR).flatMap((spec) =>
    listing(root, `${SPECS_DIR}/${spec}/changes`)
      .filter((id) => id !== 'archive')
      .flatMap((id) => {
        const dir = `${SPECS_DIR}/${spec}/changes/${id}`;
        const body = text(root, `${dir}/change.md`);
        return body === null ? [] : [{ spec, id, dir, text: body }];
      }),
  );
}

export const changeLockCopyPath = (spec: string, change: string) => `${CHANGE_LOCK_COPIES_DIR}/${spec}--${change}.json`;
export const specStatePath = (spec: string) => `${SPEC_STATE_DIR}/${spec}.json`;

export function readSpecState(root: string, spec: string): SpecState | null {
  const value = json(root, specStatePath(spec));
  return value && typeof value === 'object' && (value as SpecState).schemaVersion === 'spec-state/v1' && (value as SpecState).spec === spec ? (value as SpecState) : null;
}

/** A contract file parses as what it claims to be; returns the problem, or null. */
export function contractProblem(kind: string, path: string, content: string): string | null {
  const structured = (): unknown => (/\.ya?ml$/i.test(path) ? parseYaml(content) : JSON.parse(content));
  try {
    if (kind === 'openapi') {
      const document = structured() as Record<string, unknown> | null;
      if (!document || typeof document !== 'object') return `${path} is not an OpenAPI document`;
      if (typeof document.openapi !== 'string' && typeof document.swagger !== 'string') return `${path} has no "openapi" version`;
      if (!document.paths || typeof document.paths !== 'object') return `${path} has no "paths"`;
      return null;
    }
    if (kind === 'json-schema') {
      const schema = structured();
      if (!schema || typeof schema !== 'object') return `${path} is not a JSON Schema object`;
      new Ajv2020({ strict: false, validateSchema: true }).compile(schema);
      return null;
    }
    if (kind === 'graphql') return /\b(type|schema|input|enum|interface|union|scalar)\s+\w+/.test(content) ? null : `${path} declares no GraphQL type`;
    if (kind === 'proto') return /\b(syntax\s*=|message\s+\w+|service\s+\w+)/.test(content) ? null : `${path} declares no protobuf message or service`;
    return content.trim() ? null : `${path} is empty`;
  } catch (error) {
    return `${path} does not parse: ${(error as Error).message.split('\n')[0]}`;
  }
}

const checksumOf = (value: unknown) => `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;

export class SpecGates {
  constructor(private readonly ctx: SpecGatesContext) {}

  run(definition: GateDefinition): GateOutcome {
    const id = definition.id as SpecGateId;
    if (id === 'gate.spec-quality') return this.quality(definition);
    if (id === 'gate.spec-contracts') return this.contracts(definition);
    if (id === 'gate.spec-tasks') return this.tasks(definition);
    return this.changes(definition);
  }

  private note(definition: GateDefinition, summary: Record<string, unknown>): { items: GateEvidenceItem[]; checksum: string } {
    const stored = this.ctx.evidence.write(definition.id, 'summary.json', JSON.stringify(summary, null, 2));
    return { items: [{ type: 'artifact', artifact: stored.path, checksum: stored.checksum, summary: { checked: Object.keys(summary).length } }], checksum: stored.checksum };
  }

  private specs(command: string): { specs: LockedSpec[] } | { outcome: GateOutcome } {
    const { specs, bad } = lockedSpecs(this.ctx.root);
    if (bad.length) return { outcome: result('NOT_VERIFIED', `unreadable spec lock(s): ${bad.join(', ')}; run spec plan again`, command, []) };
    if (!specs.length) return { outcome: result('NOT_VERIFIED', `no locked spec (${SPECS_DIR}/<id>/spec.lock.json); write one with spec specify and lock it with spec plan`, command, []) };
    return { specs };
  }

  /** Readiness of each locked spec, measured on its current spec.md, against the threshold. */
  private quality(definition: GateDefinition): GateOutcome {
    const command = 'built-in: spec analysis of every locked spec';
    const found = this.specs(command);
    if ('outcome' in found) return found.outcome;
    const threshold = definition.threshold ?? DEFAULT_SPEC_QUALITY;
    const rows = found.specs.map(({ id, lock, text: body, mismatch }) => {
      if (body === null) return { id, status: 'NOT_VERIFIED' as const, detail: `${SPECS_DIR}/${id}/spec.md is missing` };
      const parsed = parseSpec(body);
      const errors = parsed.problems.filter((problem) => problem.severity === 'error');
      const analysis = analyzeSpec(parsed.spec, errors);
      const contradictions = analysis.findings.filter((finding) => finding.code === 'W_SPEC_CONTRADICTION').length;
      const stale = specDigest(body) !== lock.specSha256 ? 'spec.md changed after it was locked' : null;
      const failed = analysis.readiness === 'not-ready' || analysis.score < threshold || contradictions > 0;
      const detail = `score ${analysis.score}/${threshold}, ${analysis.readiness}${contradictions ? `, ${contradictions} contradiction(s)` : ''}${analysis.missing.length ? `; missing: ${analysis.missing.join(', ')}` : ''}${stale ? `; ${stale}` : ''}${mismatch ? `; ${mismatch}` : ''}`;
      return { id, status: failed ? ('FAIL' as const) : stale || mismatch ? ('NOT_VERIFIED' as const) : ('PASS' as const), detail, score: analysis.score };
    });
    return this.verdict(definition, command, rows, 'spec(s) ready');
  }

  /** Each contract a lock names exists and parses as its kind. */
  private contracts(definition: GateDefinition): GateOutcome {
    const command = 'built-in: parse the contract files of every locked spec';
    const found = this.specs(command);
    if ('outcome' in found) return found.outcome;
    const contracts = found.specs.flatMap(({ id, lock }) => (lock.contracts ?? []).map((contract) => ({ spec: id, ...contract })));
    if (!contracts.length) return result('NOT_VERIFIED', 'no locked spec names a contract (## Contracts: - C-001: openapi <path>)', command, []);
    const rows = contracts.map((contract) => {
      let content: Buffer | null = null;
      try {
        content = readProjectFile(this.ctx.root, contract.path);
      } catch (error) {
        if (!isRefusal(error)) throw error;
        return { id: `${contract.spec} ${contract.id}`, status: 'FAIL' as const, detail: `${contract.path} is refused: ${(error as Error).message}` };
      }
      if (content === null) return { id: `${contract.spec} ${contract.id}`, status: 'FAIL' as const, detail: `${contract.path} does not exist` };
      const problem = contractProblem(contract.kind, contract.path, content.toString('utf8'));
      return { id: `${contract.spec} ${contract.id}`, status: problem ? ('FAIL' as const) : ('PASS' as const), detail: problem ?? `${contract.kind} ${contract.path}` };
    });
    return this.verdict(definition, command, rows, 'contract(s) parse');
  }

  /** Tasks recorded done have their files; a blocked task fails; unfinished work is not verified. */
  private tasks(definition: GateDefinition): GateOutcome {
    const command = 'built-in: task checkpoints of every locked spec';
    const found = this.specs(command);
    if ('outcome' in found) return found.outcome;
    const rows = found.specs.flatMap(({ id, lock }) => {
      const state = readSpecState(this.ctx.root, id);
      return lock.tasks.map((task) => {
        const progress = state?.tasks[task.id];
        const label = `${id} ${task.id}`;
        if (!progress || progress.state === 'pending' || progress.state === 'in-progress') return { id: label, status: 'NOT_VERIFIED' as const, detail: progress?.state ?? 'no checkpoint' };
        if (progress.state === 'blocked') return { id: label, status: 'FAIL' as const, detail: `blocked: ${progress.note ?? 'no reason'}` };
        if (progress.state === 'deferred') return { id: label, status: 'NOT_VERIFIED' as const, detail: `deferred: ${progress.note ?? 'no reason'}` };
        const missing = task.files.filter((file) => {
          try {
            return readProjectFile(this.ctx.root, file) === null;
          } catch (error) {
            if (isRefusal(error)) return true;
            throw error;
          }
        });
        return { id: label, status: missing.length ? ('FAIL' as const) : ('PASS' as const), detail: missing.length ? `recorded done but missing: ${missing.join(', ')}` : 'done, files present' };
      });
    });
    return this.verdict(definition, command, rows, 'task(s) done with their files');
  }

  /** Active change proposals: reviewed without errors, locked, and the lock still matches. */
  private changes(definition: GateDefinition): GateOutcome {
    const command = 'built-in: review and lock of every active change';
    const changes = activeChanges(this.ctx.root);
    if (!changes.length) return result('NOT_VERIFIED', `no active change (${SPECS_DIR}/<spec>/changes/<id>/change.md); create one with spec change propose`, command, []);
    const rows = changes.map((item) => {
      const label = `${item.spec}/${item.id}`;
      const parsed = parseChange(item.text);
      const base = text(this.ctx.root, `${SPECS_DIR}/${item.spec}/spec.md`);
      const review = [...parsed.problems, ...reviewChange(parsed.change, base === null ? null : parseSpec(base).spec, gateContext(parsed.change.tasks))].filter((problem) => problem.severity === 'error');
      if (review.length) return { id: label, status: 'FAIL' as const, detail: `review: ${review.map((problem) => `${problem.code} ${problem.at}`).join(', ')}` };
      const copy = json(this.ctx.root, changeLockCopyPath(item.spec, item.id));
      const project = json(this.ctx.root, `${item.dir}/change.lock.json`);
      if (copy === undefined) return { id: label, status: 'NOT_VERIFIED' as const, detail: 'not applied yet: run spec change apply' };
      const lock = readLockJson(copy, item.id);
      if (!lock?.change) return { id: label, status: 'NOT_VERIFIED' as const, detail: `${changeLockCopyPath(item.spec, item.id)} is unreadable` };
      const problems = [
        ...(JSON.stringify(project) !== JSON.stringify(copy) ? [`${item.dir}/change.lock.json differs from the copy kept by spec change apply`] : []),
        ...(specDigest(item.text) !== lock.specSha256 ? ['change.md changed after it was applied'] : []),
        ...(base !== null && specDigest(base) !== lock.change.baseSha256 ? [`specs/${item.spec}/spec.md changed after the change was applied (the deltas were written against another version)`] : []),
      ];
      return { id: label, status: problems.length ? ('FAIL' as const) : ('PASS' as const), detail: problems.length ? problems.join('; ') : describe(parsed.change) };
    });
    return this.verdict(definition, command, rows, 'change(s) reviewed and locked');
  }

  private verdict(definition: GateDefinition, command: string, rows: Array<{ id: string; status: GateOutcome['status']; detail: string }>, what: string): GateOutcome {
    const { items } = this.note(definition, Object.fromEntries(rows.map((row) => [row.id, { status: row.status, detail: row.detail }])));
    const failed = rows.filter((row) => row.status === 'FAIL');
    const open = rows.filter((row) => row.status === 'NOT_VERIFIED');
    const status: GateOutcome['status'] = failed.length ? 'FAIL' : open.length ? 'NOT_VERIFIED' : 'PASS';
    const shown = [...failed, ...open].map((row) => `${row.id}: ${row.detail}`);
    const reason = `${rows.length - failed.length - open.length}/${rows.length} ${what}${shown.length ? `; ${list(shown)}` : ''}`;
    return result(status, reason, command, items, checksumOf(rows));
  }
}

const describe = (change: ChangeDoc) => `+${change.added.length} ~${change.modified.length} -${change.removed.length} requirement(s), ${change.tasks.length} task(s)`;
