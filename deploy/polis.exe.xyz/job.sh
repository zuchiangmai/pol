#!/usr/bin/env bash
# The steps of the deploy workflow (.github/workflows/deploy-preview.yml) run
# on the machine by its runner, as DEPLOY_ACCOUNT (runner.env), from the
# runner's checkout of main with its history. Three modes, one for each job
# that runs here.
#
# automatic <SHA> <CI run id> <artifact directory>: the workflow downloads
# CI's release of the commit; this does the rest:
#
#   1. asks sudo whether this checkout's install.sh may run each of its
#      privileged lines (`install.sh allowed`): with the sudoers file out of
#      date it stops here, before anything changes;
#   2. asks scripts/preview-job.ts whether the commit moves the preview
#      forward, by git ancestry in this checkout. When the live release is the
#      same commit or already contains it, the run skips, successfully;
#      except that the commit that is live is checked again instead, when
#      .last-deploy.json does not say it passed its check (a deploy stopped
#      after its switch): this checkout's `install.sh switch` of the live
#      release, which switches nothing; green only when it passes;
#   3. unpacks the archive into /srv/pol-releases/.incoming/<SHA>/, removes the
#      archive, and runs this checkout's `install.sh deploy` on it: install,
#      switch, check, roll back on failure;
#   4. deletes the artifact on GitHub once it is installed or skipped (a
#      warning when that fails: GitHub removes it a day after it was uploaded);
#   5. writes the run's summary (preview-job.ts summary) to the log and to
#      $GITHUB_STEP_SUMMARY, and exits 0 only when the run skipped, or the
#      release is live and passed. A rollback, of any kind, is red.
#
# look <SHA> <run id>, then manual <SHA> <run id> <artifact directory>: a run started
# by hand (Run workflow) with a commit that a person typed. Before anything
# else uses it, it must be a full commit SHA, and the run must be from main
# (the scripts run are the checkout's). Then preview-job.ts manual decides,
# from main's history and the releases on the machine: a commit that is not
# on main is refused; a release kept on the machine is made live as it is; one
# that is not is built first. The only-forward rule is not asked: going back
# is what a run by hand is for.
#
#   look    changes nothing. A refusal ends the run here, red, with its
#           summary, before anything is built or installed. Otherwise it says
#           commit=<SHA> and build=true|false in $GITHUB_OUTPUT: whether a
#           hosted runner builds the release before the deploy.
#   manual  the deploy, in the preview's concurrency group: install.sh
#           allowed as in 1, then the same decision again, as a deploy may
#           have run since the look. A kept release is made live by this
#           checkout's `install.sh switch` (activate, check, roll back on
#           failure); otherwise the release the build of this run left in the
#           artifact directory is installed as in 3. A built release not used
#           is deleted on GitHub all the same; summary and exit as in 5.
#
# Nothing of the release stays beside it: the archive is removed once
# unpacked, and what was unpacked is a release or is removed. The checkout's
# install.sh is the one run, not the release's own: it is the one `allowed`
# asked about, and a release made before 2026-11-25 has none.
#
# usage: job.sh automatic <full commit SHA> <CI run id> <artifact directory>
#        job.sh look <full commit SHA> <run id>
#        job.sh manual <full commit SHA> <run id> <artifact directory>
#
# The run is the one whose artifact is deleted, and linked to from the
# summary: CI's, or by hand this run itself ($GITHUB_RUN_ID, given by the
# workflow). The job's GitHub variables: GITHUB_SERVER_URL, GITHUB_REPOSITORY
# and GITHUB_API_URL, GITHUB_TOKEN (the job's own, to delete the artifact),
# GITHUB_STEP_SUMMARY; by hand also GITHUB_REF, GITHUB_ACTOR,
# GITHUB_TRIGGERING_ACTOR and GITHUB_OUTPUT. POL_MACHINE_ROOT stands for the
# machine's / where this is proved locally (scripts/preview-deploy.test.ts,
# scripts/rehearse-preview-deploy.sh), as for install.sh.
set -euo pipefail

mode=${1:-}
commit=${2:-}
run=${3:-}
dir=${4:-}

usage() {
  echo "usage: job.sh automatic <full commit SHA> <CI run id> <artifact directory>
       job.sh look <full commit SHA> <run id>
       job.sh manual <full commit SHA> <run id> <artifact directory>" >&2
  exit 2
}

case $mode in
automatic | manual) [ $# -eq 4 ] && [ -n "$dir" ] || usage ;;
look) [ $# -eq 3 ] || usage ;;
*) usage ;;
esac
[[ "$run" =~ ^[0-9]+$ ]] || usage

# Adds lines to the run's page, when there is one.
summarize() {
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || printf '%s\n' "$@" >>"$GITHUB_STEP_SUMMARY"
}

