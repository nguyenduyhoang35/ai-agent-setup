import { statSync } from 'node:fs';
import { join } from 'node:path';
import {
  cyclonedxInventories,
  licenseDecision,
  MANIFEST_ECOSYSTEMS,
  npmInventory,
  pythonInventory,
  pythonMetadata,
  pythonRuntimeRoots,
  SBOM_PATHS,
  type CheckResult,
  type CheckStatus,
  type Ecosystem,
  type EvidenceState,
  type Inventory,
  type PythonMetadata,
} from '../core/foundation';
import { listProjectDirectory, readProjectFile } from '../shared/project-fs';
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

const NPM_LOCKS = ['package-lock.json', 'npm-shrinkwrap.json'];
const VIRTUALENVS = ['.venv', 'venv'];

/** How to get a readable license source for an ecosystem the gate could not read. */
const REMEDY: Partial<Record<Ecosystem, string>> = {
  npm: 'commit package-lock.json (npm 7 or later), or generate a CycloneDX SBOM',
  pypi: 'install the dependencies in .venv or venv, or generate a CycloneDX SBOM (cyclonedx-py) as bom.json',
  maven: 'generate a CycloneDX SBOM (cyclonedx-maven-plugin writes target/bom.json; the Gradle plugin writes build/reports/bom.json)',
};
const remedyFor = (ecosystem: Ecosystem) => REMEDY[ecosystem] ?? 'generate a CycloneDX JSON SBOM as bom.json';

const readText = (root: string, path: string): string | null => readProjectFile(root, path)?.toString('utf8') ?? null;

/** The metadata file of an installed Python distribution directory, if it is one. */
const metadataFile = (name: string): string | null => {
  if (name.endsWith('.dist-info')) return `${name}/METADATA`;
  if (name.endsWith('.egg-info')) return `${name}/PKG-INFO`;
  return null;
};

