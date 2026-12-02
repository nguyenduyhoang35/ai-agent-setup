#!/bin/bash
# Hook: auto-format
# Type: PostToolUse
# Trigger: Edit, Write
# Purpose: Format the edited file with the formatter the project already uses

set +e
command -v node > /dev/null 2>&1 || exit 0
LIB="$(dirname "$0")/../lib/hook-input.cjs"

FILE_PATH=$(node "$LIB" get file_path)
[ -f "$FILE_PATH" ] || exit 0
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0

case "${FILE_PATH##*.}" in
    js|jsx|ts|tsx|json|css|scss|md|html|yaml|yml)
        # Only the version installed in the project: never download a formatter.
        if [ -x node_modules/.bin/prettier ] && { grep -qs '"prettier"' package.json || [ -f .prettierrc ] || [ -f .prettierrc.json ]; }; then
            node_modules/.bin/prettier --write "$FILE_PATH" > /dev/null 2>&1
        fi
        ;;
    py)
        if command -v ruff > /dev/null 2>&1; then ruff format -q "$FILE_PATH" > /dev/null 2>&1
        elif command -v black > /dev/null 2>&1; then black -q "$FILE_PATH" > /dev/null 2>&1; fi
        ;;
    go) command -v gofmt > /dev/null 2>&1 && gofmt -w "$FILE_PATH" > /dev/null 2>&1 ;;
    rs) command -v rustfmt > /dev/null 2>&1 && rustfmt "$FILE_PATH" > /dev/null 2>&1 ;;
esac
exit 0
