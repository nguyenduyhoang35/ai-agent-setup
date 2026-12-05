# 20. Engineering foundation: Base Code, Base Source Code, team roles and delivery modes

The engineering foundation gives a coding agent two things it would otherwise make up for each task.
The first is the standards the code must follow (Base Code). The second is verified code it can reuse
instead of writing again (Base Source Code). Every reusable piece has a license, a provenance record
and test evidence. The foundation also defines the engineering roles that use these pieces, and the
delivery modes that order the work.

It is a preview on the branch `feature/engineering-foundation` and is not part of release 2.1.2.
The user guide is [docs/guides/engineering-foundation.md](../guides/engineering-foundation.md).

## 1. What was added, and what was reused

| Need | Reused | Added |
|---|---|---|
| Entry metadata, validation | JSON Schema validator of the catalog (`src/registry`) | `foundations/schemas/foundation.schema.json`, kinds Standard, Implementation, Template |
| Search | Text index of context intelligence (`searchIndexes`) | Registry search over names, descriptions, tags and bodies |
| Project facts | `detectProject` | `core/foundation/project-facts.ts`: versions from manifests, the stack and its architecture signals |
| Running tests | The repository's vitest for Node; system Python and Maven | `verifyImplementation`, which records evidence bound to a digest of the source |
| Quality gates | Gate engine, evidence store, profiles | `gate.foundation-standards`, `gate.foundation-provenance`, `gate.license-compliance` (opt-in) |
| Agents | The 9 canonical catalog agents (`aliasOf: null`) | 18 roles over them (`core/team/roles.ts`); no new agent |
| Workflows | Catalog workflows `wf.*`, spec, plan, run, gates | 8 delivery modes mapping stages to those (`core/team/workflow.ts`); no new engine |
| Context | Context pack assembler and budget | A `foundation` category, narrowed by `--role` |

Layering is unchanged: `cli → app → core`. The registry loader lives in `app`, because `registry`
may not import `core` (`tests/architecture/dependency-rules.test.ts`). The quality gates get project
data through the `FoundationSource` interface, which `app` passes to them.

## 2. Registry

`foundations/` holds the entries:

- `standards/`: 21 standards (`std.*`), each with a body, the catalog rules it builds on, the standards
  it extends, and machine checks (`boundary`, `forbidden-pattern`, `required-file`) or `manual` checks.
- `source/`: 8 implementations (`impl.*`). Six are TypeScript, one Python, one Java. Each has its
  source, tests, an example, a README and a `foundation.yaml`.
- `templates/`: 7 templates (`tpl.*`) that point at the project templates `create` already ships.
  They are marked `unverified`, with provenance confidence 0.6.
- `evidence/`: one test record per implementation.

Every entry declares its version, lifecycle, owner, `appliesTo` (languages, framework version ranges,
architectures, signals), its SPDX license, provenance (origin, source, author, confidence),
dependencies with their licenses, security status, quality status and deprecation.

`foundation validate` fails when:

- an id is used twice;
- a reference (`dependencies.foundations`, `replacedBy`, `extends`, catalog rules) is missing;
- the lifecycle and the deprecation record disagree;
- an entry's own license is not allowed outright;
- a dependency's license is denied.

A dependency license that needs review is a warning.

## 3. Trust: license, provenance, evidence

**License policy** (`core/foundation/license.ts`):

| License class | Decision |
|---|---|
| Permissive | allow |
| Weak copyleft, unknown | review |
| Strong copyleft, source-available | deny |

An SPDX `OR` takes the best alternative; an `AND` takes the worst part.

**Evidence.** `foundation verify --record` runs each implementation's tests and writes the result,
command, environment and the last 40 lines of output. Secrets are redacted, and local paths become
`<work>`, `<package>`, `<tmp>`, `~` and `<user>`.

The record is bound to a sha256 digest of the implementation directory, without `foundation.yaml` and
`README.md`. When the source changes, the record is stale and the implementation counts as untested.

A missing toolchain gives NOT_VERIFIED, never PASS. For Node, the runner must be installed in the
package. A consumer install without dev dependencies therefore reports NOT_VERIFIED instead of fetching
vitest from the network (`npx --no-install`).

The `quality.status` an entry claims is not trusted: selection uses the recorded evidence only.

**Security status.** Every entry is `unreviewed`. Nothing in this branch is security-reviewed, and no
entry may claim `reviewed` without a named reviewer.

## 4. Selection (Foundation Intelligence)

`selectFoundations` ranks the registry for a task and a project. It reads only local files: it does
not fetch or run code, and it never pulls code from the Internet.

- **Relevance:** the registry search score, divided by the best hit's score.
- **Fit:** language, framework version range, architecture and signals against the project facts.
- **Evidence:** pass 1, stale or none lower.
- **Score:** 0.45·relevance + 0.35·fit + 0.2·evidence.

