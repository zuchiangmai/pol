#!/usr/bin/env bash
# Install the preview account's sudo policy from a reviewed checkout.
# Account creation, registration and service checks are in README.md.
set -euo pipefail

[ "$#" -eq 1 ] && [ "$1" = sudoers ] || {
  echo "usage: runner-setup.sh sudoers; see README.md for runner registration" >&2
  exit 2
}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
. "$here/runner.env"
host=polis.exe.xyz
sha=$(git -C "$repo" rev-parse --short=12 HEAD)
policy=$(bash "$here/install.sh" privileged | node "$repo/scripts/preview-sudoers.ts" "$DEPLOY_ACCOUNT" "$sha")

printf '%s\n' "$policy" | ssh "$host" "set -eu; f=\$(mktemp); trap 'rm -f \"\$f\"' EXIT; cat >\"\$f\"; sudo visudo -cf \"\$f\"; sudo install -o root -g root -m 0440 \"\$f\" /etc/sudoers.d/$DEPLOY_ACCOUNT"
ssh "$host" "cd / && sudo -u $DEPLOY_ACCOUNT -H bash -s allowed" <"$here/install.sh"
