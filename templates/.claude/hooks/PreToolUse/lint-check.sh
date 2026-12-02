#!/bin/bash
# Hook: lint-check
# Type: PreToolUse
# Trigger: Bash(git commit)
# Purpose: Lint staged files before git commit. Warning only: never blocks.

set +e
command -v node > /dev/null 2>&1 || exit 0
LIB="$(dirname "$0")/../lib/hook-input.cjs"

COMMAND=$(node "$LIB" get command)
case "$COMMAND" in *"git commit"*) ;; *) exit 0 ;; esac
git rev-parse --git-dir > /dev/null 2>&1 || exit 0

# Staged files with one of the given extensions, as an array (names may contain spaces).
STAGED=()
staged() {
    STAGED=()
    while IFS= read -r -d '' file; do
        case "$file" in $1) STAGED+=("$file") ;; esac
    done < <(git diff --cached --name-only --diff-filter=ACM --relative -z 2> /dev/null)
}

MESSAGE=""
shopt -s extglob
staged '*.@(js|jsx|ts|tsx)'
if [ ${#STAGED[@]} -gt 0 ] && grep -qs '"eslint"' package.json && [ -x node_modules/.bin/eslint ]; then
    node_modules/.bin/eslint --quiet "${STAGED[@]}" > /dev/null 2>&1 || MESSAGE="ESLint found issues in staged files. Run: npx eslint --fix <files>"
fi

staged '*.py'
if [ ${#STAGED[@]} -gt 0 ]; then
    if command -v ruff > /dev/null 2>&1; then
        ruff check -q "${STAGED[@]}" > /dev/null 2>&1 || MESSAGE="$MESSAGE
Ruff found issues in staged files. Run: ruff check --fix <files>"
    elif command -v flake8 > /dev/null 2>&1; then
        flake8 "${STAGED[@]}" > /dev/null 2>&1 || MESSAGE="$MESSAGE
Flake8 found issues in staged files."
    fi
fi

printf '%s' "$MESSAGE" | HOOK_EVENT=PreToolUse node "$LIB" say
exit 0
