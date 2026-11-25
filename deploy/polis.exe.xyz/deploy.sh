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
# Each release gets its own directory; /srv/pol points to the live one,
# /srv/pol-previous to the one before, and /srv/pol-data stays across
# releases: nothing here reads it. The iroh relay of same-network transfer
# runs beside the host (pol-iroh-relay.service).
#
# On the machine, steps 2 and 3 run as DEPLOY_ACCOUNT (runner.env), the
# account the deploy job's runner runs as: every release belongs to that one
# account, whichever way it came, and this path uses the sudo rights the
# pipeline has, no more. deploy/polis.exe.xyz/runner-setup.sh makes the account.
set -euo pipefail

HOST=polis.exe.xyz
RELEASES=/srv/pol-releases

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
shipped=$RELEASES/.incoming/$sha
# As the account that installs, from a directory it may read.
as="cd / && sudo -u $DEPLOY_ACCOUNT -H"

echo "== release $sha, shipped to $HOST"
# The releases' directory belongs to the account that installs; it is made here only on a machine that has none.
ssh "$HOST" "set -e
id -u $DEPLOY_ACCOUNT >/dev/null 2>&1 || { echo 'deploy: $HOST has no account $DEPLOY_ACCOUNT; deploy/polis.exe.xyz/runner-setup.sh makes it' >&2; exit 1; }
[ -d $RELEASES ] || { sudo mkdir -p $RELEASES && sudo chown $DEPLOY_ACCOUNT: $RELEASES; }
$as bash -c 'rm -rf $shipped && mkdir -p $shipped && tar -xz -C $shipped'" <"$archive"

echo "== installed and made live on $HOST"
ssh "$HOST" "$as bash $shipped/deploy/polis.exe.xyz/install.sh deploy $shipped"
