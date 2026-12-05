# 19. Context intelligence: impact, context packs, large output and session state

Context intelligence decides what a coding agent should know for a change, and keeps what it does not
need out of the conversation. It is a preview, on the branch `feature/context-intelligence`, and is not
part of release 2.1.2. Its user guide is [docs/guides/context-intelligence.md](../guides/context-intelligence.md).

It was built after studying two projects: Graphify (a code knowledge graph) and context-mode (a runtime
that keeps tool output out of the context window). Neither is a dependency, and no code was copied from
either (§9).

## 1. Architecture before and after

**Before.** The toolkit already had the parts context work needs, used separately:

| Part | What it did |
|---|---|
| `repo-index` | Incremental import graph keyed by file digest (`.ai-agent-setup/index/repo-index.json`) |
| `core/project-intelligence` | Graph, modules, `relatedFiles`, `analyzeImpact` (tests matched by file name) |
| `core/memory` + `app/memory` | Decisions, conventions and anti-patterns approved by a person, signed, with evidence |
| `core/spec/context.ts` | Per-task context package for a locked spec, with a 12 KB budget and a staleness digest |
| `app/handoff.ts` | Where work stands: commit, changed files, specs, runs, memory, next steps |
| Policy hook | Checks every shell command and file write the agent makes |

Two gaps:
- **No single impact answer.** Nothing in the toolkit answered "what does this change reach, which tests
  prove it, and which decisions apply" in one call, across files that are not part of a spec.
- **Output and sessions.** A command's large output went into the conversation whole, and nothing
  recorded what was tried during a session.

**After.** One layer sits between Spec Intelligence and the planner, and reuses everything above:

```
User request → Spec Intelligence → Context Intelligence → Planner → Agent runtime → Quality gates → Verification → Delivery
                                     │
           ┌─────────────────────────┼──────────────────────────────┐
           │ Retrieval               │ Assembly                     │ Session
  Code Graph Provider          Context Assembler           Context Runtime Provider
  (builtin: repo-index +       (budget, shares, quality,   (context run: stored outputs,
   symbols; graphify: read-     stale/contradiction,        BM25 search, journal)
   only graph.json)             left-out + retrieve hint)          │
           │                         │                       handoff session section
  Project memory + decision fields (alternatives, trade-offs, supersedes; derived state)
```

| Component (mission §5) | Where | New or reused |
|---|---|---|
| A. Code Graph Provider | `src/app/context/graph.ts` (built-in), `graphify.ts` (external, read-only) | New contract (`CodeGraphProvider`); built-in reuses `repo-index` and adds symbols |
| B. Context Runtime Provider | `src/app/context/outputs.ts`, `journal.ts` | New |
| C. Project Memory | `src/core/memory`, `src/app/memory.ts` | Reused unchanged in behaviour |
| D. Decision Memory | same, with optional `alternatives`, `tradeoffs`, `supersedes` and `decisionStates()` | Extended, not duplicated |
| E. Retrieval Engine | `src/app/context/intel.ts` (`contextImpact`, candidates), `core/context-intel/text-index.ts` (BM25) | New, over the existing stores |
| F. Context Assembler | `src/core/context-intel/assemble.ts`, `quality.ts` | New; spec context packages are one of its inputs |

Rules kept from earlier decisions:
- **No new engines.** There is no new planner, runtime, task engine, gate engine or memory store.
  `context pack --spec` takes the existing spec context as one input.
- **Advice, not decisions.** Memory and packs only inform the agent. They never change code or decide a gate.
- **Host-agnostic.** Everything is a CLI command with `--json`. No host plugin, MCP server or hook is
  needed, so Claude Code, Codex and any host with a shell use it the same way.

## 2. ADR-026: Context intelligence as a first-party layer with optional external providers (proposed)

- **Status:** proposed. A person decides; this document does not approve it.
- **Context:**
  - Agents waste context on large output and on reading files to find what a change touches.
  - Two external tools address this. Graphify (Apache-2.0, Python) builds a code graph, and context-mode
    (Elastic License 2.0, Node ≥ 24 for `node:sqlite`) offloads output through an MCP tool.
  - The mission forbids a hard dependency on either tool, and forbids copying code before its license and
    provenance are checked.
