# Design patterns

A pattern is a named answer to a recurring problem. Use one when the problem is present in the
code you are changing, and name it in the code or the PR.

| Problem in front of you | Pattern | Prefer instead when small |
|---|---|---|
| Behaviour varies by type or configuration in several places | Strategy (map of handlers) | A function parameter |
| A third-party API does not fit your port | Adapter | — |
| Creation needs configuration or a choice of class | Factory | A constructor |
| Persistence must stay out of domain code | Repository | A query function in the infrastructure layer |
| Several writes must succeed or fail together | Unit of work / transaction script | One transaction in the use case |
| Others must react to a change without the source knowing them | Observer / domain event | A direct call |
| Add logging, caching or retry around a call without editing it | Decorator / middleware | — |
| Complex object with many optional parts | Builder | An options object |

## Requirements

- **PAT-1 (MUST)** Every pattern in a change solves a problem visible in that change.
- **PAT-2 (MUST NOT)** No pattern is introduced "for flexibility later".
- **PAT-3 (SHOULD)** Use the framework's native mechanism when it is the same pattern (NestJS
  providers, Spring beans, React context), rather than a hand-made registry.

## Checks

`pattern-has-reason`: reviewer.
