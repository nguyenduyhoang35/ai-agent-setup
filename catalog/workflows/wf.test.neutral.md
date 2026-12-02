# /test — Test-Driven Development

> "Tests are proof, not afterthought."

## Purpose

Write tests that prove the code works. Use RED-GREEN-REFACTOR for new behaviour and Prove-It for bugs.

## Before writing

- Find the project's test framework, test folders and naming from existing tests and build files; follow them.
- Find how to run one test, one file and the whole suite. Never assume another stack's commands.

## New behaviour: RED-GREEN-REFACTOR

1. **RED**: write a test that describes the behaviour. It must fail, and for the right reason.
2. **GREEN**: the minimum code that makes it pass.
3. **REFACTOR**: clean up while the tests stay green.

## Bugs: Prove-It

1. Write a test that reproduces the bug through code that already exists.
2. See it fail with the reported symptom.
3. Fix the cause.
4. See it pass, then prove nothing else broke:

   ```bash
   npx create-ai-agent-setup gates run --gate gate.regression-proof --gate gate.no-regression
   ```

## Test pyramid

| Level | Share | Speed | Scope |
|-------|-------|-------|-------|
| **Unit** | about 80% | milliseconds | One unit, no I/O |
| **Integration** | about 15% | seconds | Database, API, components together |
| **End-to-end** | about 5% | minutes | Full user flows |

## Good tests

- **Arrange, act, assert**, with one behaviour per test.
- **Descriptive names**: "returns not found when the user does not exist", not "test user".
- **Readable on their own**: prefer repetition over hidden shared setup.
- **Behaviour, not internals**: inputs, outputs and visible effects.
- **Deterministic**: no real clock, network, random data or order dependence.

Cases to consider: empty, null, boundary, duplicate, very large, concurrent, not permitted, dependency fails.

## Test doubles, in order of preference

1. Real implementation
2. In-memory fake
3. Stub with canned answers
4. Mock that checks interactions, sparingly

## Checklist

- [ ] All new behaviour has tests; bug fixes have a reproduction test
- [ ] Each new test was seen failing first
- [ ] No test skipped, disabled or weakened to pass
- [ ] Coverage kept or improved
- [ ] The full suite was run, and its result reported as it was