- **Decision:**
  1. A provider contract (`CodeGraphProvider`, `ProviderStatus`, `GraphSnapshot`, `ContextCandidate` in
     `src/core/context-intel/model.ts`). Every fact carries its provenance, how fresh it is, and the
     provider's confidence. Coverage is reported with plain limits, so a partial graph is never presented
     as complete.
  2. A built-in code graph from the existing repository index (imports, `extracted`) and top-level
     declarations found by pattern (`heuristic`), cached by file digest.
  3. An optional read-only Graphify adapter that reads `graphify-out/graph.json`. The toolkit never runs,
     installs or bundles Graphify. Model-generated items are left out by default.
  4. A built-in context runtime reached through the CLI (`context run -- <command>`). Because the agent
     calls it through its shell tool, the host's permission prompts and the policy hook see the command.
     The hook unwraps the command after `--` and checks it like any other command line.
  5. context-mode is not integrated. It is reported as a conflict when a configuration loads it.
  6. Lexical search (BM25 over line chunks), no vector database. Nothing showed that embeddings would help
     these scenarios, and they would add a dependency and a model download.
  7. Per-output files instead of a shared database: no lock, Node 20 support, and a corrupt file affects
     only itself.
- **Alternatives considered:**
  - Bundle or fork context-mode: rejected for its license (§9) and because its MCP tool runs code that the
    policy hook does not see.
  - Depend on Graphify: rejected because it needs Python 3.11+ and sends documents to a model unless run
    code-only. It stays optional, as a file the user generates.
  - SQLite FTS5: rejected because `node:sqlite` needs Node ≥ 24 and the package supports Node 20.
  - An MCP server for the runtime: rejected for now. A CLI works in every host and stays under the policy hook.
- **Consequences:**
  - Generated hook files change, because the command matcher now unwraps `context run`.
  - Two optional fields are added to handoff and memory records. Records without them are byte-identical
    and sign as before.
  - The built-in graph sees static imports only; calls and inheritance need an external provider.
- **Reversibility:** the commands are additive. Removing the feature leaves ignored state files under
  `.ai-agent-setup/context/` and `.ai-agent-setup/index/symbols.json`, which can be deleted.

## 3. Interfaces

### Provider contract (`src/core/context-intel/model.ts`)

| Type | Purpose |
|---|---|
| `Provenance` | `extracted` (parser), `heuristic` (pattern), `inferred` (concluded), `recorded` (person or run) |
| `Freshness` | `fresh`, `stale`, `unknown` |
| `GraphSnapshot` | provider id and version, build time, freshness and stale files, symbols, edges, `coverage` |
| `GraphCoverage` | files, languages, edge kinds it can produce, skipped files, `truncated`, `limits` (plain statements) |
| `CodeGraphProvider` | `status(root)`, `snapshot(root)`; must not run project code, reach the network or write outside the state directory |
| `ContextCandidate` | category, text, source, provenance, reliability, freshness, relevance, `complete`, `retrieve`, `contradicts`, `pinned` |

A new provider implements `CodeGraphProvider`. Its edges keep its own confidence (0–1). Anything it did
not read from code is `inferred`.

### Output formats

| Schema | Produced by |
|---|---|
| `context-impact/v1` | `context impact --json` |
| `context-pack/v1` | `context pack --json` |
| `context-output/v1` | the meta file of a stored output |
| `symbol-index/v1` | `.ai-agent-setup/index/symbols.json` |
| `handoff/v1` + optional `session` | `handoff write` (`catalog/schemas/handoff.schema.json`) |
| `memory-record/v1` + optional `alternatives`, `tradeoffs`, `supersedes` | project memory (`catalog/schemas/memory-record.schema.json`) |

### Quality score

`score = 0.5·relevance + 0.25·freshness + 0.25·reliability`, where:
- freshness: fresh 1, unknown 0.5, stale 0;
- reliability ladder: verified > extracted > recorded > heuristic > inferred > unverified.

Confidence is:
- **low** when the item is stale or contradicts another;
- **high** when it is fresh and at least recorded;
- **medium** otherwise.

### Assembly

The assembler works in two passes:
1. **Shares.** Each category gets a share of the budget: task .15, source .2, graph .15, decision .15,
   memory .1, session .1, output .1, evidence .05. Within its share, a category keeps its items best score
   first.
2. **Leftover.** Bytes a category did not use go to the remaining items by score.

Other rules:
- Pinned items (the task) are always kept.
- Stale items are left out unless asked for.
- Every left-out item is listed with its reason and its `retrieve` command.

## 4. Capabilities (mission §6)

