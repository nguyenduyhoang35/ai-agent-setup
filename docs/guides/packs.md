# Catalog packs and the explorer (preview)

A pack adds catalog entries (agents, skills, rules, workflows, capabilities, domains) from outside the
toolkit: a team's own conventions, or a community collection. Packs are a preview and not part of 2.1.2.

## Install a pack

```bash
npx create-ai-agent-setup pack add ./packs/acme-mobile --by "Your Name"                 # a directory
npx create-ai-agent-setup pack add git+https://git.example.com/acme/pack.git#v1.2.0 --by "Your Name"
npx create-ai-agent-setup pack add acme:acme-mobile@1.2.0 --by "Your Name"               # a registry
npx create-ai-agent-setup update                                                          # write it into the host files
```

`pack add` fetches the pack, checks it and prints what it would install. Then a person at the terminal
types the pack id to confirm. An agent or a script cannot install a pack: without an interactive
terminal the command refuses. `--dry-run` stops after the checks.

The pack is copied to `.ai-agent-setup/packs/<id>/`, and `.ai-agent-setup/packs.lock.json` records:
- its version and licence;
- where it came from (directory, or git URL and the exact commit);
- the sha256 digest of its files;
- the permissions a person granted;
- who installed it and when.

Commit both, so the team reviews the pack's text and everyone installs the same bytes. `setup`,
`update` and `plan` then read the bundled catalog together with the installed packs.

| Command | What it does |
|---|---|
| `pack update <id> --by "<name>"` | Fetches the pack again from its source, shows files added, changed and removed, and asks again |
| `pack remove <id>` | Removes it, unless another installed pack depends on it |
| `pack list`, `pack verify` | What is installed; whether each pack still matches its digest (exit 1 if not) |
| `pack search <registry> [words]` | What a registry offers |
| `rollback` | Undoes the last pack add, update or remove, like any other install transaction |

## What a pack may contain

```
acme-mobile/
  pack.yaml            id, name, version, description, license, compatibility, dependencies
  README.md, LICENSE   optional
  skills/ agents/ rules/ workflows/ capabilities/ domains/   catalog entries and their Markdown bodies
```

```yaml
apiVersion: pack.ai-agent-setup/v1
id: acme-mobile
name: Acme mobile
version: 1.2.0
description: Mobile release conventions of the Acme team.
license: MIT
provenance: { repository: https://git.example.com/acme/pack }   # claimed by the author, not checked
compatibility: { toolkit: ">=2.1.0 <3.0.0" }
dependencies: [{ id: acme-base, version: ^1.0.0 }]
```

Entries use the catalog's own format (`catalog/schemas/`) and are checked with the bundled catalog as
one set. An id that already exists is a conflict (`E_DUPLICATE_ID`), and so is a reference to an entry
that does not exist.

A pack is refused when it:
- contains a file other than `.yaml`, `.yml`, `.md`, `.txt` or `.json` (scripts, binaries), an
  executable file, a symbolic link, or a top-level directory other than the six kinds above;
- adds tools, profiles, policies, schemas or hooks. A pack can therefore not run anything, change the
  permission policy, or choose what a profile installs;
- has a body or resource path that points outside the pack;
- has an entry that asks for a permission beyond `fs.read`, `fs.write` and `cmd:project-scripts`.
  A person can grant one when installing (`--grant net.fetch`); the grant is shown and recorded;
- needs a toolkit version or a pack version that is not installed, or does not match a `--digest` pin;
- exceeds 2,000 files, 1 MiB per file or 20 MiB in all.

The policy hook still checks every command an agent runs, whatever a pack's text says. A pack's text is
still instructions an agent reads: review it as you would any other change. `explore show` prints it.

When `setup` or `update` runs, an installed pack whose files no longer match their digest stops the run.
That covers both a pack edited by hand and a pack that the content rules would now refuse.

## Registries

A registry is a JSON index (`catalog/schemas/pack-index.schema.json`): for each pack version, the git
URL, the commit and the digest its files must have. A pack is fetched at that commit and refused when its
digest differs. Configure registries in `.ai-agent-setup/packs.json`:

```json
{ "registries": { "acme": "https://intranet.example.com/ai-agent-setup/index.json" } }
```

An index is read from an https URL or a path in the project. Plain http is accepted only on this
machine, and redirects are refused. No official registry is published yet; `official:<id>` says so.

## Explorer

```bash
npx create-ai-agent-setup explore release --kind skill        # search, filter by --kind, --domain, --pack
npx create-ai-agent-setup explore show skill.acme-release     # metadata, permissions, the profiles that install it, the start of its text
npx create-ai-agent-setup explore profile profile.standard    # what setup --profile profile.standard would install
```

The explorer only reads. It shows the bundled catalog and the installed packs together, so you can see
what setup will install before running it. `--json` gives the same data for other tools.

## Limits

- Signatures: there is no signature by the publisher yet. Integrity rests on the digest:
  - pinned by a registry index or `--digest`;
  - recorded at install;
  - checked at every setup.
  A registry index itself is trusted as served over https.
- Dependencies are checked, not fetched: install a pack's dependencies first.
- The explorer is a command, not an interactive screen or a web page.
- Verified on macOS with local directories, `file://` git repositories and a registry index read from a
  file and from a local http server. A real company git server and an https registry have not been
  tried.
