# /debug — Debugging & Error Recovery

> "Fix root causes, not symptoms."

## Purpose

Diagnose and fix errors systematically: stop feature work, preserve evidence, find the root cause, add a guard, resume.

## The stop-the-line rule

**Stop** feature work. **Preserve** messages, logs, stack traces. **Diagnose** with the steps below. **Fix** the
cause. **Guard** with a test. **Resume** only after verification.

## Triage

### 1. Reproduce

Make the failure happen reliably, with the project's own command for a single test or with exact manual steps.
Not reproducible: look at timing, environment differences (local and CI), state leaking between tests, test order.

### 2. Localize

| Layer | Symptoms |
|-------|----------|
| **UI** | Wrong display, missing elements, unresponsive actions |
| **API / service** | Error status, wrong response, timeout |
| **Database** | Query error, constraint violation, missing or duplicate rows |
| **Build** | Compilation error, unresolved dependency, version conflict |
| **External** | Third party failure, network, credentials |
| **Test itself** | Flaky assertion, wrong expectation |

For regressions: `git bisect start`, mark a bad and a good commit, test each candidate.
To find when code appeared: `git log -S '<code>'`, `git log -p -- <file>`.

### 3. Reduce

Remove everything unrelated until the smallest input or code that still fails. Check each intermediate value with
the debugger or temporary logging, and remove that logging before committing.

### 4. Fix the root cause

Write it in one sentence first: "X happens because Y (`file:line`)".

| Symptom | Bad fix | Good fix |
|---------|---------|----------|
| Duplicate items in a list | Deduplicate in the UI | Fix the query |
| Null or missing value | Guards everywhere | Make sure it is loaded or required |
| Slow response | Longer timeout | Fix the query or algorithm |
| Flaky test | Retry | Fix the race condition |
| Dependency conflict | Force a version blindly | Find who requires what, align them |

### 5. Guard

Write a test that fails without the fix, then prove it (see `/fix-issue` step 7):

```bash
npx create-ai-agent-setup gates run --gate gate.regression-proof --gate gate.no-regression
```

`gate.regression-proof` passes only if the new test fails on the code before the fix;
`gate.no-regression` fails if any test that passed on the base branch now fails, is skipped or was deleted.

### 6. Verify

Run the guarding test, the full suite and the build with the project's own commands. Check the original report by hand
when it was a user-visible problem.

## Reading errors

- Read the first error, not the last: later ones are often consequences.
- In a stack trace, find the first frame in this project's code and the innermost cause.
- For build errors, use the `build-resolve-*` skill of this project's stack.

## Rationalizations to avoid

| Excuse | Reality |
|--------|---------|
| "It works on my machine" | Environment differences are bugs |
| "It's just flaky" | Flaky tests have root causes |
| "Let's just retry" | Retries hide real problems |
| "It's a third-party issue" | It still needs graceful handling |

## Output

Root cause, fix, regression test, results of the commands you ran, and places with the same defect.
