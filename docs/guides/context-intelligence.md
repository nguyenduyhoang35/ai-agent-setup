# Context intelligence (preview)

`context` gives a coding agent the context a change needs and keeps the rest out of the conversation:
- what a change reaches, which tests to run and which decisions apply (`context impact`);
- a context pack for a task, within a byte budget, that says how to fetch what it left out (`context pack`);
- large command output kept on disk, summarised and searchable (`context run -- <command>`);
- a session journal, which the next handoff turns into "where work stands".

It builds on the repository index, project memory, spec context and handoff the toolkit already has. It
adds no planner, runtime, task engine, gate engine or second memory store. Context intelligence is a
preview and is not part of 2.1.2.

```bash
npx create-ai-agent-setup context status                       # which context providers are available here
npx create-ai-agent-setup context index --full                 # store the indexes; compare with a full rebuild
npx create-ai-agent-setup context impact src/money.ts          # dependents, tests, symbols, decisions, risk
npx create-ai-agent-setup context impact --since main          # the same for the files changed since main
npx create-ai-agent-setup context pack --task "round prices half up" --files src/money.ts --budget 8192
npx create-ai-agent-setup context run --intent fail -- npm test   # keep the output; print a summary
npx create-ai-agent-setup context search "refund rounded"      # search the stored outputs
npx create-ai-agent-setup context show o-20261205T101500-3fa2c1 --lines 400-420
npx create-ai-agent-setup context note --blocker "waiting for finance to confirm the rounding rule"
npx create-ai-agent-setup handoff write                        # includes the session since the last handoff
```

`--json` gives the same data for other tools, and `--project <dir>` points at another directory.

## Impact

`context impact <files>` reads the project's import graph and reports:
- **dependencies:** the files the changed files import;
- **dependents:** every file that reaches a changed file through imports, with the number of steps;
- **tests:** tests that reach a changed file through imports (`via: imports`), then tests named after it
  (`via: name`, a heuristic). A JavaScript or TypeScript file counts as a test when vitest and jest would
  collect it by default (`*.test.*`, `*.spec.*`, `__tests__/`). A helper in a test folder is listed as a
  dependent, not as a test;
- **symbols:** the exported top-level declarations of the changed files, and the importing files that
  use each name, with the lines;
- **decisions and conventions:** approved project memory whose scope matches a changed file;
- **areas, risk and owners**, as `impact` reports them.

Every item says how it was found. `extracted` means read by a parser, `heuristic` means matched by a
pattern, `inferred` means concluded from other facts. The report also says what the graph could not see:
- files that are not in the graph (`notCovered`), such as a new file or a language the index does not parse;
- imports that point at no project file;
- a scan cut at the file limit;
- a change that no test reaches through imports.

A missing warning does not prove the list is complete. The built-in graph sees static imports only. Dynamic
imports with computed names, dependency injection and reflection are not in it. Calls through another
name are not in it either.

## Context pack

`context pack --task "<what to do>"` gathers candidates, scores them and keeps the best within
`--budget` bytes (default 16384). The candidates are:
- **task:** the task, always kept;
- **source:** the files given with `--files`, as a short description and a `read` hint, not their content;
- **graph:** dependents (two steps), dependencies, and declarations whose names are words of the task;
- **decision and memory:** approved memory for those files, and approved entries that share a word with the task;
- **session:** the latest handoff and the last notes in the journal;
- **output:** stored outputs that match the task;
- **evidence:** the last commands run through `context run`.

Each category has a share of the budget. Bytes a category does not use go to the best remaining items.

Each item has a quality score with its reasons. The score weighs relevance, freshness and source
reliability:
- **Stale items** are left out unless `--include-stale` is given. A handoff written at another commit is stale.
- **Contradicting items** are marked low confidence. Two approved entries with the same title and
  different statements contradict each other.
- **Left-out items** are listed with the command that fetches them (`read <file>`, `memory show <id>`,
  `context show <id>`).

`--spec <id> <task>` adds the spec context of a locked spec's task (`spec context`), and `--query` adds
search words.

## Large output

`context run [--intent <words>] [--timeout <s>] -- <command>` runs the command through the shell and
keeps its output on disk. It then prints a summary: the first lines, the last lines, and the lines that
match `--intent`, within 2 KB. The full output stays searchable with `context search` and readable with
`context show <id> --lines a-b`.

The exit code is the command's own, so a failing test run still fails. A command given as one argument
is a shell command line, such as `context run -- "npm test 2>&1 | tail -50"`. Several arguments are one
command with those arguments, quoted as given.

Outputs are kept in `.ai-agent-setup/context/outputs/`, which git ignores, with mode 0600:
- Secrets in a known format are redacted before anything is written, in the output, the command and
  the journal.
