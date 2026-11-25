#!/usr/bin/env bash
# Stream a release into the preview and install it as the releases directory's owner.
set -euo pipefail

sha=${1:-}
account=${2:-}
rollback=${3:-}
[[ "$sha" =~ ^[0-9a-f]{40}$ && -n "$account" && $# -le 3 && ("$rollback" = "" || "$rollback" = --no-rollback) ]] || {
  echo "usage: ship.sh <full commit SHA> <DEPLOY_ACCOUNT> [--no-rollback] <archive" >&2
  exit 2
}
RELEASES=/srv/pol-releases
shipped=$RELEASES/.incoming/$sha
me=$(id -un)

if ! id -u "$account" >/dev/null 2>&1; then
  as=$me
  why="the SSH account: there is no account $account here yet"
elif [ ! -d "$RELEASES" ]; then
  as=$account
  why="who owns $RELEASES, made now"
elif [ -n "$(find "$RELEASES" -maxdepth 0 -user "$account")" ]; then
  as=$account
  why="who owns $RELEASES"
else
  as=$me
  why="the SSH account: $RELEASES is not $account's yet (see the runner setup in README.md)"
fi
# As the account that installs; from a directory it may read.
run_as() {
  if [ "$as" = "$me" ]; then
    "$@"
  else
    (cd / && sudo -u "$as" -H "$@")
  fi
}

echo "== shipped and installed as $as, $why"
[ -d "$RELEASES" ] || { sudo mkdir -p "$RELEASES" && sudo chown "$as:" "$RELEASES"; }
# The lock stays held through unpacking, installation and the post-switch check.
run_as bash -c '
  set -euo pipefail
  exec 9>>"$1/.deploy.lock"
  flock 9
  export POL_PREVIEW_LOCKED=1
  free=$(df -Pk "$1" | awk "NR == 2 { print \$4 }")
  if ! [[ "$free" =~ ^[0-9]+$ ]] || [ "$free" -lt 1048576 ]; then
    echo "preview disk: ${free:-unknown} KiB free; 1048576 KiB needed" >&2
    exit 1
  fi
  shipped=$2
  cleanup() { rm -rf -- "$shipped"; }
  trap cleanup EXIT
  rm -rf -- "$2"
  mkdir -p "$2"
  tar -xz -C "$2"
  bash "$2/deploy/polis.exe.xyz/install.sh" deploy "$2" ${3:+"$3"} </dev/null
' ship "$RELEASES" "$shipped" "$rollback"
