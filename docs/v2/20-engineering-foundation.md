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
- **Topic test, for code:** relevance is relative, so it always finds something. An implementation or
  template is offered only when the task names its topic, an absolute test (`core/foundation/topic.ts`):
  - its topic words come from its name, description and tags;
  - function words, generic task verbs, layer words (api, backend, server…) and its own language and
    framework names do not count, because stack fit is judged apart;
  - words are folded to a crude stem: plurals are dropped and words are cut to 6 letters, so "errors"
    meets "error" and "paginate" meets "pagination";
  - the reasons name the matching words. `minTopicMatches` (default 1) sets how many are needed.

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
| `gate.license-compliance` | Every shipped package of every manifest's ecosystem has an allowed license | A denied license | A license under review, an unreadable or stale source, a declared dependency that is not installed, or a manifest no source covers |

`gate.license-compliance` reads one source per ecosystem, in this order (ADR-028):

1. An npm lockfile (`package-lock.json` / `npm-shrinkwrap.json`, v2/v3): production packages.
2. A CycloneDX JSON SBOM at `bom.json`, `sbom.json`, `bom.cdx.json`, `sbom.cdx.json`, `target/bom.json`,
   `target/classes/META-INF/sbom/application.cdx.json`, `build/reports/bom.json` or
   `build/reports/cyclonedx/bom.json`. Components are grouped by purl type, so one SBOM can cover Maven,
   PyPI, Go and others. `scope: excluded` components are skipped. An SBOM older than a manifest it covers
   is stale and read as a gap.
3. A Python virtualenv (`.venv` or `venv`): the `METADATA` of installed packages, walked from the runtime
   dependencies in `pyproject.toml` (PEP 621 or Poetry) or `requirements.txt` through `Requires-Dist`.
   Extras are not followed. With no declared dependencies, every installed package is read, and the
   reason says so.

The gate runs no tool, reaches no network and reads nothing outside the project (not `~/.m2`). A
manifest that no source covers (`pom.xml`, `build.gradle`, `go.mod`, `Cargo.toml` …) is NOT_VERIFIED,
and the reason names the command that produces a source, for example the CycloneDX Maven plugin.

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

`tests/benchmark/foundation/` runs scenarios through 4 arms. It is deterministic and calls no model.
There are two sets:

- **Held out:** 10 scenarios (`scenarios.ts`). They judge selection and are never used to tune it.
  Results: [benchmarks/foundation.json](benchmarks/foundation.json); three runs gave identical results.
- **Tuning:** 14 other scenarios (`tuning-scenarios.ts`), 6 of them with nothing that fits. The topic
  test was chosen and tuned on these only. Results:
  [benchmarks/foundation-tuning.json](benchmarks/foundation-tuning.json).

Run them with `npx tsx tests/benchmark/foundation/run.ts [--set tuning]`.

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

The ground truth of each set was written before any arm ran on it: the implementations to reuse, the
standards required, and the implementations that would be wrong for the stack. The toolkit's author
wrote both sets, so they carry that bias. An independent set is still needed.

**Held-out set, with the topic test:**

| Arm | Impl. precision | Impl. recall | Reuse rate | Required standards found | Wrong-stack code | Code handed over when none fits | Median tokens |
|---|---|---|---|---|---|---|---|
| baseline | – | 0 | 0 | 0 | 0 | 0 | 0 |
| keyword | 0.2 | 1 | 1 | 0.667 | 8 | 5 | 307 |
| select | 0.571 | 1 | 1 | 0.667 | 0 | 0 | 296 |
| role-pack | 0.727 | 1 | 1 | 1 | 0 | 0 | 142 |

Before the topic test, on the same set: select had precision 0.348, handed code over twice when none
fitted, and used a median of 388 tokens; role-pack had 0.4, also twice, and 189 tokens.

**Tuning set:**

| Arm | Impl. precision | Impl. recall | Code handed over when none fits | Median tokens |
|---|---|---|---|---|
| keyword | 0.182 | 1 | 17 | 300 |
| select, before → after | 0.276 → 0.7 | 1 → 0.875 | 10 → 0 | 421 → 250 |
| role-pack, before → after | 0.381 → 0.875 | 1 → 0.875 | 7 → 0 | 148 → 92 |

