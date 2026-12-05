/**
 * Spec Core (ADR-018 draft): a request becomes requirements, scenarios and tasks with stable ids.
 * The model writes the prose; the toolkit checks ids, links and evidence, and decides PASS.
 */
export interface Scenario {
  /** `SC-001` */
  id: string;
  /** Given / when / then, in one sentence. */
  text: string;
  /** Test that proves the scenario (`*` is a wildcard; matched as a suffix of the test id), or null. */
  test: string | null;
}

export interface Requirement {
  /** `FR-001` (functional) or `NFR-001` (non-functional) */
  id: string;
  text: string;
  scenarios: Scenario[];
  /** Absent = functional (spec-lock/v1 has no kind). */
  kind?: RequirementKind;
  /** Screens, states and roles of a requirement with a user interface. */
  ui?: UiFacet;
}

export type RequirementKind = 'functional' | 'non-functional';

export interface UiFacet {
  screens: string[];
  states: string[];
  roles: string[];
}

export interface Question {
  /** `Q-1` */
  id: string;
  text: string;
  answer: string | null;
}

export interface SpecTask {
  /** `T-001` */
  id: string;
  text: string;
  /** Requirement or scenario ids the task delivers. */
  covers: string[];
  /** Task ids that must be done first. */
  after: string[];
  files: string[];
  /** Gate ids that must PASS for the task to count as done. */
  gates: string[];
  agent: string | null;
  /** `S`, `M` or `L` when the author gave one; never guessed. */
  effort?: Effort;
  /** Risk ids (`R-001`) or a short risk the task carries. */
  risk?: string[];
  /** How to undo the task if it goes wrong. */
  rollback?: string;
}

export type Effort = 'S' | 'M' | 'L';

/** `A-001` assumption, `D-001` decision (optionally with an ADR path). */
export interface Note {
  id: string;
  text: string;
  /** Decisions: the ADR file that records it. */
  adr?: string;
  /** Assumptions: who confirmed it (`  - Confirmed: <by>`); an unconfirmed assumption counts as open. */
  confirmed?: string;
}

export interface Risk {
  /** `R-001` */
  id: string;
  text: string;
  mitigation: string | null;
  rollback: string | null;
}

export type ContractKind = 'openapi' | 'json-schema' | 'graphql' | 'proto' | 'other';

export interface Contract {
  /** `C-001` */
  id: string;
  kind: ContractKind;
  /** Project-relative path of the contract file. */
  path: string;
}

export interface Spec {
  id: string;
  title: string;
  request: string;
  requirements: Requirement[];
  questions: Question[];
  tasks: SpecTask[];
  outOfScope: string[];
  /** Sections added by spec-lock/v2; absent in specs written before them. */
  scope?: string[];
  assumptions?: Note[];
  decisions?: Note[];
  risks?: Risk[];
  contracts?: Contract[];
}

export interface SpecProblem {
  severity: 'error' | 'warning';
  code: string;
  /** Id or line the problem is about. */
  at: string;
  message: string;
}

/**
 * Contract `spec-lock/v2` (`spec-lock/v1` is still read): what was agreed, frozen with the digest of
 * the spec text it came from. v2 adds the optional fields below; a v1 lock reads as v2 without them.
 */
export interface SpecLock {
  schemaVersion: 'spec-lock/v1' | 'spec-lock/v2';
  id: string;
  title: string;
  /** sha256 of spec.md when the lock was made; a different text makes the lock stale. */
  specSha256: string;
  lockedAt: string;
  requirements: Requirement[];
  questions: Question[];
  /** In dependency order. */
  tasks: SpecTask[];
  outOfScope: string[];
  /** The plan made from this spec by the planner, once planned. */
  planId: string | null;
  scope?: string[];
  assumptions?: Note[];
  decisions?: Note[];
  risks?: Risk[];
  contracts?: Contract[];
  /** sha256 of specs/constitution.md when the spec was locked, or null when there is none. */
  constitutionSha256?: string | null;
  /** Readiness measured when the spec was locked. */
  analysis?: { score: number; readiness: Readiness; missing: string[] };
  /** Roles selected to work on or review the spec (role ids). */
  roles?: string[];
  /** Change locks: the spec the change applies to, and the requirement ids it removes. */
  change?: { spec: string; change: string; removed: string[]; baseSha256: string };
}

export type Readiness = 'ready' | 'needs-work' | 'not-ready';

export const SPEC_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_QUESTIONS = 3;
