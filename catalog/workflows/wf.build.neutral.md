# /build — Incremental Implementation

> "The simplest thing that could work."

## Purpose

Implement tasks one at a time, test first. Each increment leaves the system in a working, testable state.

## Prerequisites

- A plan exists (`tasks/todo.md`)
- The acceptance criteria of the task are clear
- You know the project's own build, test and lint commands: read its build files, CI configuration and
  README, or run `npx create-ai-agent-setup gates list`. Never assume another stack's commands.

## Workflow, for each task

1. **Load context.** Read the acceptance criteria, the code you will touch, and one existing example of the
   same kind of change. Follow its patterns, naming and test style.
2. **RED.** Write a test for the expected behaviour with the project's test framework. Run it and see it fail
   for the right reason.
3. **GREEN.** Write the minimum code that makes it pass. No extra features, no early optimisation.
4. **REFACTOR.** Improve names, extract helpers, remove duplication. Run the tests after each step.
5. **Verify.**

   ```bash
   npx create-ai-agent-setup gates run --gate gate.build --gate gate.unit-tests --gate gate.lint
   ```

   NOT_VERIFIED is not a pass: run the project's own command and report its result.
6. **Commit** when asked to: stage only the files of this task, with a message that follows the project's convention.
7. **Mark the task complete** in `tasks/todo.md`.

## Rules

| Rule | Why |
|------|-----|
| **100-line limit** | Test before writing more than about 100 lines |
| **Touch only what's needed** | Don't refactor adjacent code |
| **Keep it building** | The project must build after each increment |
| **No new dependency without a reason** | Check the project and the standard library first |
| **Rollback-friendly** | Each increment can be reverted on its own |

## When stuck

Stop, use `/debug` to find the root cause, fix it, add a test that guards against it, then resume.

## Red flags

- Writing more than 100 lines without testing
- Mixing unrelated changes in one commit
- Expanding scope mid-task
- Breaking the build between increments
- Creating abstractions "for later"

## Next step

After all tasks are complete, run `/review`.