How the rule was chosen:

- **Criterion, fixed before tuning:** offer no code when nothing fits, then keep the highest recall,
  then the highest precision.
- **Values tried, on the tuning set only:** 1 or 2 topic words. Two words gave higher precision
  (0.857) but recall 0.75; one word was kept.
- **A first version** also dropped words found in the topics of more than 20 % of the entries. A unit
  test showed that this removes the topic itself when several entries share it, for example RBAC for
  TypeScript and for Java. It was replaced by the fixed list of layer words. On the tuning set the
  replacement raised select precision from 0.636 to 0.7, at the same recall.
- **The held-out set was run twice:** once after the first version, and once after the replacement and
  a fix that stops "TypeScript" from leaving the words "type" and "script". Both runs gave the numbers
  above. Nothing was changed because of the held-out numbers.

Tokens are estimated as bytes / 4. No arm handed over an implementation whose license is not allowed.

What the numbers support:

- Selection removes other-stack code that keyword search hands over.
- The role pack removes another area's code, for example frontend code in a backend task. It also
  finds every required standard, at about half the text of `select`.

What they do not support:

- Matching is lexical. A task phrased in other words is missed: T01 says "owner" and "admins", while
  the RBAC entry says "own" and "roles". The crude stem also links unrelated words, so "access control"
  meets the request helper's "abort-controller". This is why `select` still offers it in backend tasks.
  Words that are common in compound terms also link: "role-based" meets the logger's "key-based
  redaction".
- With 8 implementations, both sets are small. One more hit or miss moves precision by about 0.1.

**NOT_VERIFIED:** development time, rework, coordination between agents, and the quality of the code
an agent writes with this context. These need runs of a model or of people, and none was made.

## 11. Known limits

- Templates are unverified: their projects are not built in CI from the registry.
- No entry is security-reviewed. Windows is not verified for `foundation verify`.
- There is no Go and no Gradle toolchain here.
- License gate (§6):
  - SBOM freshness is judged by file time. A copied or checked-out SBOM can look fresh.
  - A virtualenv can differ from what ships. Prefer an SBOM from the build when both exist.
  - The TOML reading is minimal: inline tables and multi-line strings in dependency lists are not parsed.
  - Packages that only declare the classifier "BSD License" go to review: the variant is unknown.
  - Go, Cargo, Composer, Ruby and Gradle projects need an SBOM.
- `detectProject` still finds Django and Flask by substring. The foundation's own facts reader matches
  whole names.
- Selection lists broad standards for most tasks. The topic test applies to code only.
- Code selection is lexical (§10): synonyms are missed, and the crude stem can link unrelated words.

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
  - Code is offered only when the task names its topic (§4). This rule was tuned on a separate set,
    and the benchmark's scenarios stay held out (§10).
- **Reversal:**
  - Remove the `foundations` entry from `package.json`, the `foundation` and `team` commands, the three
    gates and the context category.
  - Projects keep their lock file; nothing else reads it.

## 13. ADR-028: License inventory from files the build already produces (proposed)

- **Status:** proposed. A person decides; this document does not approve it.
- **Context:** `gate.license-compliance` read only npm lockfiles. Python and Java projects always got
  NOT_VERIFIED, so the gate said nothing for most backends.
- **Options:**
  1. Run each ecosystem's tool (`mvn`, `pip-licenses`, `go-licenses`) inside the gate.
  2. Read the local caches (`~/.m2`, the pip cache).
  3. Read files in the project: a CycloneDX SBOM, which every ecosystem's build can produce, and the
     project's own virtualenv.
- **Decision:** option 3. One SBOM reader covers every ecosystem with a purl. The virtualenv covers
  Python projects that have no SBOM yet.
- **Why not 1:** running build tools from a gate executes project code and plugins, needs the network,
  and makes the result depend on the machine.
- **Why not 2:** caches outside the project hold versions the project does not use, and reading them
  leaves the project boundary.
- **Consequences:**
  - A project without an SBOM or virtualenv stays NOT_VERIFIED, with the command to produce one.
  - Freshness is a heuristic (file time). The limits are listed in §11.

