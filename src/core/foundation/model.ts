/**
 * Foundation registry (docs/v2/20): Base Code standards, Base Source Code implementations and project
 * templates, each with a license, provenance, compatibility and quality evidence. The JSON Schema in
 * `foundations/schemas/foundation.schema.json` is normative; these types mirror it.
 */

export const FOUNDATION_API_VERSION = 'foundation.ai-agent-setup/v1';
export const FOUNDATION_KINDS = ['Standard', 'Implementation', 'Template'] as const;
export type FoundationKind = (typeof FOUNDATION_KINDS)[number];

export type ArchitectureStyle = 'layered' | 'clean' | 'hexagonal' | 'ddd' | 'modular-monolith' | 'microservices' | 'monorepo' | 'spa' | 'ssr';
export type Lifecycle = 'experimental' | 'stable' | 'deprecated';

export interface FrameworkRange {
  name: string;
  /** Space-separated comparators (`>=17 <20`) or `*`. */
  versions: string;
}

export interface AppliesTo {
  languages: string[];
  frameworks: FrameworkRange[];
  architectures: ArchitectureStyle[];
  signals: string[];
}

export interface PackageRef {
  name: string;
  version: string;
  license: string;
}

export interface Provenance {
  origin: 'first-party' | 'adapted' | 'external';
  source: string;
  author: string;
  /** How much the maintainers vouch for the content: 1 = written and tested here. */
  confidence: number;
  notes?: string;
}

export type CheckSeverity = 'error' | 'warning';

interface CheckBase {
  id: string;
  title: string;
  severity?: CheckSeverity;
}

/** Layers named by path globs; `allow` lists, per layer, the layers it may import. Unlisted layers may import only themselves. */
export interface BoundaryCheck extends CheckBase {
  type: 'boundary';
  layers: Record<string, string[]>;
  allow: Record<string, string[]>;
}

export interface ForbiddenPatternCheck extends CheckBase {
  type: 'forbidden-pattern';
  files: string[];
  exclude?: string[];
  /** JavaScript regular expression, matched line by line. */
  pattern: string;
}

export interface RequiredFileCheck extends CheckBase {
  type: 'required-file';
  anyOf: string[];
}

/** A point a reviewer checks; never PASS by a machine. */
export interface ManualCheck extends CheckBase {
  type: 'manual';
}

export type StandardCheck = BoundaryCheck | ForbiddenPatternCheck | RequiredFileCheck | ManualCheck;

export interface FoundationBase {
  apiVersion: typeof FOUNDATION_API_VERSION;
  kind: FoundationKind;
  id: string;
  name: string;
  description: string;
  version: string;
  category: string;
  lifecycle: Lifecycle;
  owner: string;
  tags: string[];
  appliesTo: AppliesTo;
  license: string;
  provenance: Provenance;
  dependencies: { runtime: PackageRef[]; dev: PackageRef[]; foundations: string[] };
  security: { status: 'reviewed' | 'unreviewed' | 'known-issues'; notes?: string; reviewedBy?: string; reviewedAt?: string };
  quality: { status: 'verified' | 'unverified' | 'failing'; evidence?: string };
  deprecation: { since: string; replacedBy: string | null; reason: string } | null;
}

export interface StandardEntry extends FoundationBase {
  kind: 'Standard';
  body: string;
  /** Catalog rules the standard builds on; the standard adds structure and checks, not a second copy. */
  rules: string[];
  extends: string[];
  /** `project-first`: the project's own conventions win where they differ. */
  precedence: 'project-first' | 'standard-first';
  checks: StandardCheck[];
}

export interface ImplementationEntry extends FoundationBase {
  kind: 'Implementation';
  /** Files copied by `foundation apply`, relative to the entry's directory. */
  files: string[];
  docs: string;
  example: string;
  test: { toolchain: 'node' | 'python' | 'java-maven'; command: string };
  target: string;
}

export interface TemplateEntry extends FoundationBase {
  kind: 'Template';
  path: string;
  create: { type: string; framework?: string };
  docs: string;
}

export type FoundationEntry = StandardEntry | ImplementationEntry | TemplateEntry;

export interface LoadedFoundation {
  entry: FoundationEntry;
  /** Path of the entry file, relative to the registry root, with `/`. */
  file: string;
  /** Directory of the entry file, absolute. */
  dir: string;
}

/** Test evidence recorded by `foundation verify`, bound to the digest of the files it tested. */
export interface FoundationEvidence {
  schemaVersion: 'foundation-evidence/v1';
  id: string;
  version: string;
  /** sha256 over the entry's files and its test files; evidence for other content is stale. */
  digest: string;
  status: 'PASS' | 'FAIL' | 'NOT_VERIFIED';
  reason: string | null;
  command: string;
  exitCode: number | null;
  durationMs: number;
  startedAt: string;
  environment: { platform: string; arch: string; node: string; toolchain: string | null };
  /** Last lines of the test output, redacted. */
  output: string;
}

export interface FoundationDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  file: string;
  id: string | null;
  message: string;
}
