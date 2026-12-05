import { licenseDecision, type CheckResult, type CheckStatus, type EvidenceState } from '../core/foundation';
import { readProjectFile } from '../shared/project-fs';
import type { EvidenceSink, GateOutcome } from './engine';
import type { GateDefinition } from './gates';

/**
 * Gates over the Engineering Foundation (docs/v2/20): the standards a project adopted, the provenance of
 * the code it applied, and the licenses of what it ships. They read files only, run no command, and are
 * opt-in: no profile requires them.
 */
export const FOUNDATION_GATE_IDS = ['gate.foundation-standards', 'gate.foundation-provenance', 'gate.license-compliance'] as const;
export const isFoundationGate = (id: string): boolean => (FOUNDATION_GATE_IDS as readonly string[]).includes(id);

/** What the app layer reports about a project's foundations; the quality layer never loads the registry. */
export interface FoundationSource {
  checkAdopted(root: string): { standards: string[]; results: CheckResult[]; status: CheckStatus; counts: Record<CheckStatus, number> };
  applied(root: string): Array<{ id: string; version: string; license: string; inRegistry: boolean; evidence: EvidenceState; drift: Array<{ path: string; state: 'edited' | 'missing' }> }>;
}

export interface FoundationGatesContext {
  root: string;
  evidence: EvidenceSink;
  foundations?: FoundationSource;
}

const LISTED = 10;
const list = (items: string[]) => `${items.slice(0, LISTED).join('; ')}${items.length > LISTED ? `; … ${items.length - LISTED} more` : ''}`;

/** npm lockfiles (v2/v3) carry each package's license; other ecosystems need a network or a tool. */
const NPM_LOCKS = ['package-lock.json', 'npm-shrinkwrap.json'];
const OTHER_MANIFESTS = ['pnpm-lock.yaml', 'yarn.lock', 'requirements.txt', 'pyproject.toml', 'poetry.lock', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'go.mod', 'Cargo.toml', 'composer.json', 'Gemfile'];

interface LockPackage {
  license?: unknown;
  dev?: boolean;
  devOptional?: boolean;
  link?: boolean;
}

export class FoundationGates {
  constructor(private readonly ctx: FoundationGatesContext) {}

  run(definition: GateDefinition): GateOutcome {
    switch (definition.id) {
      case 'gate.foundation-standards':
        return this.standards(definition);
      case 'gate.foundation-provenance':
        return this.provenance(definition);
      default:
        return this.licenses(definition);
    }
  }

  private outcome(definition: GateDefinition, status: GateOutcome['status'], reason: string, summary: unknown): GateOutcome {
    const stored = this.ctx.evidence.write(definition.id, 'summary.json', JSON.stringify(summary, null, 2));
    return { status, reason, command: `built-in ${definition.id}`, exitCode: null, evidence: [{ type: 'artifact', artifact: stored.path, checksum: stored.checksum }], checksum: stored.checksum };
  }

  private standards(definition: GateDefinition): GateOutcome {
    if (!this.ctx.foundations) return this.outcome(definition, 'NOT_VERIFIED', 'the foundation registry is not available in this run', {});
    const report = this.ctx.foundations.checkAdopted(this.ctx.root);
    if (!report.standards.length) return this.outcome(definition, 'NOT_VERIFIED', 'the project adopted no standard; run foundation adopt <std…>', report);
    const failed = report.results.filter((result) => result.status === 'FAIL' && result.severity === 'error').map((result) => `${result.standard} ${result.check}: ${result.reason}`);
    const open = report.results.filter((result) => result.status === 'NOT_VERIFIED').map((result) => `${result.standard} ${result.check}`);
    const counts = `${report.counts.PASS} pass, ${report.counts.FAIL} fail, ${report.counts.NOT_VERIFIED} not verified`;
    if (report.status === 'FAIL') return this.outcome(definition, 'FAIL', `${counts}. ${list(failed)}`, report);
    if (report.status === 'NOT_VERIFIED') return this.outcome(definition, 'NOT_VERIFIED', `${counts}; no machine result for ${list(open)}`, report);
    return this.outcome(definition, 'PASS', `${report.standards.length} standard(s): ${counts}${open.length ? ` (manual points for a reviewer: ${list(open)})` : ''}`, report);
  }

