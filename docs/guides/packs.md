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

`pack add` fetches the pack, copies it to a temporary directory without following links, checks the copy
and prints what it would install, including which entries every session reads: the whole text of a
rule with scope `always`, and the name and description of skills, workflows, agents and other rules
(Codex delivers scoped rules as skills). Then a person at the terminal types the pack id to confirm.
`--dry-run` stops after the checks. A source written `<registry>:<id>` always names a registry, even when
a directory has that name; write `./acme:acme-mobile` for the directory.

If the pack's files change while they are being copied, the command stops and asks you to try again.

A script without a terminal cannot install, approve or remove a pack: the command refuses. An agent
can open a pseudo-terminal, so the bundled policy also asks you before an agent runs
`pack add|update|approve|remove` (rule `project.pack-change`), whether it calls the CLI by its package
name, `bin/cli.js` or `dist/cli/main.js`, and before it runs `rollback` (rule `project.rollback`).
Answer those prompts yourself. The policy also asks before an agent writes host configuration
(`.claude/settings*.json`, `.claude/hooks/`, `.codex/config.toml`, `.codex/hooks*`, `.mcp.json`,
`.git/hooks/`, `.git/config`; rule `safety.host-config-write`).

The pack is copied to `.ai-agent-setup/packs/<id>/`, and `.ai-agent-setup/packs.lock.json` records:
- its version and licence;
- where it came from (directory, or git URL and the exact commit);
- the sha256 digest of its files;
- the permissions a person granted;
- who installed it and when.

Commit both, so the team reviews the pack's text and everyone installs the same bytes. `setup`,
`update` and `plan` then read the bundled catalog together with the installed packs.

### Approval on each machine

The lock alone is not trusted. Anyone who can write the project, a pull request or an agent, can write
a pack directory and a lock that matches it. So each install also records an approval in
`.ai-agent-setup/pack-approvals/approvals.json` (ignored by git). The approval is signed with this
machine's project key, which is kept outside the project. `setup` uses a pack only when its digest
matches the lock and the approval matches the digest.

After you pull a pack that a teammate installed, `setup` stops with "not approved on this machine".
Read the pack's files, then approve it:

```bash
npx create-ai-agent-setup pack approve acme-mobile --by "Your Name"
```

The command lists the files and the grants, and you type the pack id to confirm. If the lock changes
while you decide, nothing is approved: run the command again and read what it shows.

`rollback` can withdraw an approval, never restore one. After you roll back a `pack remove`, the pack is
back but unapproved: the command names it, and you read it and run `pack approve` again.

| Command | What it does |
|---|---|
| `pack update <id> --by "<name>" [--from <source>]` | Fetches the pack again from its source, shows files added, changed and removed, and asks again. The source and grants recorded in the lock are used only when the pack is approved on this machine; otherwise give `--from <source>`, and grant permissions again |
| `pack approve <id> --by "<name>"` | Approves an installed pack on this machine after a person reads it (see above) |
| `pack remove <id>` | After a person types the pack id, removes it, unless another installed pack depends on it |
| `pack list`, `pack verify` | What is installed; whether each pack matches its digest and is approved here (exit 1 if not) |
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
  executable file, a symbolic link, a device or pipe, or a top-level directory other than the six kinds
  above;
