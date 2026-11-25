#!/usr/bin/env bash
# Puts the committed HEAD of pol on https://polis.exe.xyz, by hand, from a
# laptop with SSH access to the machine. Run from anywhere; it finds the
# repository from where it lives. It is made of the two halves a pipeline runs
# on two machines, with the shipping in between:
#
#   1. build.sh, here: the release of HEAD as one archive. Nothing is sent
#      while it builds, and it refuses a tree with uncommitted changes.
#   2. the archive goes over SSH and is unpacked on the machine, into
#      /srv/pol-releases/.incoming/<full commit SHA>/.
#   3. install.sh, on the machine, the copy inside that release: its runtime
#      dependencies, then the switch and the restart, the check of what
#      https://polis.exe.xyz answers, and the way back to the release that was
#      live when that fails (`install.sh deploy`). Its last lines say which
#      state the preview ended in; this exits non-zero whenever it is not the
#      new release, live and passed.
#
#   deploy/polis.exe.xyz/deploy.sh                 the above
#   deploy/polis.exe.xyz/deploy.sh --no-rollback   a release that fails its check
#                                                  stays live, and the run fails:
#                                                  reset.sh, after it has set the
#                                                  city's data aside
#
# Each release gets its own directory; /srv/pol points to the live one,
# /srv/pol-previous to the one before, and /srv/pol-data stays across
# releases: nothing here reads it. The iroh relay of same-network transfer
# runs beside the host (pol-iroh-relay.service).
#
# Steps 2 and 3 are ship.sh, sent over SSH with the archive. It runs them as
# the account that owns /srv/pol-releases, and says which: DEPLOY_ACCOUNT
# (runner.env, the account the deploy job's runner runs as) once
# deploy/polis.exe.xyz/runner-setup.sh has made it and given it the releases,
# the SSH account before that, as it always did. Either way one account owns
# and installs every release.
set -euo pipefail

HOST=polis.exe.xyz
RELEASES=/srv/pol-releases

rollback=
for arg in "$@"; do
  case "$arg" in
  --no-rollback) rollback=$arg ;;
  *)
    echo "deploy: unknown argument $arg" >&2
    exit 2
    ;;
  esac
done

here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=runner.env
. "$here/runner.env"
out=$(mktemp -d "${TMPDIR:-/tmp}/pol-release.XXXXXX")
trap 'rm -rf "$out"' EXIT

"$here/build.sh" "$out"
# The one archive build.sh made; its name says which commit it is.
archive=$(echo "$out"/pol-*.tar.gz)
sha=${archive##*/pol-}
sha=${sha%.tar.gz}
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || {
  echo "deploy: build.sh left no release in $out" >&2
  exit 1
}

echo "== release $sha, shipped to $HOST"
# stdin carries the archive, so the script goes as the argument of bash -c, in
# single quotes the remote shell keeps as they are (each ' in it as '\'').
ship=$(<"$here/ship.sh")
quote="'\\''"
ship=${ship//\'/$quote}
ssh "$HOST" "bash -c '$ship' ship.sh $sha $DEPLOY_ACCOUNT $rollback" <"$archive"
