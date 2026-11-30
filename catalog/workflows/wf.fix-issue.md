# /fix-issue — Fix a Bug at Its Root, Prove It, Break Nothing Else

> A fix is done when a test proves it, the same defect is gone everywhere, and every test that passed before still passes.

## Usage

Tell the agent: "Fix issue: [description, error message or ticket]".

## Process

### 1. Reproduce and trace

- Collect the evidence first: exact error, stack trace, logs, the data or request that triggers it.
- Find where and when it started: `git log -S '<suspect code>'`, `git log -p -- <file>`, `git bisect` between a good and a bad commit.
- Write the root cause in one sentence before changing code: "X happens because Y (`file:line`)".
  If you can only describe the symptom, keep tracing.

### 2. Write the failing test first

- The test reproduces the reported behaviour through code that **already exists before the fix**
  (public function, endpoint, component). A test that calls code you are about to add cannot run on
  the old code, so it proves nothing.
- Run it and see it fail for the reason in step 1, not for a typo or a missing import.

### 3. Fix the root cause

- The smallest change that removes the cause. No retries, broad `try/catch`, null-guards or UI
  workarounds that hide it.

### 4. Sweep for the same defect

The same mistake usually lives in more than one place. Search for:

- other callers of the function you fixed, and copies of the same logic (`git grep` the pattern, not only the name);
- sibling modules, forms or templates built the same way;
- other entry points to the same behaviour: API, background job, export, import;
- other release branches still maintained.

List every place checked and the result (fixed, with a test / not affected, and why).

### 5. Measure the impact

- How many records, users or requests are affected? Count them with read-only queries or logs.
- If stored data is wrong, write a repair script and have it reviewed and run separately; never run
  it on production without approval.

### 6. Make the failure self-explanatory

If the bug blocked a user, the error message, toast or tooltip of the disabled action must say what
happened, why, and what to do next, so the user can continue without asking for help.

### 7. Prove it with the gates

```bash
npx create-ai-agent-setup gates run --gate gate.regression-proof --gate gate.no-regression --gate gate.coverage-no-drop
```

| Gate | Passes when |
|---|---|
| `gate.regression-proof` | a test fails on the base branch (with your new tests) and passes with your fix |
| `gate.no-regression` | every test that passed on the base branch still passes; failing, skipped or deleted tests are regressions |
| `gate.coverage-no-drop` | coverage is no more than 0.5 points below the base branch |

NOT_VERIFIED is not a pass: follow the reason it gives (it names the setting or fix). A test renamed
or removed on purpose goes in `gates["gate.no-regression"].allow` in `.ai-agent-setup/gates.json`,
with the reason in the pull request.

### 8. Commit and describe

```
fix(<scope>): <what was wrong, in user terms>

Root cause: <one sentence, file:line>
Reproduced by: <test id> (fails before the fix, passes after)
Same defect checked: <place> → fixed | not affected (why)
Impact: <N records/users>; data repair: none | <script, reviewed by>
Gates: regression-proof PASS, no-regression PASS, coverage-no-drop PASS

Closes #<issue>
```

## Red flags

| Thought | Reality |
|---|---|
| "The test passes, so it's fixed" | Did it fail before the fix? `gate.regression-proof` checks that |
| "Only this screen had the bug" | Step 4: the same logic is usually copied elsewhere |
| "That old test was wrong anyway" | Deleting or skipping it is a regression until someone agrees, in `allow` with a reason |
| "I'll add the test later" | Without the test the bug comes back |
