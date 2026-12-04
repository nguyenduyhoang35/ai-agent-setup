# 18. Spec intelligence: requirements, plans, changes and context

**Status:** implemented on `feature/spec-intelligence` (2026-12-04), not merged, not released. It extends
Spec Core (ADR-018, `src/core/spec`) and adds no second engine. It is opt-in: a project without
`specs/` sees no change.

Spec Core already locks a spec and traces each scenario to signed gate evidence. This change adds the
parts that come before and around that lock:

- checks of the requirements before anyone builds them;
- a plan that says what can run in parallel and what is on the critical path;
- three ways of working (new product, existing code, change to a living spec);
- a small, budgeted context for each task, with checkpoint and resume;
- instructions that four agent hosts read from the same text.

## 1. What a spec can say now

`spec.md` keeps the format of doc 04/05. New sections and fields are optional, and a spec without
them parses and locks as before.

| Part | Syntax | Used by |
|---|---|---|
| Non-functional requirement | `- NFR-001: …` with scenarios like FR | analysis, roles |
| UI facets of a requirement | `  - Screens:`, `  - States:`, `  - Roles:` | UX role, design gates |
| Scope / Out of scope | `## Scope`, `## Out of scope` | contradiction check |
| Assumptions | `- A-001: …` and `  - Confirmed: <who, date>` | an unconfirmed assumption is an open question |
| Decisions | `- D-001: …` and `  - ADR: <path>` | architecture check |
| Risks | `- R-001: …`, `  - Mitigation:`, `  - Rollback:` | risky tasks need a rollback |
| Contracts | `- C-001: openapi\|json-schema\|graphql <path>` | `gate.spec-contracts` |
| Task fields | `  - Effort: S\|M\|L\|XL`, `  - Risk: R-001`, `  - Rollback: …` | critical path, risk |

The lock is now `spec-lock/v2`. v1 locks are still read, so existing locks keep working. v2 also
records:

- the constitution digest;
- the analysis (score, readiness, missing checks);
- the selected roles;
- for a change lock, the change and base digests.

Schemas: `catalog/schemas/spec-{lock,context,state,baseline,discovery}.schema.json`.

## 2. Requirement analysis (`spec analyze <id>`)

The analysis is deterministic: every finding comes from the text, and no model is called. Findings
are warnings, so they never block a lock on their own. `gate.spec-quality` decides what blocks.

| Finding | Meaning |
|---|---|
| `W_SPEC_KIND` | a performance, security or availability statement is written as FR |
| `W_SPEC_VAGUE` | words such as "fast", "easy", "user-friendly" with no number |
| `W_SPEC_CONTRADICTION` | a negated twin of another requirement, the same metric with two numbers, or a requirement that is also out of scope |
| `W_SPEC_ASSUMPTION_OPEN` | an assumption without `Confirmed:` |
| `W_SPEC_NO_CONTRACT` | a requirement or task builds an API (by text or by file path) and the spec names no contract |
| `W_SPEC_UI_NO_DESIGN_GATE` | a UI task without a design gate |
| `W_SPEC_NO_ROLLBACK` | a migration, deletion or infrastructure task without a rollback |

The score is a weighted checklist with 16 checks. Among them: scenarios, named tests, a failure
path, an actor, NFRs, measurable wording, scope boundary, open questions, assumptions, contradictions,
task coverage, files, rollback, contracts and UI states. A check that does not apply (for example
contracts when nothing builds an interface) is left out of the score. Readiness is `ready`,
`needs-clarification` or `not-ready`, and any lock error makes it `not-ready`. The exit code follows
readiness, so CI can use it. The analysis also lists the open questions and
the clarification gaps whose answers change the outcome.

## 3. Plan (`spec analyze`, `spec roles`)

From the spec's tasks, `spec analyze` computes the following (`spec plan` still locks and orders as
before, and records the roles and the analysis in the lock):