- At most 64 MB are kept. The oldest outputs are removed first, and the command says which.
- `context purge --id <id> | --older-than <days> | --all` removes outputs.
- `context list` lists them. An output whose file was changed after it was stored is refused when read,
  and a broken one is listed as a problem without stopping the others.

The command runs through the agent host's shell tool, as any other command. The policy hook checks the
command after `--` as well as the `context run` call itself, so `context run -- rm -rf build` is treated
like `rm -rf build`.

## Session journal and handoff

`context run`, `context search`, `context pack` and `context note` each add one line to
`.ai-agent-setup/context/journal.jsonl`. The journal is redacted and ignored by git. It keeps the newer
half when it passes 1 MB.

`context note "<text>"` records a note, and `--blocker` marks the note as a blocker. `context journal`
shows the last events.

`handoff write` adds a `session` section when the journal has events since the previous handoff. The
section lists the commands with their exit codes and output ids, the notes, and the blockers. The next
steps then include each blocker and the last failing command. The section holds claims from the session;
it does not verify anything.

## Decision memory

Project memory already keeps decisions with evidence and a person's approval
([project-memory.md](project-memory.md)). A decision can now also record:

```bash
npx create-ai-agent-setup memory propose --kind decision --title "Queue" --statement "Use RabbitMQ" \
  --scope "src/jobs/**" --evidence commit:3f2a1b9 \
  --alternative "BullMQ: simpler, but Redis only" --alternative "Kafka" \
  --tradeoff "one more service to run" --supersedes DEC-004
```

- **`--alternative`** and **`--tradeoff`** can be repeated, and a comma does not split them.
- **`--supersedes`** takes memory ids. Once the new entry is approved, the entries it replaces are
  *superseded*: `memory list` shows by which entry, and agents no longer receive them.
- **States:** an approved entry that nothing replaces is *active*, a retired or rejected one is
  *deprecated*, and an entry waiting for approval is *proposed*.

Entries without these fields are stored and signed exactly as before.

## Providers

`context status` lists the context providers:

| Provider | Kind | What it is |
|---|---|---|
| `builtin` | code graph | The repository index (imports, extracted) and top-level declarations (heuristic), cached by file digest in `.ai-agent-setup/index/symbols.json` |
| `graphify` | code graph, external | Reads `graphify-out/graph.json` when the user generated one with Graphify. The toolkit never runs, installs or bundles Graphify |
| `builtin-runtime` | context runtime | `context run`, the stored outputs and the journal |
| `context-mode` | context runtime, external | Never enabled. Reported as a conflict when a host loads it (see below) |

### Graphify (optional)

When `graphify-out/graph.json` exists, `context impact --json` adds an `external` section. That section
lists the files with an edge into a changed file: calls, inheritance, imports and references. Each edge
keeps the confidence Graphify gave it.

The file is untrusted input, so it is read with these limits:
- **Refused:** a file over 128 MB, a schema version above 1, or invalid JSON.
- **Left out:** absolute paths, paths that leave the project, external stubs, and model-generated items
  (`_origin: semantic`).
- **Stale:** the graph is stale when a file it holds changed after the commit it was built at, or when
  a code file was added since. The stale files are listed.

Graphify's own ids are not kept.

### context-mode

context-mode (Elastic License 2.0) runs code through its own MCP tool. The toolkit's policy hook does
not check that tool, so the toolkit does not integrate, bundle or enable it.

If a project or user configuration loads it (`.mcp.json`, `.claude/settings.json`, `.codex/config.toml`,
or the Claude Code plugin list), `context status` reports a conflict. Use one context runtime, not both.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `impact` lists a file under `notCovered` | The file is new, or not a language the index parses. Its dependents are unknown; check by hand |
| A dependent is missing | It is reached through a dynamic import with a computed name, dependency injection, or a path alias the index does not read. `repo index` covers `tsconfig`/`jsconfig` paths and `go.mod` |
| `context index --full` says the rebuild differs | Report it with the two indexes. Delete `.ai-agent-setup/index/` and index again |
| `context show` says the file changed after it was stored | Something edited the stored output. Purge it (`context purge --id <id>`) and run the command again |
| `context status` reports a `context-mode` conflict | Remove context-mode from the listed configuration, or stop using `context run` in that project |
| `graphify` is not available | No `graphify-out/graph.json`, or it was refused (the reason is shown). Generate it with Graphify's code-only mode if you use Graphify |
| `--` is refused | A lone `--` is only used by `context run` |

## What is not verified

- **Claude Code and Codex sessions:** the commands were run from the CLI and in tests. No session in
  either host was recorded using them.
- **Windows:** not run. The quoting of `context run` arguments for `cmd.exe` is unit-tested only.
- **Graphify:** the adapter was tested with hand-written graph files in the documented format, not with
  a file written by Graphify.
- **Benchmark:** the numbers come from the projects listed in
  [docs/v2/19-context-intelligence.md](../v2/19-context-intelligence.md), on one macOS machine.