An entry is rejected, with the reason, when:

- its stack does not match;
- its license is denied, or needs review;
- it is deprecated;
- its tests have not passed on the current source. `--allow-unverified` accepts it, with a caution.

Baseline standards (tag `baseline`) are always considered for the stack. Every accepted entry lists its
reasons and cautions.

## 5. Applying and adopting

- **`foundation adopt <std…>`** records standards in `.ai-agent-setup/foundations.lock.json`.
  `foundation check` and `gate.foundation-standards` then run their checks.
- **`foundation apply <impl>`** copies an implementation's files into the project:
  - it adopts the standards the implementation depends on;
  - it refuses to overwrite a changed file unless `--force` is given;
  - it records each file's digest in the lock, and the install journal can roll it back.
- **`foundation status`** lists:
  - applied files that were edited later (drift);
  - newer registry versions;
  - deprecations.

## 6. Quality gates

All three gates are opt-in: a profile or `gates run --gate` must name them. Each writes `summary.json`
evidence.

| Gate | PASS | FAIL | NOT_VERIFIED |
|---|---|---|---|
| `gate.foundation-standards` | Every machine check of the adopted standards passes | A check with severity error fails | No standard adopted |
| `gate.foundation-provenance` | Every applied implementation is in the registry, with an allowed license and passing evidence on the applied digest | A denied license, or failing evidence | A license under review, an entry not in the registry, no or stale evidence, or a missing file |
| `gate.license-compliance` | Every production package in `package-lock.json` / `npm-shrinkwrap.json` (v2/v3) has an allowed license | A denied license | A license under review, a v1 or unreadable lockfile, or another ecosystem's manifest (not read) |

Applied files edited later are listed by the provenance gate but do not fail it. Editing reused code is
allowed, as long as the review explains the edit.

## 7. Team roles

The 18 roles in `core/team/roles.ts` are played by the 9 canonical catalog agents:

| Agent | Roles |
|---|---|
| `agent.analyst` | Project manager, business analyst |
| `agent.architect` | Solution architect, software architect |
| `agent.implementer` | Frontend, backend, fullstack, mobile, database and data engineers |
| `agent.tester` | QA engineer, performance engineer, test automation engineer |
| `agent.operator` | DevOps engineer |
| `agent.security-auditor` | Security engineer |
| `agent.designer` | UI/UX designer |
| `agent.writer` | Technical writer |
| `agent.reviewer` | Code reviewer |

A role is a briefing for an agent, not a new agent. Each role has:

- a mission and its responsibilities;
- its expertise;
- its inputs and outputs;
- tools: toolkit commands;
- skills, rules and standards: catalog and registry ids;
- constraints;
- delegation and escalation;
- quality criteria;
- a handoff contract: who it hands to, what it delivers, and when it is done.

All roles share one constraint: none may mark its own work PASS without independent evidence.

A role that matches a spec role (`core/spec/roles.ts`) is played by the same canonical agent. Tests
check this, and check that every skill, rule, standard, tool, delegation and handoff target exists.

## 8. Delivery modes

`core/team/workflow.ts` defines eight modes:

- greenfield, brownfield, feature, change;
- bugfix, refactor, perf, security.

Each mode is a list of stages. A stage names:

- the roles that do it;
- the catalog workflow (`wf.*`) that guides it;
- the toolkit commands it runs;
- the gates whose result closes it;
- its exit condition.

Modes are data, not an engine: spec, plan, run and gates execute the work. Every mode ends with an
independent review stage, and a NOT_VERIFIED gate keeps its stage open.

`planTeam(mode, task)` adds roles the task needs, using words in the task. For example, "RBAC" adds
the security engineer to design and review, and "slow" adds the performance engineer. It also says
which word added each role. `team plan` then gives each role the standards and verified
implementations that fit its area.

## 9. Context integration

Context packs gain a `foundation` category, with a 5 % guaranteed share. That category holds:

- verified implementations to reuse, with license and test state (reliability `verified` only when
  the recorded tests passed on the current source);
- the project's adopted standards;
- up to five matching standards.

With `context pack --role <role>`, the category is narrowed to what that role works from:

- an analyst gets the analyst's standards and no code;
- a backend engineer gets backend implementations, not frontend ones.

Adding the category changes the share arithmetic of every pack: the other categories' guaranteed
shares shrink by about 5 % when the foundation category has items. Shares not used by a category are
still shared out by score.

## 10. Benchmark

`tests/benchmark/foundation/` runs 10 scenarios through 4 arms. It is deterministic and calls no model.
Three runs gave identical results; they are in [benchmarks/foundation.json](benchmarks/foundation.json).
Run it with `npx tsx tests/benchmark/foundation/run.ts`.

