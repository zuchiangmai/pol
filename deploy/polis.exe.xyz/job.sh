#!/usr/bin/env bash
# The steps of the deploy job (.github/workflows/deploy-preview.yml), run on the
# machine by its runner, as DEPLOY_ACCOUNT (runner.env), from the runner's
# checkout of main with its history. The workflow downloads CI's release of the
# commit; this script does the rest:
#
#   1. asks sudo whether this checkout's install.sh may run each of its
#      privileged lines (`install.sh allowed`): with the sudoers file out of
#      date it stops here, before anything changes;
#   2. asks scripts/preview-job.ts whether the commit moves the preview
#      forward, by git ancestry in this checkout. When the live release is the
#      same commit or already contains it, the run skips, successfully;
#   3. unpacks the archive into /srv/pol-releases/.incoming/<SHA>/, removes the
#      archive, and runs this checkout's `install.sh deploy` on it: install,
#      switch, check, roll back on failure;
#   4. deletes the artifact on GitHub once it is installed or skipped (a
#      warning when that fails: GitHub removes it a day after CI made it);
#   5. writes the run's summary (preview-job.ts summary) to the log and to
#      $GITHUB_STEP_SUMMARY, and exits 0 only when the run skipped, or the
#      release is live and passed. A rollback, of any kind, is red.
#
# Nothing of the release stays beside it: the archive is removed once
# unpacked, and what was unpacked is a release or is removed. The checkout's
# install.sh is the one run, not the release's own: it is the one `allowed`
# asked about, and a release made before 2026-11-25 has none.
#
# usage: job.sh automatic <full commit SHA> <CI run id> <artifact directory>
#
# The job's GitHub variables: GITHUB_SERVER_URL, GITHUB_REPOSITORY and
# GITHUB_API_URL, GITHUB_TOKEN (the job's own, to delete the artifact),
# GITHUB_STEP_SUMMARY. POL_MACHINE_ROOT stands for the machine's / where this
# is proved locally (scripts/preview-deploy.test.ts,
# scripts/rehearse-preview-deploy.sh), as for install.sh.
set -euo pipefail

mode=${1:-}
commit=${2:-}
run=${3:-}
dir=${4:-}
if [ "$mode" != automatic ] || ! [[ "$commit" =~ ^[0-9a-f]{40}$ && "$run" =~ ^[0-9]+$ && -n "$dir" ]]; then
  echo "usage: job.sh automatic <full commit SHA> <CI run id> <artifact directory>" >&2
  exit 2
fi

checkout=$(cd "$(dirname "$0")/../.." && pwd -P)
install=$checkout/deploy/polis.exe.xyz/install.sh
job=$checkout/scripts/preview-job.ts
ROOT=${POL_MACHINE_ROOT:-}
RELEASES=$ROOT/srv/pol-releases
LIVE=$ROOT/srv/pol
RESULT=$RELEASES/.last-deploy.json
BACKUP=$ROOT/srv/pol-backups/last.json
archive=$dir/pol-$commit.tar.gz
shipped=$RELEASES/.incoming/$commit
name=pol-release-$commit
trigger="automatic, after CI passed on main: ${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/$run"
artifact="kept: not installed; GitHub removes it a day after CI made it"

# The summary, in the log and on the run's page; its status is the run's.
report() {
  local said status=0
  said=$(node "$job" summary "$commit" --trigger "$trigger" --releases "$RELEASES" --live "$LIVE" \
    --result "$RESULT" --backup "$BACKUP" --artifact "$artifact" "$@") || status=$?
  if [ -z "$said" ] || [ "$status" -gt 1 ]; then
    said="### Preview: the run's summary could not be made; see the log"
    status=1
  fi
  echo "$said"
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$said" >>"$GITHUB_STEP_SUMMARY"
  return "$status"
}

stop() {
  report --stopped "$1" || true
  exit 1
}

# Deletes the artifact; a run is as green as its deploy whether or not it could.
forget() {
  if artifact=$(node "$job" forget "$name" --run "$run"); then
    echo "$artifact"
  else
    [ -n "$artifact" ] || artifact="kept: its deletion could not be asked; GitHub removes it a day after CI made it"
    echo "::warning::the release's artifact was not deleted: $artifact"
  fi
}

[ -d "$RELEASES" ] && [ -w "$RELEASES" ] ||
  stop "$(id -un) cannot write $RELEASES: deploy/polis.exe.xyz/runner-setup.sh gives it the releases"

echo "== the sudo rights for this install.sh"
bash "$install" allowed ||
  stop "the sudo rights of $(id -un) are out of date for this install.sh: deploy/polis.exe.xyz/runner-setup.sh sudoers makes them again; see the log"

echo "== whether $commit moves the preview forward"
decided=$(node "$job" forward "$commit" --releases "$RELEASES" --live "$LIVE" --git "$checkout") ||
  stop "whether $commit moves the preview forward could not be told; see the log"
echo "$decided"
why=${decided#*: }
case ${decided%%:*} in
skip)
  forget
  report --skipped "$why"
  exit
  ;;
deploy) ;;
*) stop "$why" ;;
esac

echo "== shipped into $shipped"
[ -f "$archive" ] || stop "the artifact has no pol-$commit.tar.gz; see the log"
rm -rf "$shipped"
mkdir -p "$shipped"
if ! tar -xzf "$archive" -C "$shipped"; then
  rm -rf "$shipped"
  stop "pol-$commit.tar.gz could not be unpacked; see the log"
fi
rm -f "$archive"

echo "== installed and made live"
status=0
bash "$install" deploy "$shipped" </dev/null || status=$?
rm -rf "$shipped"
[ ! -d "$RELEASES/$commit" ] || forget
report --deployed "$status"