| Capability | How | Limits |
|---|---|---|
| Impact analysis | Dependents to any depth with distance, dependencies, tests via imports then by name (JS/TS tests by the vitest/jest default naming), symbol users, approved decisions, areas, risk, owners; external call/inheritance edges when a Graphify graph exists | Static imports only in the built-in graph; symbol users are files that import the file and use the name (a re-export or a renamed import is missed) |
| Context quality scoring | §3 | Contradictions are structural: same title, different statement |
| Session handoff | Journal → `session` section (commands, exit codes, output ids, notes, blockers) → next steps | Claims of the session, not verification |
| Incremental indexing | Imports by size/mtime/sha (existing), symbols by sha; `context index --full` compares with a rebuild | — |
| Context budget manager | §3 | Bytes, not tokens; tokens are estimated as bytes/4 where reported |

## 5. Security

| Risk | Control |
|---|---|
| A command hidden from the policy | `context run` is a shell command the host and hook see. The matcher also checks the command after `--`, with `npx`, `npx -y` and `node` launchers (tests in `policy-engine.test.ts`) |
| Secrets written to disk | Output, command, label and every journal field are redacted before writing (each value separately, so redaction cannot break a JSON line); files mode 0600; directories ignored by git |
| Tampered stored output | sha256 in the meta file; a changed text is refused when read |
| Path traversal | Output ids are checked against a fixed pattern; all reads and writes go through `project-fs` (no link out of the project). Graphify paths that are absolute or leave the project are dropped |
| Untrusted graph file | Size cap 128 MB before parsing, schema version check, labels made printable and cut to 200 characters, Graphify ids not kept |
| Disk use | 64 MB of outputs, oldest removed first and reported; journal kept under 1 MB |
| Cross-project leakage | Every store is inside the project. The only read outside it is the context-mode check of the user's host configuration files, by name only; nothing from them is printed |
| Untrusted memory | Packs use only active, signed or committed entries, the same rule as `memory relevant`; superseded entries are excluded |

**Not changed:** the Claude Code hook matcher (`Bash|Write|Edit|MultiEdit|Read|Grep|Glob`) does not match
MCP tools. That gap is older than this work. It matters for tools like context-mode's `ctx_execute` and is
recorded as an open finding. Closing it changes the frozen security baseline, so it needs the owner's decision.

## 6. Benchmark

See §10, filled from `tests/benchmark/context-intelligence/run.ts`.

## 7. Test matrix

See §11.

## 8. Migration and compatibility

- **No action needed.** Existing projects keep working unchanged.
- **Records.** Memory records and handoffs without the new fields read, verify and sign as before (test:
  `should sign an entry without the new fields exactly as before`).
- **Generated files.** The hook files change because of the matcher, so `update` rewrites them.
- **Removing the feature.** Delete `.ai-agent-setup/context/` and `.ai-agent-setup/index/symbols.json`.

## 9. License and provenance

| Project | Commit studied | License | Use |
|---|---|---|---|
| Graphify (`Graphify-Labs/graphify`) | `32836e2` (v0.9.126) | Apache-2.0 | Read the documented `graph.json` format only. No code copied or bundled; Graphify is never run. Only nominative use of the name |
| context-mode (`mksglu/context-mode`) | `d4da3c7` (v2.2.7) | Elastic License 2.0 (MIT only from 2026-02-23 to 2026-03-03, before a rewrite) | Not copied, forked, bundled or run. Ideas re-implemented independently: keep output out of the conversation, search it, resume from a journal |

Both repositories were read as untrusted text; none of their code was executed. No dependency was added
(`package.json` is unchanged). This is a reading of the licenses, not legal advice. Distributing either
tool with the package would need a legal review first.

## 10. Benchmark results

**How it was run.** `npm run build`, then
`npx tsx tests/benchmark/context-intelligence/run.ts --commit c006cda --out <file>`, three times on one
machine (macOS 25.2, arm64, Node 24.21), engine at `dcf4dae`. `--commit` pins the `self` project and the
`git log` of S7, so adding commits does not move the numbers. Evidence: [benchmarks/context-intelligence.json](benchmarks/context-intelligence.json)
(run 1 whole, timings of all three runs). The precision, recall and byte figures were identical in the three
runs; timings below are the median of three. No number here comes from Graphify or context-mode.

**Ground truth.** The TypeScript compiler, not the toolkit's parser:
- module resolution as tsc does it, for dependencies and dependents;
- `findReferences` of the language service, for callers;
- for "a test to run", what vitest and jest collect by default (`*.test.*`, `*.spec.*`, `__tests__/`),
  not the toolkit's own `tests` area rule.

