# Engineering foundation (preview)

Standards your code follows, verified code you can reuse, and the roles and stages that use them.
The design and the benchmark are in [docs/v2/20](../v2/20-engineering-foundation.md).

## Find what fits a task

```bash
npx ai-agent-setup foundation facts
npx ai-agent-setup foundation select --task "add role-based access control to the orders API"
```

- `facts` shows what the toolkit read from your manifests: languages, frameworks with versions, and
  architecture signals.
- `select` lists implementations you can reuse, standards to follow, and entries that cannot be used,
  each with its reason.

An implementation is recommended only when:

- its stack matches your project;
- its license is allowed;
- its tests passed on its current source.

Other commands:

- `foundation list [--kind standard|implementation|template]` lists the registry.
- `foundation search <words>` searches it.
- `foundation show <id>` gives an entry's license, provenance, dependencies and evidence.

## Follow standards

```bash
npx ai-agent-setup foundation adopt std.security std.testing
npx ai-agent-setup foundation check
```

- `adopt` records the standards in `.ai-agent-setup/foundations.lock.json`.
- `check` runs their machine checks: layer boundaries, forbidden patterns and required files. Checks
  marked `manual` are listed for review.

## Reuse code

```bash
npx ai-agent-setup foundation apply impl.backend.ts.rbac --dry-run
npx ai-agent-setup foundation apply impl.backend.ts.rbac --to src/shared/rbac
npx ai-agent-setup foundation status
```

`apply`:

- copies the files;
- adopts the standards the implementation depends on;
- records each file's digest;
- refuses to overwrite a file you changed, unless you pass `--force`.

`status` shows:

- applied files you edited since;
- newer versions in the registry;
- deprecations.

`rollback` undoes an apply.

## Gate it

Add the gates to a profile, or run them directly:

```bash
npx ai-agent-setup gates run --gate gate.foundation-standards --gate gate.foundation-provenance --gate gate.license-compliance
```

| Gate | Checks |
|---|---|
| `gate.foundation-standards` | Adopted standards' checks |
| `gate.foundation-provenance` | Applied code is in the registry, with an allowed license and passing tests on the version you applied |
| `gate.license-compliance` | Licenses of shipped dependencies, read from the npm lockfile, a CycloneDX SBOM (`bom.json`) or the project's `.venv` |

For Maven, Gradle, Go or Cargo, generate a CycloneDX JSON SBOM in the build (for Maven:
`mvn org.cyclonedx:cyclonedx-maven-plugin:makeAggregateBom`), then run the gate. The gate does not run
build tools itself.

A gate that cannot decide reports NOT_VERIFIED, with the reason. It never reports PASS in that case.

## Plan with roles

```bash
npx ai-agent-setup team list
npx ai-agent-setup team show backend-engineer
npx ai-agent-setup team modes
npx ai-agent-setup team plan --mode feature --task "add RBAC authorization to the orders REST API"
```

A plan lists:

- the mode's stages;
- who does each stage;
- the catalog workflow, commands and gates of each stage;
- the exit condition of each stage;
- the roles the task added, and why;
- the standards and reusable code for each role.

Roles are briefings for the catalog agents; no new agent is installed.

## Give an agent its foundation

```bash
npx ai-agent-setup context pack --task "add RBAC to the orders API" --role backend-engineer
```

The pack's `foundation` section holds what that role should reuse and follow. Without `--role`, it
holds everything the selection recommends.

## Limits

Everything here is a preview:

- No entry is security-reviewed.
- Templates are unverified.
- Code is offered only when your task names its topic, and the reasons list the matching words.
  Matching is by words, so a task written in other words can miss reusable code: search with
  `foundation search` as well.