- **Waves:** tasks with no unmet `After:` run in the same wave.
- **Critical path:** in effort points when every task has `Effort:`, otherwise in task count.
- **Work packages:** one per requirement, listing the tasks that cover it.
- **Roles:** nine roles, each mapped to an installed catalog agent. Roles are picked by reasons found
  in the spec, and `spec roles <id>` prints those reasons.

| Role | Agent |
|---|---|
| Analyst | `agent.analyst` |
| Architect | `agent.architect` |
| UX | `agent.designer` |
| Security | `agent.security-auditor` |
| Backend | `agent.backend` |
| Frontend | `agent.frontend` |
| QA | `agent.qa` |
| DevOps | `agent.operator` |
| Reviewer | `agent.reviewer` |

## 4. Three workflows (`spec workflow <greenfield|brownfield|change> [id]`)

The command prints the steps and marks the ones whose files already exist.

- **Greenfield**
  1. `spec constitution` writes the project principles, and later locks record their digest.
  2. Then: specify → analyze → plan → implement task by task → verify.
- **Brownfield**
  1. `spec discover` writes `.ai-agent-setup/spec/discovery.json`: modules, languages, entry points,
     existing tests and gates.
  2. `spec baseline` writes `baseline.json`: the gate statuses before the work starts.
  3. `spec impact --files …` or `spec impact --since <ref>` reuses the impact engine.
  4. Then the common steps.
- **Change-driven**
  1. `spec change propose <spec> --id <change> "<why>"` writes `specs/<spec>/changes/<change>/change.md`
     with ADDED, MODIFIED and REMOVED deltas plus its own tasks.
  2. `review` checks the deltas against the living spec and the base digest. If the living spec
     changed since the proposal, it reports `E_CHANGE_BASE_STALE`.
  3. `apply` locks the change and keeps an authority copy.
  4. `verify` runs `gate.spec-trace`, `gate.spec-change` and the task gates. It requires the
     untouched living requirements to keep passing, and on PASS it records the commit and digests.
  5. `archive` accepts only a fresh verification for the same commit and digests. It merges the
     deltas into `spec.md`, moves the folder to `changes/archive/<date>-<id>`, appends to
     `history.md` and re-locks.

## 5. Context engineering

- **`spec context <id> <task> [--budget bytes]`:** writes `.ai-agent-setup/spec/context/<id>/<task>.json`.
  - The package holds the task, its requirements and scenarios, the MUST principles, the
    contracts, decisions and risks it touches, its file list, and the tasks it waits for.
  - The default budget is 12 KiB.
  - When the budget is tight, the lowest-priority items are dropped and listed. The task, its
    acceptance and the MUST principles are never dropped.
- **`spec checkpoint <id> <task> <state> --reason "…"`:** records progress in
  `.ai-agent-setup/spec-state/<id>.json`.
  - A checkpoint is a claim, not evidence. `gate.spec-tasks` checks it: a `done` task must have its
    files present, `blocked` fails, and `deferred` stays NOT_VERIFIED.
- **`spec resume <id>`:** prints the next runnable tasks, the blocked ones, the context packages that
  are stale, and whether `spec.md` changed after the lock.
  - A package is stale when the lock, the constitution or one of its files changed since it was
    built.

## 6. Gates

All four return only PASS, FAIL or NOT_VERIFIED. None of them is required by a profile. Add them to
`.ai-agent-setup/gates.json` to require them.

| Gate | PASS | FAIL | NOT_VERIFIED |
|---|---|---|---|
| `gate.spec-quality` | each locked spec scores ≥ threshold (default 80), is not `not-ready`, and has no contradiction | below threshold, `not-ready`, or a contradiction | no locked spec; `spec.md` changed after the lock; the lock differs from its authority copy |
| `gate.spec-contracts` | every named contract exists and parses as its kind (OpenAPI/Swagger with `paths`; JSON Schema compiled by Ajv; GraphQL or protobuf declaring at least one type, which is a light check and not a full parse) | missing, unparseable or outside the project | no spec names a contract |
| `gate.spec-tasks` | every task is recorded `done` and its files exist | a task is `blocked`, or `done` with files missing | a task is pending, in progress or deferred |
| `gate.spec-change` | every active change reviews clean and its lock equals the authority copy | review errors, or the change lock was edited after apply | no active change, or not applied yet |

