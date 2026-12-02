# /simplify — Code Simplification

> "Complexity is the enemy of execution."

## Purpose

Simplify code for clarity and maintainability **without changing behaviour**.

## When to use

After `/review` finds complexity, when code is hard to understand, or before adding to tangled code.

## Principles

- **Chesterton's Fence**: before removing something, understand why it exists (`git log -p`, tests, comments, team).
- **Rule of 500**: a function, file or class of more than about 500 lines likely needs splitting.

## Workflow

1. **Target.** The recent change or the scope you were given; nothing else.
2. **Understand.** What does it do, which tests cover it, who calls it, which edge cases matter? No tests: add
   characterization tests first.
3. **Find opportunities.**

   | Pattern | Simplification |
   |---------|----------------|
   | Deep nesting (more than 3 levels) | Guard clauses, extract helpers |
   | Long function (more than 30 lines) | Split by responsibility |
   | Nested conditional expressions | Plain conditionals or pattern matching |
   | Unclear names | Rename |
   | Duplicated code | Extract a shared function |
   | Dead code | Remove |
   | Complex condition | Name it |
   | Magic number | Named constant |
   | Hand-written utility | The standard library |

4. **Apply one change at a time**, in the idiom of the language, and run the tests after each.
5. **Validate** with the project's own build and full test commands.
6. **Tests fail?** Undo only the change you just made, then take a smaller step or add the missing test.

## Red flags

- Behaviour, public interface, query or transaction boundary changes while "simplifying"
- Code removed without knowing why it existed
- Unrelated files touched
- New abstractions

## Next step

Run `/review`.
