# Repository intelligence: the import graph (preview)

`repo` builds a graph of which source file imports which. It covers JavaScript and TypeScript, Python, Go,
Java and Kotlin. With the graph you can see the project's modules and how they depend on each other,
find cycles between modules, and list the files around a change. Repository intelligence is a preview and
is not part of 2.1.2.

```bash
npx create-ai-agent-setup repo index                      # read the sources and store the index
npx create-ai-agent-setup repo status                     # is the index up to date? (exit 1 if not, 2 if none)
npx create-ai-agent-setup repo map                        # modules, what each uses and is used by, cycles
npx create-ai-agent-setup repo map --mermaid              # the same as a Mermaid flowchart
npx create-ai-agent-setup repo related src/api/orders.ts --depth 2   # files the change reaches through imports
```

`--json` gives the same data for other tools, and `--project <dir>` points at another directory.

## The index

`repo index` writes `.ai-agent-setup/index/repo-index.json`, which git ignores. For each source file, the
index records its size, modification time, sha256, and the imports as written.

Later runs read again only what changed:
- A file whose size and time are unchanged is taken from the index. The exception is a file changed less
  than two seconds before the last scan: its size and time do not prove its content, so it is read again
  (git's "racy" rule).
- A file whose size or time changed is hashed. When the content is the same, it is not parsed again.
- A change to `tsconfig.json`, `jsconfig.json`, `go.mod` or to the toolkit's parser reads everything again.

`map` and `related` work without a stored index too: they read the project in memory and write nothing.
Only `repo index` writes.

## Where the graph is used

- `impact <files>` adds "Imported by (repo index): …" when the project has an index. The `--json` report is
  unchanged.
- `spec context` adds the files one import away from the task's files as `related` items. Those items are
  the first to go when the package is over its budget. The package digest covers them, so a context goes
  stale when the imports around its task change.

## How imports are resolved

| Language | Read | Resolved to a project file |
|---|---|---|
| JavaScript, TypeScript (`.vue`, `.svelte` too) | `import`, `export … from`, `require()`, `import()` | Relative paths with extensions and `index`, `.js` written for `.ts`, `paths` and `baseUrl` of tsconfig/jsconfig. Packages and Node built-ins are external |
| Python | `import`, `from … import` | Relative imports; absolute imports from the root or `src/`; namespace packages |
| Go | `import` lines and blocks | Packages under the `module` of `go.mod` → the package's non-test files |
| Java, Kotlin | `import`, `import static`, wildcards | Classes by package path under any source root |

Comments are removed first; string contents are kept.

Checked against each language's own tools:
- TypeScript: for each `.ts` file under `src/` of this repository, the project files the graph lists are
  exactly those that `ts.resolveModuleName` returns. A test keeps it that way.
- Python: Python's `ast` and import finder on its standard library, 1,441 files: no difference.
- Java: the `javac` parser (package, types and imports of each file) on a Spring service of 9,550 files:
  no difference.
- Go: `go/parser` and `go list` on the Go toolchain's `cmd` module, 1,205 files. The only differences come
  from the skipped directory names below (117 files import `cmd/internal/obj`), and from one package that
  only builds on macOS, which the graph links on purpose.

These three runs are kept with the audit, not in this repository's tests.

## Modules on the map

A module is a directory, up to three levels deep, as in `impact`. Under a JVM source root
(`src/main/java`, `src/test/kotlin`, …), the first directories are the same for every file, so there a
module is:
- the source root;
- then the package prefix that 90% of the root's files share;
- then the next package, for example `src/main/java/vn/acme/shop/order`.

## Limits

- It reads import statements; it is not a compiler. An import built at run time (`require(variable)`),
  reflection, dependency injection by name, or a path set up only by a bundler is not seen.
- Java and Kotlin: classes of the same package need no import, so those links are missing. A wildcard import
  links to every class of the package, so it can count links that the code does not use.
- tsconfig `extends` is not followed. Python `sys.path` changes are not followed.
- Go: a package links to all its non-test files, whatever their build constraints (`//go:build`,
  `_linux.go`). On the `cmd` module that is 1,157 links more than a Linux build uses, out of 22,391.
- Generated, vendored and build directories (`node_modules`, `dist`, `build`, `target`…) and hidden
  directories are skipped. The list goes by name, as in `impact`, so a source directory with one of those
  names is skipped too: Go's `cmd/internal/obj` and `cmd/dist` are not in the graph. A file over 1 MiB is in the graph without its imports. The scan stops at 20,000
  files and says so.

## Measured (macOS, Apple silicon)

Measured three times each, with the toolkit's own build. The script reads only; the "10 changed" case drops
ten files from the index in memory. Script and logs: kept with the audit, not in this repository.

| Project | Source files | First index | No change | 10 files changed | Graph + map |
|---|---|---|---|---|---|
| This repository | 546 | 74–95 ms | 5–6 ms | 6–7 ms | 6–8 ms |
| A React/TypeScript web app | 7,101 | 1.8–1.9 s | 46–52 ms | 46–47 ms | 68–86 ms |
| A Spring/Java service | 9,556 | 2.1–2.3 s (once 3.1 s, files not yet in the OS cache) | 40–46 ms | 41–48 ms | 400–412 ms |
