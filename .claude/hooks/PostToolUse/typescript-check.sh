#!/bin/bash
# Hook: typescript-check
# Type: PostToolUse
# Trigger: Edit, Write (*.ts, *.tsx)
# Purpose: Report type errors in the edited file, using the project's tsconfig

set +e
command -v node > /dev/null 2>&1 || exit 0
LIB="$(dirname "$0")/../lib/hook-input.cjs"

FILE_PATH=$(node "$LIB" get file_path)
case "$FILE_PATH" in *.ts|*.tsx) ;; *) exit 0 ;; esac
[ -f "$FILE_PATH" ] || exit 0
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
[ -f tsconfig.json ] && [ -x node_modules/.bin/tsc ] || exit 0

# `tsc <file>` would ignore tsconfig.json, so check the project and keep this file's errors.
RELATIVE=$(node -p 'const p = require("node:path"), f = require("node:fs"); p.relative(f.realpathSync("."), f.realpathSync(process.argv[1])).split(p.sep).join("/")' "$FILE_PATH")
ERRORS=$(node_modules/.bin/tsc --noEmit -p . 2>&1 | grep -F "$RELATIVE(" | grep -E 'error TS[0-9]+' | head -20)
[ -z "$ERRORS" ] && exit 0

printf 'TypeScript errors in %s:\n%s' "$RELATIVE" "$ERRORS" | HOOK_EVENT=PostToolUse node "$LIB" say
exit 0