**Tamper resistance.** Spec Core keeps authority copies of the locks under `.ai-agent-setup/`, and
sandboxed agents can only read that directory. Change locks follow the same rule:
`.ai-agent-setup/spec-change-locks/<spec>--<change>.json`. As a result:

- an agent that edits `change.lock.json` or `spec.md` gets FAIL or NOT_VERIFIED, never PASS;
- an agent cannot drop a scenario to turn a FAIL into a PASS without a new signed lock.

## 7. Agent adapters (`spec agents [--host …] [--force]`)

The same instruction body is written for each host. Each file carries a marker with the digest of
that body, so `spec agents` reports every file as current, outdated, edited (changed by hand, and
left alone unless `--force`) or unmanaged.

| Host | File |
|---|---|
| Claude Code | `.claude/skills/spec-driven/SKILL.md` |
| Codex | `.agents/skills/spec-driven/SKILL.md` |
| Cursor | `.cursor/rules/spec-driven.mdc` |
| Windsurf | `.windsurf/rules/spec-driven.md` (`trigger: model_decision`) |

The Windsurf front matter comes from general knowledge and has not been checked against Windsurf's
current documentation.

## 8. Design link

`spec.md` UI facets (Screens, States, Roles) feed the UX role and `W_SPEC_UI_NO_DESIGN_GATE`. The
design gates themselves belong to Design Core (ADR-019) and are unchanged here.

## 9. Benchmark (before = main `87bfa9b`, after = this branch)

`npx tsx tests/benchmark/spec-intelligence/run.ts --before <extracted 87bfa9b> --out <file>` runs both
implementations of `src/core/spec` on the same 8 fixtures. Every number is computed from the fixtures:
no model is called and nothing is estimated. The raw output is in
[`benchmarks/spec-intelligence.json`](benchmarks/spec-intelligence.json), and
`tests/benchmark/spec-intelligence.test.ts` re-checks the "after" numbers in CI.

What each column means:

- **Seeds caught:** known defects injected into a clean spec, for example a missing failure scenario,
  an NFR without a number, a contradiction, an unconfirmed assumption, an API without a contract, a
  risky task without rollback, or a UI requirement without states. A seed counts as caught when a new
  diagnostic appears.
- **Change seeds:** defects injected into a change document. The "before" implementation has no
  change review.
- **Context:** the mean size of a per-task package compared with the whole spec.

