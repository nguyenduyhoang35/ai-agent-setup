#!/bin/bash
# Hook: security-scan
# Type: PreToolUse
# Trigger: Write, Edit
# Purpose: Warn about secrets/credentials before they are written. Warning only: never blocks.

set +e
command -v node > /dev/null 2>&1 || exit 0
LIB="$(dirname "$0")/../lib/hook-input.cjs"

SECRET_PATTERNS=(
    # API keys
    'AKIA[0-9A-Z]{16}'                          # AWS access key
    'sk-[a-zA-Z0-9_-]{40,}'                     # OpenAI / Anthropic API key
    'sk_(live|test)_[a-zA-Z0-9]{24}'            # Stripe key
    'gh[po]_[a-zA-Z0-9]{36}'                    # GitHub token
    'xox[bp]-[a-zA-Z0-9-]+'                     # Slack token

    # Private keys
    '-----BEGIN ([A-Z]+ )?PRIVATE KEY-----'
    '-----BEGIN PGP PRIVATE KEY BLOCK-----'
)
ASSIGNMENT_PATTERN="(password|secret|api_key|token)[[:space:]]*[:=][[:space:]]*[\"'][^\"']{8,}[\"']"

CONTENT=$(node "$LIB" get text)
[ -z "$CONTENT" ] && exit 0

FOUND=""
for pattern in "${SECRET_PATTERNS[@]}"; do
    if printf '%s' "$CONTENT" | grep -qE -e "$pattern"; then FOUND="$FOUND\n  - $pattern"; fi
done
if printf '%s' "$CONTENT" | grep -qiE -e "$ASSIGNMENT_PATTERN"; then
    FOUND="$FOUND\n  - password/secret/api_key/token assigned to a literal"
fi
[ -z "$FOUND" ] && exit 0

printf '%b' "Potential secret detected. Matched patterns:$FOUND\nUse environment variables or placeholder values instead." \
    | HOOK_EVENT=PreToolUse node "$LIB" say
exit 0
