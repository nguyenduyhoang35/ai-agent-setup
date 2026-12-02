# Hooks System

Hooks are automated scripts that run before/after Claude Code tool operations. They help enforce quality standards, automate formatting, and track session activity.

## Hook Types

| Type | When | Use Case |
|------|------|----------|
| **PreToolUse** | Before tool executes | Block dangerous operations, validate input |
| **PostToolUse** | After tool executes | Auto-format, type-check, lint |
| **Lifecycle** | Session events | Summary, cost tracking, cleanup |

## Available Hooks

### PreToolUse

| Hook | Trigger | Purpose |
|------|---------|---------|
| `security-scan.sh` | Write/Edit | Warn about secrets/credentials (does not block) |
| `lint-check.sh` | Bash(git commit) | Lint staged files before commit (does not block) |

### PostToolUse

| Hook | Trigger | Purpose |
|------|---------|---------|
| `auto-format.sh` | Write/Edit | Format the edited file (Prettier, Ruff/Black, gofmt, rustfmt) |
| `typescript-check.sh` | Write/Edit (*.ts, *.tsx) | Type-check the project, report the edited file |
| `console-log-warn.sh` | Write/Edit | Warn about console statements |

### Lifecycle

| Hook | Event | Purpose |
|------|-------|---------|
| `session-summary.sh` | Stop | Log session summary |
| `cost-tracker.sh` | Stop | Log activity (does not measure tokens) |

`Stop` fires after every response, not only when the session ends. Hooks need Node.js; without it they do nothing.

## Configuration

Hooks are configured in `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "command",
            "command": "\"$CLAUDE_PROJECT_DIR\"/.claude/hooks/PreToolUse/security-scan.sh"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "command",
            "command": "\"$CLAUDE_PROJECT_DIR\"/.claude/hooks/PostToolUse/auto-format.sh"
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "\"$CLAUDE_PROJECT_DIR\"/.claude/hooks/Lifecycle/session-summary.sh"
          }
        ]
      }
    ]
  }
}
```

## Input and output

Claude Code passes the input as JSON on **stdin** (there is no `$TOOL_INPUT` variable):

```json
{"hook_event_name": "PostToolUse", "tool_name": "Edit", "tool_input": {"file_path": "/repo/a.ts", "new_string": "..."}}
```

`lib/hook-input.cjs` reads it and wraps messages in the JSON Claude Code displays; plain text on stdout
is not shown. `CLAUDE_PROJECT_DIR` is the project root.

## Creating Custom Hooks

1. Create a shell script in the appropriate folder
2. Make it executable: `chmod +x your-hook.sh`
3. Add configuration to `settings.json`

### Hook Script Template

```bash
#!/bin/bash
# Hook: your-hook-name
# Type: PreToolUse | PostToolUse | Lifecycle
# Purpose: Describe what this hook does

set +e
LIB="$(dirname "$0")/../lib/hook-input.cjs"

# Parse input: `get <tool_input field>`, or `get text` for everything being written
FILE_PATH=$(node "$LIB" get file_path)

# Your logic here, then tell the user (and, after a tool ran, Claude):
echo "Message" | HOOK_EVENT=PostToolUse node "$LIB" say

# Exit codes:
# 0 = continue
# 2 = block the tool (PreToolUse) and show stderr to Claude; other codes do not block
exit 0
```

## Best Practices

1. **Keep hooks fast** — Long-running hooks slow down the workflow
2. **Graceful failure** — PostToolUse hooks should warn, not block
3. **Idempotent** — Running multiple times should produce same result
4. **Log clearly** — Output should be actionable
5. **Test independently** — Each hook should work standalone

## Disabling Hooks

To disable all hooks temporarily:

```json
{
  "hooks": {}
}
```

To disable a specific hook, remove its entry from `settings.json`.

## Troubleshooting

**Hook not running?**
- Check `matcher` pattern matches the tool
- Verify script is executable (`chmod +x`)
- Check script path is correct

**Hook blocking unexpectedly?**
- Check exit code (0 = pass, 2 = block)
- Review script logic for false positives

**Debug output:**
- Run it by hand: `echo '{"tool_input":{"file_path":"/repo/a.ts"}}' | .claude/hooks/PostToolUse/console-log-warn.sh`
- Run `claude --debug` to see hook execution
