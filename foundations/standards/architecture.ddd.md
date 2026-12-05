# Domain-Driven Design

## Strategic

- **DDD-1 (MUST)** Name the bounded contexts and the language of each. The same word may mean
  different things in two contexts. Translate at the boundary instead of sharing one model.
- **DDD-2 (SHOULD)** Draw the context map: upstream/downstream, shared kernel, anti-corruption
  layer, published language.

## Tactical

- **DDD-3 (MUST)** Domain code holds no framework, ORM or driver import (machine check
  `framework-free-domain`). Persistence mapping lives in infrastructure.
- **DDD-4 (MUST)** An aggregate enforces its invariants in its own methods. Other aggregates are
  referenced by id. One transaction changes one aggregate, or uses domain events for the rest.
- **DDD-5 (SHOULD)** Value objects are immutable and validate on creation (money, email, date
  range).
- **DDD-6 (SHOULD)** Domain events are named in the past tense (`OrderPlaced`) and carry what
  subscribers need, not the whole aggregate.

## When not to use

CRUD screens with no rules do not need aggregates. A transaction script is fine there.