| Scenario | Lockable before / after | Readiness after | Spec seeds caught before / after | Change seeds caught before / after | Plan after | Context per task / spec | Resume correct | Check ms before / after |
|---|---|---|---|---|---|---|---|---|
| s1 SaaS mới từ yêu cầu nghiệp vụ | yes / yes | 100 ready | 5/11 / 11/11 | - | 3 waves, path 5 pts, 3 WP, 6 roles | 1282/2324 B (0.55) | - | 0.023 / 0.09 |
| s2 Feature vào codebase React/Node | yes / yes | 96 ready | 4/13 / 13/13 | - | 3 waves, path 5 pts, 3 WP, 8 roles | 1409/2149 B (0.66) | - | 0.016 / 0.07 |
| s3 Thay đổi API nhiều module | yes / yes | 92 ready | 3/5 / 5/5 | 0/5 / 5/5 | 2 waves, path 2 tasks, 2 WP, 5 roles | 911/1110 B (0.82) | - | 0.01 / 0.039 |
| s4 Refactor giữ behavior | yes / yes | 92 ready | 0/0 / 0/0 | 0/2 / 2/2 | 2 waves, path 2 tasks, 2 WP, 5 roles | 911/1110 B (0.82) | - | 0.011 / 0.044 |
| s5 Hệ thống nghiệp vụ phức tạp | yes / yes | 95 ready | 5/11 / 10/11 | - | 5 waves, path 10 pts, 7 WP, 8 roles | 1202/3597 B (0.33) | - | 0.026 / 0.155 |
| s6 UX/UI + permission + workflow | yes / yes | 91 ready | 4/12 / 12/12 | - | 3 waves, path 5 pts, 4 WP, 7 roles | 1476/2821 B (0.52) | - | 0.018 / 0.077 |
| s7 Task dài, checkpoint/resume | yes / yes | 100 ready | 3/5 / 5/5 | - | 4 waves, path 8 pts, 3 WP, 4 roles | 783/2001 B (0.39) | 5/5 | 0.013 / 0.076 |
| s8 Nhiều agent, task phụ thuộc | yes / yes | 100 ready | 5/11 / 11/11 | - | 3 waves, path 5 pts, 4 WP, 9 roles | 942/2681 B (0.35) | - | 0.02 / 0.088 |

Totals:

- Spec seeds caught: 29/68 before, 67/68 after.
- Change seeds caught: 0/7 before, 7/7 after.
- The one miss is s5 `api-no-contract`. That spec's API work is named only in a file the requirement
  and task text do not point to, so the API-detection heuristic cannot see it. The test pins it as a
  known miss.
- **Speed:** a check got slower, from about 0.01–0.03 ms to 0.04–0.16 ms per spec (median of 25 runs on
  one machine). That is still far below a millisecond.

**What this benchmark does not measure.** These are not reported as numbers, because none were
measured:

- quality of the code an agent writes;
- the rate of tasks completed against acceptance criteria by a real agent;
- regression in a real repository;
- time and cost with a model;
- seeded defects in s4 (a refactor spec), which has none by design.

The mission's metric "Requirement-to-code traceability" is enforced by `gate.spec-trace` (Spec Core);
this change adds change-level tracing, which the e2e tests cover. The fixtures and the seeds were
written by the same author as the analysis, so this is a regression check of the heuristics, not an
independent evaluation.

## 10. Provenance

Ideas were taken from the projects below, and no code was copied (see
`SDD-SOURCES-RESEARCH.md` in the audit folder):

- **Spec Kit** (`github/spec-kit` `2a559c5`, MIT): constitution, requirement checklist, a small
  number of clarifying questions.
- **OpenSpec** (`7413e41`, MIT): change folders with ADDED, MODIFIED and REMOVED deltas, archive into
  the living spec, binding to the base.
- **GSD** (`bdcaab2`, MIT): waves, checkpoint and resume, fresh context per task.
- **BMAD Method** (`c978bf8`, MIT; the name is a trademark and is not used in this toolkit): role
  handoffs with inputs, outputs and criteria.
- **moai-adk** (`1176c97f`, Apache-2.0): freshness of a verification bound to the commit and the
  digests. Since no code was copied, no NOTICE is needed.

## 11. ADR-018 addendum (proposed)

- **Decision:**
  - Spec Core gains requirement analysis, `spec-lock/v2` (v1 still read), change deltas with
    authority-copied change locks, per-task context packages, task state, and four gates.
  - The model still only proposes text. Every verdict is computed.
  - Checkpoints are claims, which `gate.spec-tasks` checks against files and `gate.spec-trace` checks
    against evidence.
- **Not done:**
  - RENAMED deltas.
  - A lint-baseline ratchet.
  - Must-have checks on the diff.
  - Parsing of commit trailers: the instruction tells the agent to add them, but nothing reads them.
  - Runs with real agents.
- **Compatibility:**
  - v1 locks verify unchanged.
  - Specs without the new sections lock as before.
  - The new gates are not in any profile.