# What a person typed is not repeated anywhere: not in the log, not on the run's page.
if ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  [ "$mode" != automatic ] || usage
  said="### Preview: refused: what was typed is not the full SHA of a commit (40 characters, 0-9 and a-f)"
  echo "$said" >&2
  summarize "$said"
  exit 1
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
server=${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs
# What becomes of an artifact the job does not delete.
aging="GitHub removes it a day after it was uploaded"
if [ "$mode" = automatic ]; then
  trigger="automatic, after CI passed on main: $server/$run"
else
  started=${GITHUB_ACTOR:-someone}
  again=${GITHUB_TRIGGERING_ACTOR:-$started}
  [ "$again" = "$started" ] || started="$started, run again by @$again"
  trigger="by hand (Run workflow), started by @$started: $server/$run"
fi
# CI always uploads one; by hand, only a build does.
if [ "$mode" = automatic ] || [ -f "$archive" ]; then
  artifact="kept: not installed; $aging"
else
  artifact="none: nothing was built for this run"
fi
# The release a switch is of: the commit's, unless it is kept under a short SHA.
release=$commit

# The summary, in the log and on the run's page; its status is the run's.
report() {
  local said status=0
  said=$(node "$job" summary "$commit" --trigger "$trigger" --releases "$RELEASES" --live "$LIVE" \
    --result "$RESULT" --backup "$BACKUP" --artifact "$artifact" --release "$release" "$@") || status=$?
  if [ -z "$said" ] || [ "$status" -gt 1 ]; then
    said="### Preview: the run's summary could not be made; see the log"
    status=1
  fi
  echo "$said"
  summarize "$said"
  return "$status"
}

stop() {
  report --stopped "$1" || true
  exit 1
}

refuse() {
  report --refused "$1" || true
  exit 1
}

# Deletes the artifact; a run is as green as its deploy whether or not it could.
forget() {
  if artifact=$(node "$job" forget "$name" --run "$run"); then
    echo "$artifact"
  else
    [ -n "$artifact" ] || artifact="kept: its deletion could not be asked; $aging"
    echo "::warning::the release's artifact was not deleted: $artifact"
  fi
}

# Unpacks the archive where a release is shipped and deploys it with this checkout's install.sh; the run's end.
deploy_shipped() {
  local status=0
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
  bash "$install" deploy "$shipped" </dev/null || status=$?
  rm -rf "$shipped"
  [ ! -d "$RELEASES/$commit" ] || forget
  report --deployed "$status"
}

# Makes `release`, kept on the machine, live with this checkout's install.sh
# switch, or checks it again when it is the live one already; the run's end.
switch_kept() {
  local status=0
  echo "== $release made live and checked"
  bash "$install" switch "$release" </dev/null || status=$?
  # A release this run did not use: built by hand after all, or CI's of the commit that is live.
  [ ! -f "$archive" ] || forget
  report --deployed "$status"
}

# Reads a line of preview-job.ts, `<action>[ <release>]: <why>`: sets
# `action`, `why` and, when the line names one, `release`.
decision() {
  local head=${1%%:*}
  why=${1#*: }
  action=${head%% *}
  [ "$head" = "$action" ] || release=${head#* }
}

# What a run by hand does with the commit: sets `action`, `why` and, to switch, `release`.
by_hand() {
  local decided
  [ "${GITHUB_REF:-}" = refs/heads/main ] ||
    refuse "Run workflow was run from ${GITHUB_REF:-no branch}: run it from main, whose scripts are the ones that deploy"
  echo "== what to do with $commit"
  decided=$(node "$job" manual "$commit" --releases "$RELEASES" --git "$checkout") ||
    stop "what to do with $commit could not be told; see the log"
  echo "$decided"
  decision "$decided"
  case $action in
  switch | build) ;;
  *) refuse "$why" ;;
  esac
}

case $mode in
look)
  [ -d "$RELEASES" ] || stop "there is no $RELEASES: deploy/polis.exe.xyz/runner-setup.sh makes it"
  by_hand
  [ "$action" = build ] && build=true || build=false
  [ -z "${GITHUB_OUTPUT:-}" ] || printf 'commit=%s\nbuild=%s\n' "$commit" "$build" >>"$GITHUB_OUTPUT"
  summarize "Looked on the machine: $why" ""
  exit 0
  ;;
esac

[ -d "$RELEASES" ] && [ -w "$RELEASES" ] ||
  stop "$(id -un) cannot write $RELEASES: deploy/polis.exe.xyz/runner-setup.sh gives it the releases"

echo "== the sudo rights for this install.sh"
bash "$install" allowed ||
  stop "the sudo rights of $(id -un) are out of date for this install.sh: deploy/polis.exe.xyz/runner-setup.sh sudoers makes them again; see the log"

if [ "$mode" = manual ]; then
  by_hand
  case $action in
  switch)
    switch_kept
    exit
    ;;
  build)
    [ -f "$archive" ] ||
      stop "the release of $commit is no longer kept on the machine, and this run built none: a deploy removed it after this run looked. Run the workflow again; it builds the release"
    deploy_shipped
    exit
    ;;
  esac
fi

echo "== whether $commit moves the preview forward"
decided=$(node "$job" forward "$commit" --releases "$RELEASES" --live "$LIVE" --result "$RESULT" --git "$checkout") ||
  stop "whether $commit moves the preview forward could not be told; see the log"
echo "$decided"
decision "$decided"
case $action in
skip)
  forget
  report --skipped "$why"
  exit
  ;;
check)
  switch_kept
  exit
  ;;
deploy) ;;
*) stop "$why" ;;
esac
deploy_shipped