Only TypeScript and JavaScript files are judged. Decisions (S5) and session facts (S6) are labelled by hand
in `measure.ts`.

**Projects.**
- `small`: 13 files, fixture.
- `monorepo`: 1,040 files, 20 packages with `tsconfig` paths, chains up to 50 modules deep.
- `self`: this repository at `c006cda` (436 judged files, 547 indexed).

**Arms.**
- `baseline`: what an agent does without the engine (grep, read files, `git status`, all decisions, raw output).
- `codeGraph`: the built-in graph and impact only.
- `contextRuntime`: stored outputs, search, journal and handoff session.
- `full`: the context pack.

`n/a` means the arm has nothing to offer for that scenario. Tokens are bytes / 4, an estimate for comparing arms.

### Code scenarios (S1–S4)

| Scenario | Project | Baseline P / R, est. tokens | Code graph P / R, est. tokens |
|---|---|---|---|
| S1 dependencies of a module (40 samples) | small | 1 / 1, 237 | 1 / 1, 36 |
| | monorepo | 1 / 1, 8,248 | 1 / 1, 5,933 |
| | self | 1 / 1, 75,905 | 0.994 / 1, 1,140 |
| S2 callers of an exported function (30 samples) | small | 1 / 1, 261 | 1 / 0.9, 45 |
| | monorepo | 1 / 1, 1,793 | 1 / 0.875, 489 |
| | self | 0.763 / 1, 9,982 | 1 / 0.824, 559 |
| S3 impact: every dependent (30 targets) | small | 1 / 0.429, 82 | 1 / 1, 233 |
| | monorepo | 0.506 / 0.031, 14,525 | 1 / 1, 12,373 |
| | self | 0.698 / 0.066, 4,542 | 1 / 1, 23,211 |
| S4 related tests | small | 1 / 0.4 | 1 / 1 (imports) |
| | monorepo | – / 0 | 1 / 1 |
| | self | 0.778 / 0.006 | 1 / 1 (imports); 0.998 / 1 with name matches |

The context runtime and the pack arms are `n/a` for S1–S4; the pack uses the same graph.

Reading the table:
- **S1 self.** The one false positive is `src/core/design/catalog.ts → data/uupm.json`. That is a real JSON
  import, but the oracle only judges TS/JS files, so it is a judging artefact, not a wrong edge.
- **S2 recall.** Callers are below 1 in every project. The misses are calls through a re-export or a
  renamed import (known limit, §4). The baseline grep finds every caller, but on `self` with 23 false
  positives and about 18× the tokens.
- **S3.** The baseline is one grep for the module name in import lines, so it finds direct importers only.
  The graph walks every depth. It costs more tokens than the baseline on `self` because it returns
  1,898 dependents where the baseline returns 179 lines.
- **S4.** Tests found by name are a heuristic. Two of them on `self` do not import the target.
  An earlier run judged tests with the toolkit's own `tests` area rule. Under the runner's rule, it
  showed 104 false positives at the head of this branch: helpers under `tests/` listed as tests to run.
  Since `b3d4b7c`, a JS/TS file is a test only by the runner's rule, and helpers stay dependents.

### Retrieval, session and output (S5–S9)

| Scenario | Baseline | Code graph | Context runtime | Full (pack) |
|---|---|---|---|---|
| S5 decisions for a change (5 queries, 10 relevant) | all decisions: P 0.333, R 1, 1,970 B | scope match: P 1, R 0.9, 702 B | n/a | scope + task words: P 0.556, R 1, 1,816 B |
| S6 resume after a session (6 facts) | `git status`: 1 / 6, 179 B | handoff without session (format before this change): 1 / 6, 1,256 B | handoff with session section: 6 / 6, 1,748 B | same as runtime |
| S7 large output, 20,000-line test log | raw: 566,851 B (est. 141,713 tokens) | n/a | summary 788 B (0.1 %); the failing line is in the summary and ranks 1st in search | same |
| S7 `git log --stat -n 300` of this repository | raw: 276,417 B | n/a | summary 2,049 B (0.7 %); the chosen commit subject is **not** in the summary, ranks 1st in search | same |

