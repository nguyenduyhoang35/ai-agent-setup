#!/usr/bin/env bash
# Runs the runtime isolation tests against the bubblewrap provider on a real Linux kernel, as an
# unprivileged user, in a throwaway container. Usage: scripts/verify-linux-isolation.sh [image]
#
# The container is only the place the tests run: bubblewrap creates its own namespaces inside it with
# the kernel of the Docker host (for example the colima VM). Docker's default seccomp and AppArmor
# profiles forbid creating user namespaces, and Docker's masked /proc paths forbid mounting a new
# procfs, so the container runs with them unconfined; the sandbox under test is bubblewrap's, not
# Docker's. On a Docker host where AppArmor restricts unprivileged user namespaces (Ubuntu 24.04),
# /usr/bin/bwrap also needs an AppArmor profile granting `userns` on that host; without it the
# provider refuses to start anything (fail closed). Prints the kernel, distribution and bwrap version.
#
# With --fail-closed, runs only `isolation check --json` and expects the restricted profile to be
# refused (exit 2): use it on a host where bwrap cannot create a sandbox.
set -euo pipefail
MODE=tests
if [ "${1:-}" = "--fail-closed" ]; then MODE=fail-closed; shift; fi
IMAGE="${1:-node:24-bookworm}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
docker run --rm \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined \
  -e MODE="$MODE" -v "$ROOT:/src:ro" "$IMAGE" bash -euo pipefail -c '
    apt-get update -qq >/dev/null && apt-get install -y -qq bubblewrap git >/dev/null
    echo "kernel: $(uname -srm)"; echo "distribution: $(. /etc/os-release; echo "$PRETTY_NAME")"
    echo "bwrap: $(bwrap --version)"; echo "node: $(node -v)"
    useradd -m tester
    tar -C /src --exclude=./node_modules --exclude=./dist --exclude=./.git -cf - . | tar -C /home/tester -xf - --one-top-level=w
    chown -R tester /home/tester/w
    if [ "$MODE" = fail-closed ]; then
      su tester -c "cd ~/w && npm ci --silent && npm run build --silent && \
        { node bin/cli.js isolation check --json; echo \"isolation-check-exit=\$?\"; }"
    else
      su tester -c "cd ~/w && git init -q && npm ci --silent && npm run build --silent && \
        npx vitest run tests/unit/isolation tests/security/runtime-isolation.test.ts tests/unit/cli/main.test.ts"
    fi
  '
