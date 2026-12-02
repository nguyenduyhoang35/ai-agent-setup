#!/bin/bash
# Hook: console-log-warn
# Type: PostToolUse
# Trigger: Edit, Write
# Purpose: Warn about console statements in production code

set +e
command -v node > /dev/null 2>&1 || exit 0
LIB="$(dirname "$0")/../lib/hook-input.cjs"

FILE_PATH=$(node "$LIB" get file_path)
case "$FILE_PATH" in
    *.test.*|*.spec.*) exit 0 ;;
    *.js|*.jsx|*.ts|*.tsx) ;;
    *) exit 0 ;;
esac
[ -f "$FILE_PATH" ] || exit 0

COUNT=$(grep -cE 'console\.(log|debug|info|warn|error|trace)' "$FILE_PATH")
[ "${COUNT:-0}" -gt 0 ] || exit 0

printf 'Found %s console statement(s) in %s. Remove debug output before committing, or use a logger.' "$COUNT" "$FILE_PATH" \
    | HOOK_EVENT=PostToolUse node "$LIB" say
exit 0