- has a file or directory name outside letters, digits, `.`, `_` and `-`, or one that starts with `.`
  (`.git` included; a git source's own `.git` is dropped when the pack is copied);
- has text that is not UTF-8, or has control characters (terminal escapes, NUL, a carriage return
  that is not part of a Windows line ending). Parsed YAML values are checked too, keys included, since
  an escape such as `"\e[2K"` produces a control character the file does not show;
- has a `` !`command` `` anywhere (also split over lines) or a fenced block opened with ```` ```! ```` or
  `~~~!`: Claude Code runs both before the model reads a command or skill;
- has invisible or direction-changing characters (Unicode format characters, tag characters, variation
  selectors), except a byte-order mark at the start of a file;
- has the text `ai-agent-setup:`, which the toolkit uses to mark its own sections in host files;
- adds tools, profiles, policies, schemas or hooks. A pack can therefore not run anything, change the
  permission policy, or choose what a profile installs;
- has a body or resource path that is not one of the pack's own files;
- has an entry that asks for a permission beyond `fs.read` and `fs.write`. A scoped permission counts as
  its whole permission: `cmd:project-scripts` asks for `cmd`, which hosts turn into a shell. A person can
  grant one when installing (`--grant cmd`, `--grant net.fetch`); the grant is shown and recorded;
- has an agent without a tool list (hosts give such an agent every tool), with a permission the toolkit
  does not know, or with `aliasOf`;
- needs a toolkit version or a pack version that is not installed, or does not match a `--digest` pin;
- exceeds 2,000 files, 1 MiB per file or 20 MiB in all.

The policy hook still checks every command an agent runs, whatever a pack's text says. A pack's text is
still instructions an agent reads: review it as you would any other change. `explore show` prints it.

When `setup` or `update` runs, an installed pack stops the run when its files no longer match their
digest, when it has no approval on this machine, or when the content rules would now refuse it. A pack
entry that would write the same host file as another entry (for example a workflow named `debug` next
to the toolkit's `/debug` command) stops generation with `E_OUTPUT_COLLISION`. A pack entry that takes
the name of a toolkit skill, workflow, agent or rule, on any host, stops it with `E_PACK_NAME_TAKEN`.

Codex agent files cannot limit an agent's tools, so pack agents are not written for Codex
(`W_PACK_AGENT_SKIPPED`); they are written for Claude Code with their tool list.

When a pack is removed, the next `update` deletes the host files written from its entries. A file
someone edited since install is kept and reported as a conflict.

## Registries

A registry is a JSON index (`catalog/schemas/pack-index.schema.json`): for each pack version, the git
URL, the commit and the digest its files must have. A pack is fetched at that commit and refused when its
digest differs. Configure registries in `.ai-agent-setup/packs.json`:

```json
{ "registries": { "acme": "https://intranet.example.com/ai-agent-setup/index.json" } }
```

An index is read from an https URL or a path in the project, up to 5 MiB. Plain http is accepted only on
this machine, and redirects are refused. A remote index may only name `https://` repositories; an index
on this machine may also name `file://` ones. No official registry is published yet; `official:<id>`
says so.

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
- The approval key is a file in your home directory. An agent that runs without a sandbox can read it,
  as it can read anything else you can. Approvals stop packs copied in by others, not a process already
  running as you.
- A git source is cloned with a time limit but no size limit; the copy is then held to the size limits
  above.
- A pack's text is instructions an agent reads. The checks keep out code and hidden characters, not
  persuasive text.
- Dependencies are checked, not fetched: install a pack's dependencies first.
- A pack workflow may tell the agent to hand work to a toolkit agent, and some toolkit agents have a
  shell. The policy hook still checks each command.
- `--grant cmd` becomes an unrestricted shell for that agent on the host; a pattern such as
  `cmd.pattern` is not enforced.
- The terminal check stops scripts, not an agent that drives a pseudo-terminal. Against an agent, the
  guard is the policy hook, which asks before pack commands and `rollback`. An agent running without the
  hook is not stopped.
- `safety.host-config-write` covers the files listed above. Other files a host reads, such as
  `package.json` scripts, are not covered.
- The copy compares each directory before and after reading it. A swap made and undone between those
  two checks is not seen.
- The explorer is a command, not an interactive screen or a web page.
- Verified on macOS and on Linux (Debian, Node 24) with local directories, `file://` git repositories and
  a registry index read from a file and from a local http server. A real company git server, an https
  registry, Windows, and a real Claude Code or Codex session reading the generated files have not been
  tried.
