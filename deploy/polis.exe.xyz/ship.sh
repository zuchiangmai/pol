#!/usr/bin/env bash
# The half of deploy.sh that runs on the machine, as the SSH account (exedev,
# who has sudo): deploy.sh sends this script over SSH and the release's archive
# on stdin. It unpacks the archive into /srv/pol-releases/.incoming/<sha>/ and
# runs the install.sh inside it (`install.sh deploy`), both as the account that
# owns /srv/pol-releases:
#
#   - DEPLOY_ACCOUNT (runner.env), once deploy/polis.exe.xyz/runner-setup.sh
#     has made it and given it the releases: the account the deploy job's
#     runner runs as;
#   - until then the SSH account itself, as every deploy did before the runner.
#
# Who owns the directory is the switch, and the wizard gives the directory
# away last, after all in it: before that everything is the SSH account's and
# only it installs, after it everything is DEPLOY_ACCOUNT's and only that
# account installs. No release is installed by one and carried into or made
# live by the other.
#
# usage: ship.sh <full commit SHA> <DEPLOY_ACCOUNT> [--no-rollback] <archive.tar.gz on stdin>
#
# --no-rollback is passed on to `install.sh deploy`: deploy.sh is given it by
# reset.sh, and arguments are what reaches this script over SSH and install.sh
# through sudo -u.
#
# POL_MACHINE_ROOT stands for the machine's / where this is proved locally
# (scripts/preview-deploy.test.ts), as for install.sh.
set -euo pipefail

sha=${1:-}
account=${2:-}
rollback=${3:-}
[[ "$sha" =~ ^[0-9a-f]{40}$ && -n "$account" && $# -le 3 && ("$rollback" = "" || "$rollback" = --no-rollback) ]] || {
  echo "usage: ship.sh <full commit SHA> <DEPLOY_ACCOUNT> [--no-rollback] <archive" >&2
  exit 2
}
RELEASES=${POL_MACHINE_ROOT:-}/srv/pol-releases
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
  why="the SSH account: $RELEASES is not $account's yet (deploy/polis.exe.xyz/runner-setup.sh gives it)"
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
# shellcheck disable=SC2016
run_as bash -c 'rm -rf "$1" && mkdir -p "$1" && tar -xz -C "$1"' unpack "$shipped"

echo "== installed and made live"
run_as bash "$shipped/deploy/polis.exe.xyz/install.sh" deploy "$shipped" ${rollback:+"$rollback"} </dev/null
