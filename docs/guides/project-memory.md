# Project memory and handoff (preview)

`create-ai-agent-setup memory` keeps the anti-patterns, decisions and conventions of a project, with
the evidence behind each one. `handoff` records where work stands for the next session. Both are a
preview and not part of 2.1.2.

Memory gives advice. It never changes code, never decides a gate and never approves anything. An
entry reaches an agent only after a person approves it.

## Entries

An entry has a kind (`anti-pattern`, `decision`, `convention`), a title, a statement, a scope (path
globs) and evidence. It is stored in `.ai-agent-setup/memory/<id>.json` and committed with the project.
An agent running under `--isolation restricted` can read it but not write it.

| Evidence | Checked how | Counts as |
|---|---|---|
| `run:<run-id>` | The run's events are signed and verify (integrity VERIFIED) | verified |
| `commit:<sha>` | The commit exists in this repository | verified |
| `file:<path>`, `url:<address>`, `note:<text>` | Recorded only | unverified |

Evidence that points at nothing, or at a run whose integrity is VIOLATED, is **broken**. An entry with
broken evidence cannot be approved, and `memory check` reports it.

Confidence comes from the evidence, not from the author: **low** when nothing is verified, **medium**
with one verified piece, **high** with two or more different verified pieces. An anti-pattern needs
at least one verified piece to be approved.

## Commands

| Command | What it does |
|---|---|
| `memory propose --kind … --title … --statement … --scope globs --evidence …` | Adds a proposal (repeat `--evidence`) |
| `memory approve\|reject\|retire <id> --by "<your name>" [--reason …]` | A person's decision: needs an interactive terminal and the id typed back. The name is yours to give |
| `memory revise <id> [--title] [--statement] [--scope] [--evidence]` | A new version, back to proposed: it needs approval again |
| `memory rollback <id> --to <version> --by "<your name>"` | Restores an earlier version as a new one; history is never deleted |
| `memory list`, `memory show <id>` | Entries, and every version with who decided and why |
| `memory relevant --files <paths>` | What an agent receives for those files |
| `memory check` | Checks the evidence of approved entries again; exit 1 when some is broken or a record was tampered with |
| `handoff write [--message "…"]`, `handoff show` | Writes or shows the latest handoff |

## Trust

Outside a sandbox anyone can edit a JSON file, so a decision is signed with the project key of the
machine where it was made (HMAC, key outside the project, created the same way as for run approvals).
When records are read:

- **signed**: signed with this machine's key and unchanged. Used.
- **committed**: decided on another machine (or before a key existed), committed, and unchanged since.
  Used: the commit is the review point.
- **unverified**: neither of the above, for example an approval added by hand and not committed. Not
  used; listed.
- **violated**: a version signed with this machine's key was changed. Not used, and cannot be revised.

## Context and handoff

`spec context <id> <task>` adds the approved, trusted entries whose scope matches the task's files, as
items of kind `memory`. A package built before an entry changed is reported stale by `spec resume`.

`handoff write` collects, without asking an agent:
- for each locked spec, the tasks done, in progress (with their notes), next and blocked;
- the five most recent runs with their status and integrity;
- the files changed in the working tree;
- the approved memory for those files;
- the next steps that follow from all of the above.

Task states are claims; only verification decides PASS. Handoffs are written to
`.ai-agent-setup/handoff/` and are not committed.

## Limits

- An agent inside the sandbox cannot propose an entry, because the memory folder is read-only there.
  Proposals come from a person, or from a process outside the sandbox.
- The text of an approved entry goes into the agent's context. The person approving it is responsible
  for what it says.
- The trust of a committed record rests on review of the commit, not on a signature this machine can
  check.
