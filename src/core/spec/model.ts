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
  /** `FR-001` */
  id: string;
  text: string;
  scenarios: Scenario[];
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
}

export interface Spec {
  id: string;
  title: string;
  request: string;
  requirements: Requirement[];
  questions: Question[];
  tasks: SpecTask[];
  outOfScope: string[];
}

export interface SpecProblem {
  severity: 'error' | 'warning';
  code: string;
  /** Id or line the problem is about. */
  at: string;
  message: string;
}

/** Contract `spec-lock/v1`: what was agreed, frozen with the digest of the spec text it came from. */
export interface SpecLock {
  schemaVersion: 'spec-lock/v1';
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
}

export const SPEC_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_QUESTIONS = 3;
