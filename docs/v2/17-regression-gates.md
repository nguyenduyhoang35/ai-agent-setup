# 17. Regression gates: prove a fix and break nothing

**Status:** implemented on `feature/regression-gates` (2026-11-30); requested by the maintainer.

The gates before this change answered "do the tests pass now?". They did not catch the two ways a
bug fix goes wrong in practice:

- the fix breaks something that worked: a test that passed starts failing, or is skipped or deleted
  so the suite stays green;
- the fix is not proven: the new test would also pass without the fix, so it guards nothing.

Three gates compare the working tree with the **base commit** the work starts from.

## 1. Gates

| Gate | PASS | FAIL | NOT_VERIFIED |
|---|---|---|---|
| `gate.no-regression` | every test that passed on the base still passes (or nothing changed since the base) | a test that passed on the base now fails, is only skipped, or no longer runs; the reason names each one | no base branch, no test command that writes a per-test report, or a report that cannot be read |
| `gate.regression-proof` | at least one test fails on the base code (run with the current tests) and passes with the change | no test fails before the change, or the changed tests still fail after it | the changed tests cannot run on the base code (for example they import code that only exists after the fix) |
| `gate.coverage-no-drop` | no coverage metric is more than 0.5 points below the base | a metric dropped more than 0.5 points | coverage could not be measured on one side |

`profile.strict` requires all three. The starter and standard profiles do not, because each gate runs
the test suite twice (base and working tree); there, use them from `/fix-issue` (step 7) and `/debug`,
run them by hand, or make them required for a project:

```json
{ "required": ["gate.no-regression"] }
```

in `.ai-agent-setup/gates.json`.

## 2. How they work

1. **Base.** The merge base of `HEAD` and the first of `origin/HEAD`, `origin/main`, `origin/master`,
   `main`, `master` that exists; `gates["<id>"].base` names another ref. On the base branch itself
   the base is `HEAD`, so uncommitted changes are compared with the last commit.
2. **Changes.** `git diff --name-status <base>` plus untracked files. With no changes,
   `no-regression` and `coverage-no-drop` pass and `regression-proof` fails (there is no fix to prove).
3. **Base run.** The base is checked out in a temporary git worktree outside the project; the
   project's `node_modules`, `.venv`, `venv` and `vendor` folders are linked in, so it runs with the
   same installed packages. The worktree is removed afterwards. The result is cached under
   `.ai-agent-setup/gates/baselines/` per base commit and command, so repeated runs during a fix do
   not rerun the base.
4. **Regression proof.** The base checkout receives the current version of every changed test file
   (by the usual conventions: `test/`, `tests/`, `__tests__/`, `spec/`, `*.test.*`, `*.spec.*`,
   `*_test.go`, `test_*.py`, `*_spec.rb`, `*Test.java`, `*Tests.cs`, …), then runs. A test that fails
   there and passes in the working tree is the proof. Tests written inside source files (Rust
   `#[cfg(test)]`) cannot be separated from the fix; put the regression test in `tests/`.
5. **Comparison.** Tests are matched by id (suite or file, plus name); paths of the checkout are
   removed from ids. A name that runs several times is compared by count.

A test renamed or deleted on purpose is listed in `gates["gate.no-regression"].allow` (exact ids,
`*` as wildcard); the pull request says why.

## 3. Test reports

The gates need a per-test report. Defaults per stack:

| Stack | Command | Report |
|---|---|---|
| Node (Vitest) | `npm run test -- --reporter=json --outputFile=.ai-agent-setup/reports/test-results.json` | Jest/Vitest JSON |
| Node (Jest) | `npm run test -- --json --outputFile=.ai-agent-setup/reports/test-results.json` | Jest JSON |
| Go | `go test -json ./... > .ai-agent-setup/reports/go-test.json` | go test JSON |
| Rust | `cargo test --no-fail-fast > .ai-agent-setup/reports/cargo-test.txt` | libtest output |
| Python | `pytest -q --junitxml=.ai-agent-setup/reports/junit.xml` | JUnit XML |
| Maven | `mvn -q test -Dmaven.test.failure.ignore=true` | `target/surefire-reports/TEST-*.xml` |
| Gradle | `./gradlew cleanTest test --continue` | `build/test-results/test/*.xml` |
| .NET | `dotnet test --logger "trx;LogFileName=test.trx" --results-directory .ai-agent-setup/reports` | TRX |
| RSpec | `bundle exec rspec --format progress --format json --out .ai-agent-setup/reports/rspec.json` | RSpec JSON |
| PHPUnit / Pest | `vendor/bin/phpunit --log-junit .ai-agent-setup/reports/junit.xml` | JUnit XML |
| SwiftPM | `swift test --parallel --xunit-output .ai-agent-setup/reports/junit.xml` | JUnit XML |
| Flutter / Dart | `flutter test --machine` / `dart test --reporter json`, redirected to a file | Dart JSON |
| CMake | build, then `ctest --test-dir build --output-junit junit.xml` | JUnit XML |

`.ai-agent-setup/reports/` is created with a `.gitignore`. Other runners (Mocha, `node --test`,
Minitest, Gradle multi-project) need a command in `gates.json`; the NOT_VERIFIED reason gives the
exact setting, for example:

```json
{
  "gates": {
    "gate.no-regression": {
      "command": "node --test --test-reporter=junit --test-reporter-destination=.ai-agent-setup/reports/junit.xml",
      "artifact": ".ai-agent-setup/reports/junit.xml"
    }
  }
}
```

`gate.regression-proof` uses the same command unless it has its own entry. `gate.coverage-no-drop`
uses the coverage command and report of `gate.coverage-80`.

## 4. Fix workflow

`/fix-issue` is rewritten around the rule "fix at the root, prove it, sweep for the same defect":
trace and state the root cause, write the failing test first against code that exists before the
fix, fix, search for the same defect in other callers, copies, entry points and maintained branches,
count the affected records or users, make the error message say how to continue, then run the three
gates and describe all of it in the commit. `/debug` points to the same gates.

## 5. Limits

- Two runs of the suite per gate invocation (the base is cached afterwards).
- The base checkout is not the project folder: ignored files (build output, generated code, local
  settings) are missing there, and sandboxed tests may see different paths. Tests that fail on the
  base checkout are not compared by `gate.no-regression` (its reason counts them) and never count as
  proof; when they matter, put the build or setup in the gate's command.
- A flaky test can appear as a regression or as a proof; the reason lists the ids so a reviewer can
  judge.
- Ids come from the report: a runner that names tests differently between runs (random ids) cannot
  be compared.
- Gradle defaults read the root project's reports only; configure an artifact glob for others.