  private provenance(definition: GateDefinition): GateOutcome {
    if (!this.ctx.foundations) return this.outcome(definition, 'NOT_VERIFIED', 'the foundation registry is not available in this run', {});
    const applied = this.ctx.foundations.applied(this.ctx.root);
    if (!applied.length) return this.outcome(definition, 'NOT_VERIFIED', 'the project applied no implementation from the registry', { applied });
    const failures: string[] = [];
    const open: string[] = [];
    const edited: string[] = [];
    for (const item of applied) {
      const license = licenseDecision(item.license);
      if (license.decision === 'deny') failures.push(`${item.id}: ${license.reason}`);
      else if (license.decision === 'review') open.push(`${item.id}: ${license.reason}`);
      if (!item.inRegistry) open.push(`${item.id} is no longer in the registry: its provenance cannot be checked`);
      else if (item.evidence === 'fail') failures.push(`${item.id}: its tests failed at the last verification`);
      else if (item.evidence !== 'pass') open.push(`${item.id}: no passing test evidence for the registry's current source (${item.evidence})`);
      for (const drift of item.drift) (drift.state === 'missing' ? open : edited).push(`${drift.path} (${item.id}) ${drift.state} since apply`);
    }
    const summary = { applied, failures, open, edited };
    // Edits after apply are allowed (the code is the project's now); they are shown, never hidden.
    const changed = edited.length ? `; edited since apply: ${list(edited)}` : '';
    if (failures.length) return this.outcome(definition, 'FAIL', `${list(failures)}${changed}`, summary);
    if (open.length) return this.outcome(definition, 'NOT_VERIFIED', `${list(open)}${changed}`, summary);
    return this.outcome(definition, 'PASS', `${applied.length} applied implementation(s): license allowed and tests passing at the registry version${changed}`, summary);
  }

  private licenses(definition: GateDefinition): GateOutcome {
    const lockName = NPM_LOCKS.find((name) => readProjectFile(this.ctx.root, name) !== null);
    const others = OTHER_MANIFESTS.filter((name) => readProjectFile(this.ctx.root, name) !== null);
    if (!lockName) return this.outcome(definition, 'NOT_VERIFIED', others.length ? `licenses are read offline from npm lockfiles only; ${others.join(', ')} need a license tool` : 'no lockfile to read licenses from', { others });
    let packages: Record<string, LockPackage>;
    try {
      const lock = JSON.parse(readProjectFile(this.ctx.root, lockName)!.toString('utf8')) as { packages?: Record<string, LockPackage> };
      if (!lock.packages) return this.outcome(definition, 'NOT_VERIFIED', `${lockName} is lockfile v1, which records no license; regenerate it with npm 7 or later`, {});
      packages = lock.packages;
    } catch {
      return this.outcome(definition, 'NOT_VERIFIED', `${lockName} does not parse`, {});
    }
    // Only what ships: dev-only packages are not distributed with the product.
    const shipped = Object.entries(packages).filter(([path, pkg]) => path.startsWith('node_modules/') && !pkg.dev && !pkg.devOptional && !pkg.link);
    const denied: string[] = [];
    const review: string[] = [];
    for (const [path, pkg] of shipped) {
      const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
      const license = typeof pkg.license === 'string' ? pkg.license : null;
      const decision = licenseDecision(license);
      if (decision.decision === 'deny') denied.push(`${name} (${license})`);
      else if (decision.decision === 'review') review.push(`${name} (${license ?? 'no license field'})`);
    }
    const summary = { lockfile: lockName, shipped: shipped.length, denied, review, notRead: others };
    const unread = others.length ? `; not read: ${others.join(', ')}` : '';
    if (denied.length) return this.outcome(definition, 'FAIL', `${denied.length} shipped package(s) under a license the policy denies: ${list(denied)}${unread}`, summary);
    if (review.length || others.length) return this.outcome(definition, 'NOT_VERIFIED', `${review.length ? `${review.length} package(s) need a person to read the license: ${list(review)}` : `${shipped.length} npm package(s) allowed`}${unread}`, summary);
    return this.outcome(definition, 'PASS', `${shipped.length} shipped npm package(s), every license allowed by the policy`, summary);
  }
}