S7 found a bug on the way. While the run was not yet pinned, the needle once fell on a commit titled
`1.6.1`. Search returned nothing, because terms under two characters were dropped. Fixed in `dcf4dae`:
dotted numbers are kept whole, with a unit test.
| S8 stale context (7 cases, 4 stale) | n/a | external graph: 3 of 3 stale cases found, 0 false alarms; built-in graph recomputed on use | stale handoff found, fresh handoff not flagged | 4 found, 0 FP, 0 FN |
| S9 contradictions (4 cases, 2 real) | n/a | n/a | n/a | 1 found, 0 FP, **1 missed** (same subject under a different title) |

Known misses, kept in the regression test (`tests/benchmark/context-intelligence.test.ts`) instead of hidden:
- **S2:** callers through re-exports or renamed imports.
- **S5 full:** the pack's word match adds 8 false positives over scope matching.
- **S9:** a contradiction between entries with different titles.

### Incremental indexing (S10) and cost

| Project | Full rebuild | Re-index, nothing changed | Re-index, ~10 files changed | Rebuild equals incremental | Impact query | Engine alone (fresh process) |
|---|---|---|---|---|---|---|
| small | 1 ms | 1 ms | 2 ms | yes (5 runs) | 10 ms | 84 MB RSS, 17 MB heap |
| monorepo | 89 ms | 8 ms | 10 ms | yes (5 runs) | 206 ms | 92 MB RSS, 21 MB heap |
| self | 94 ms | 11 ms | 14 ms | yes (5 runs) | 181 ms | 91 MB RSS, 21 MB heap |

Each "nothing changed" and "changed" run re-reads only the files whose digest changed, and the result
equals a full rebuild. The benchmark process peaks at 356–765 MB, mostly the TypeScript language service
of the oracle; that is not the engine's cost.

**Limits of this benchmark.**
- One machine and one OS; three runs.
- Two of three projects are generated.
- Tokens are estimated.
- No agent was run: the arms are what each arm returns, not what a model did with it.
- The paid 324-run model benchmark was not run, by instruction.

## 11. Test matrix results

| Dimension | Combination | Result | Evidence |
|---|---|---|---|
| Platform | macOS 25.2 arm64, Node 24.21 | **PASS**: full suite 1,676 passed, 1 skipped (99 files); `tsc --noEmit`, ESLint (0 warnings) and build clean | local run at `981eb00` |
| Platform | Linux 6.8 aarch64 (Debian 12 container, unprivileged user), Node 20.20 / 22.23 / 24.23 | **PASS** at `981eb00`: build, `tsc --noEmit`, 12 test files with 258 tests (context, policy, golden, memory, handoff end to end, benchmark fixtures) on each version | local container logs (`node:{20,22,24}-bookworm` images, a git bundle of the branch) |
| Platform | Linux, full suite | **NOT_VERIFIED** for this branch: only the files above were run on Linux | — |
| Platform | Windows | **BLOCKED**: no Windows machine, and CI needs a push, which was not allowed. `cmd.exe` quoting of `context run` is unit-tested only | — |
| Host | Claude Code session using `context` | **NOT_VERIFIED**: the hook unwrap is covered by policy tests and the golden hook files, but no session was recorded | `policy-engine.test.ts` |
| Host | Codex session | **NOT_VERIFIED** | — |
| Provider | Graphify, a `graph.json` written by Graphify itself | **NOT_VERIFIED**: tested with hand-written files in the documented format only; Graphify was never run | `context-graph.test.ts` |
| Provider | context-mode conflict detection | **PASS** on stubbed project and home configuration files | `context-graph.test.ts` |
| Repository size | small (13 files), generated monorepo (1,040 files), this repository (547 indexed files) | **PASS**, see §10 | `benchmarks/context-intelligence.json` |
| Repository size | over 10,000 files | **NOT_VERIFIED** | — |
| Failure | timeout, unreadable journal lines, tampered output, eviction at the size cap, concurrent writes, oversized or malformed graph file, absolute and escaping paths, unknown schema version | **PASS** (unit tests) | `context-runtime.test.ts`, `context-graph.test.ts` |
| Failure | a command given to `context run` that the policy denies | **PASS**: the inner command gets the same effect as when run directly | `policy-engine.test.ts` |

**Observed once:** in one full-suite run started while the benchmark was also running,
`tests/e2e/host-flow.test.ts › Ctrl-C in run deliver` failed (`RUNNING` instead of `CANCELLED`), and
`release-check` reported the doc link to this file. Both passed when run alone and in the next full run on
the committed tree. The Ctrl-C test predates this work and times a signal, so load is the likely cause.
This is recorded, not fixed.