**Arms:**

| Arm | What the agent is handed |
|---|---|
| baseline | No foundation |
| keyword | `foundation search` |
| select | `foundation select` |
| role-pack | The foundation category of `context pack --role` |

**Scenarios:**

- five TypeScript backend tasks;
- one React task;
- one Python task;
- one Java task;
- one task with no fitting implementation;
- one Go task, where no Go implementation exists.

The ground truth was written before any arm ran: the implementations to reuse, the standards required,
and the implementations that would be wrong for the stack. It was written by the toolkit's author, so
it carries that bias. An independent set is still needed.

| Arm | Impl. precision | Impl. recall | Reuse rate | Required standards found | Wrong-stack code | Code handed over when none fits | Median tokens |
|---|---|---|---|---|---|---|---|
| baseline | – | 0 | 0 | 0 | 0 | 0 | 0 |
| keyword | 0.2 | 1 | 1 | 0.667 | 8 | 5 | 307 |
| select | 0.348 | 1 | 1 | 0.667 | 0 | 2 | 388 |
| role-pack | 0.4 | 1 | 1 | 1 | 0 | 2 | 189 |

Tokens are estimated as bytes / 4. No arm handed over an implementation whose license is not allowed.

What the numbers support:

- Selection removes other-stack code that keyword search hands over.
- The role pack removes another area's code, for example frontend code in a backend task. It also
  finds every required standard, at about half the text of `select`.

What they do not support:

- Precision is low in every arm. Relevance is relative to the best hit, so a task that nothing fits
  (S09) still gets the two closest implementations.
- Fixing this needs an absolute threshold, tuned on scenarios other than these ten, to avoid fitting
  the benchmark.

**NOT_VERIFIED:** development time, rework, coordination between agents, and the quality of the code
an agent writes with this context. These need runs of a model or of people, and none was made.

## 11. Known limits

- Templates are unverified: their projects are not built in CI from the registry.
- No entry is security-reviewed. Windows is not verified for `foundation verify`.
- There is no Go and no Gradle toolchain here. Only npm lockfiles are read by the license gate.
- `detectProject` still finds Django and Flask by substring. The foundation's own facts reader matches
  whole names.
- Selection lists broad standards for most tasks. Precision is discussed in §10.
## 12. ADR-027: An engineering foundation registry beside the catalog, roles over existing agents (proposed)

- **Status:** proposed. A person decides; this document does not approve it.
- **Context:**
  - Agents rewrite code the team already has and follow standards that change from task to task.
  - The mission asks for:
    - Base Code standards per project profile;
    - verified reusable source with license, provenance and evidence;
    - 18 engineering roles and 8 delivery modes.
  - It also forbids:
    - a new workflow engine;
    - agents created only to raise the count;
    - pulling code from the Internet into production;
    - any claim of improvement without a benchmark.
- **Decision:**
  1. A separate registry (`foundations/`) with its own schema and three kinds: Standard, Implementation,
     Template. The catalog and its digest stay unchanged, so installed projects are not affected.
  2. Trust is computed, not declared:
     - an implementation counts as tested only when recorded evidence matches the digest of its current
       source;
     - license decisions follow an SPDX class policy;
     - security status stays `unreviewed` until a named person reviews.
  3. Selection is local and explainable: text relevance, stack fit and evidence, with reasons for every
     accept and reject. Nothing is fetched.
  4. Roles are briefings over the 9 canonical catalog agents, and modes are data over `wf.*`, spec, plan,
     run and gates. No agent and no engine is added.
  5. Three opt-in gates. They read the project through an interface that `app` provides, so `quality`
     does not import `app`.
  6. Context packs get a `foundation` category with a 5 % share. `--role` narrows it.
- **Alternatives considered:**
  - Put foundation entries in the catalog: rejected. It changes the catalog digest and the install plan
    of every project, and the catalog has no place for evidence.
  - One agent per role (18 agents): rejected. It adds agents with no new capability, and the mission
    forbids that.
  - A workflow engine for modes: rejected. Spec, plan, run and gates already execute stages.
  - Fetch reusable code from public registries at selection time: rejected. The code has unknown
    provenance, the step needs the network, and the mission forbids it.
  - Embedding search: rejected for now. There is no evidence that it beats lexical search on 37
    entries, and it would add a dependency.
- **Consequences:**
  - The package ships `foundations/` (117 files).
  - Context pack shares change slightly when foundation items exist.
  - Selection precision is low (§10), and an absolute relevance threshold is needed. That threshold
    must be tuned on scenarios other than the benchmark's.
- **Reversal:**
  - Remove the `foundations` entry from `package.json`, the `foundation` and `team` commands, the three
    gates and the context category.
  - Projects keep their lock file; nothing else reads it.