const modified = (root: string, path: string): number | null => {
  try {
    return statSync(join(root, path)).mtimeMs;
  } catch {
    return null;
  }
};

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

  /** Python packages installed in the project's virtualenv: METADATA (or PKG-INFO) of each distribution. */
  private virtualenv(): { source: string; installed: PythonMetadata[] } | null {
    const { root } = this.ctx;
    for (const venv of VIRTUALENVS) {
      const libs = [...listProjectDirectory(root, `${venv}/lib`).filter((name) => name.startsWith('python')).map((name) => `${venv}/lib/${name}/site-packages`), `${venv}/Lib/site-packages`];
      for (const site of libs) {
        const entries = listProjectDirectory(root, site);
        if (!entries.length) continue;
        const installed = entries
          .flatMap((name) => {
            const file = metadataFile(name);
            const text = file === null ? null : readText(root, `${site}/${file}`);
            return text ? [text] : [];
          })
          .map(pythonMetadata)
          .filter((meta) => meta.name);
        return { source: site, installed };
      }
    }
    return null;
  }

  /** One readable inventory per ecosystem: npm lockfile, then a CycloneDX SBOM, then a Python virtualenv. */
  private inventories(): { inventories: Inventory[]; unreadable: string[] } {
    const { root } = this.ctx;
    const byEcosystem = new Map<Ecosystem, Inventory>();
    const unreadable: string[] = [];
    const lockName = NPM_LOCKS.find((name) => readProjectFile(root, name) !== null);
    if (lockName) {
      const read = npmInventory(readText(root, lockName)!, lockName);
      if ('unreadable' in read) unreadable.push(read.unreadable);
      else byEcosystem.set('npm', read);
    }
    for (const path of SBOM_PATHS) {
      const text = readText(root, path);
      if (text === null) continue;
      const read = cyclonedxInventories(text, path);
      if ('unreadable' in read) {
        unreadable.push(read.unreadable);
        continue;
      }
      // An SBOM older than the manifests it describes may miss what was added since.
      const sbomTime = modified(root, path);
      for (const inventory of read) {
        if (byEcosystem.has(inventory.ecosystem)) continue;
        const newer = Object.entries(MANIFEST_ECOSYSTEMS).filter(([manifest, ecosystem]) => ecosystem === inventory.ecosystem && sbomTime !== null && (modified(root, manifest) ?? 0) > sbomTime).map(([manifest]) => manifest);
        if (newer.length) inventory.gaps.push(`${path} is older than ${newer.join(', ')}: regenerate it`);
        byEcosystem.set(inventory.ecosystem, inventory);
      }
    }
    if (!byEcosystem.has('pypi')) {
      const venv = this.virtualenv();
      if (venv) {
        const roots = pythonRuntimeRoots({ pyproject: readText(root, 'pyproject.toml'), requirements: readText(root, 'requirements.txt') });
        byEcosystem.set('pypi', pythonInventory(roots, venv.installed, venv.source));
      }
    }
    return { inventories: [...byEcosystem.values()], unreadable };
  }

  private licenses(definition: GateDefinition): GateOutcome {
    const { root } = this.ctx;
    const manifests = Object.keys(MANIFEST_ECOSYSTEMS).filter((name) => readProjectFile(root, name) !== null);
    const { inventories, unreadable } = this.inventories();
    const covered = new Set(inventories.map((inventory) => inventory.ecosystem));
    const uncovered = manifests.filter((name) => !covered.has(MANIFEST_ECOSYSTEMS[name]!));
    const denied: string[] = [];
    const review: string[] = [];
    for (const inventory of inventories) {
      for (const pkg of inventory.packages) {
        const decision = licenseDecision(pkg.license);
        const label = `${inventory.ecosystem === 'npm' ? '' : `${inventory.ecosystem} `}${pkg.name} (${pkg.license ?? 'no license field'})`;
        if (decision.decision === 'deny') denied.push(label);
        else if (decision.decision === 'review') review.push(label);
      }
    }
    const uncoveredByEcosystem = new Map<Ecosystem, string[]>();
    for (const name of uncovered) uncoveredByEcosystem.set(MANIFEST_ECOSYSTEMS[name]!, [...(uncoveredByEcosystem.get(MANIFEST_ECOSYSTEMS[name]!) ?? []), name]);
    const notRead = [...uncoveredByEcosystem].map(([ecosystem, names]) => `${names.join(', ')} not read: ${remedyFor(ecosystem)}`);
    const gaps = [...unreadable, ...inventories.flatMap((inventory) => inventory.gaps), ...notRead];
    const shipped = inventories.reduce((sum, inventory) => sum + inventory.packages.length, 0);
    const counts = inventories.map((inventory) => `${inventory.ecosystem} ${inventory.packages.length} from ${inventory.source}${inventory.notes?.length ? `; ${inventory.notes.join('; ')}` : ''}`).join(', ');
    const summary = { sources: inventories.map(({ ecosystem, source, packages, notes }) => ({ ecosystem, source, packages: packages.length, notes: notes ?? [] })), shipped, denied, review, gaps };
    if (!inventories.length && !gaps.length) return this.outcome(definition, 'NOT_VERIFIED', 'no lockfile, SBOM or virtualenv to read licenses from', summary);
    const open = gaps.length ? `; ${list(gaps)}` : '';
    if (denied.length) return this.outcome(definition, 'FAIL', `${denied.length} shipped package(s) under a license the policy denies: ${list(denied)}${open}`, summary);
    if (review.length) return this.outcome(definition, 'NOT_VERIFIED', `${review.length} package(s) need a person to read the license: ${list(review)}${open}`, summary);
    if (gaps.length) return this.outcome(definition, 'NOT_VERIFIED', `${shipped ? `${shipped} package(s) allowed (${counts})` : 'nothing read'}${open}`, summary);
    return this.outcome(definition, 'PASS', `${shipped} shipped package(s) (${counts}), every license allowed by the policy`, summary);
  }
}
