#!/usr/bin/env bash
# The half of the preview's deploy that runs on the machine (polis.exe.xyz).
# The other half, build.sh, makes a release from a commit; this one is given
# that release on the machine, installs its runtime dependencies, points the
# site at it and restarts the services. deploy.sh runs it over SSH; it needs
# nothing from the laptop.
#
#   install.sh install <shipped>    the release's runtime dependencies, from its
#                                   own lockfile; then it is a release
#   install.sh activate <release>   the site points at the release, nginx and
#                                   systemd have that release's own files, the
#                                   host and the relay are restarted
#   install.sh switch <release>     activate, then the check of what the site
#                                   answers; when that fails, activate the
#                                   release that was live before, checked the
#                                   same way
#   install.sh deploy <shipped>     install, then switch, then, only when the
#                                   release is live and passed, remove the
#                                   releases that are outdated
#   install.sh deploy <shipped> --no-rollback
#                                   the same, but a release that fails its
#                                   check stays live and the run fails: no
#                                   other release is made live. For reset.sh,
#                                   which has just set the city's data aside,
#                                   so the release live before has no data to
#                                   go back to
#   install.sh privileged           what is run through sudo, one command a line
#   install.sh allowed              whether sudo lets the account running this
#                                   run each of those lines; nothing is run
#
# On the machine:
#   /srv/pol-releases/<name>/            a release, installed completely. <name>
#                                        is its full commit SHA; the ones made
#                                        before 2026-11-25 carry a short one
#   /srv/pol-releases/.incoming/<SHA>/   a shipped release: build.sh's archive,
#                                        unpacked here by whoever ships it, not
#                                        installed yet. Never live; what a
#                                        stopped install left here goes at the
#                                        next install
#   /srv/pol-releases/.made-live.json    when each release was last made live
#   /srv/pol-releases/.removed/          an outdated release on its way out
#   /srv/pol-releases/.incoming/.removed/  a stopped install's leftovers on
#                                        their way out
#   /srv/pol                             a symlink to the live release
#   /srv/pol-previous                    a symlink to the release that was live
#                                        before the last switch
#
# A release is one only by being in /srv/pol-releases, where install puts it,
# with one rename, after its dependencies are in. <release> is a directory
# there, or its name; /srv/pol-previous names one too, which is how to go back.
# The script and the release are separate things: the script acts on the
# directory it is given, and may be run from another checkout.
#
# install, and so deploy, first asks whether the disk of /srv/pol-releases has
# room: 1 GiB free. With less, or when df's answer cannot be read, it stops,
# saying how much is free and how much is needed, with nothing installed and
# nothing switched. activate does not ask: going back installs nothing.
#
# Five releases are kept. deploy, once its release is live and passed its
# check, removes the others: the ones made live longest ago, never the live one
# or the one before it. A deploy that rolled back removes nothing, and neither
# does `activate` or `switch` by itself. The two decisions, and how releases
# are ordered, are scripts/preview-releases.ts.
#
# After a switch (scripts/preview-rollback.ts, which says each step): the host
# is waited for, the site's version document is read through the public URL and
# compared with the release's commit, and the release smoke client is run
# read-only with the cache headers. A release that fails, or whose activation
# stopped after the switch, is replaced by the release that was live before,
# and that one is checked the same way. When the release given is the live one
# already (the live commit deployed again), the release live before the run is
# that one: it stays live whatever the check says, and nothing is switched.
# `switch` and `deploy` exit 0 only when the release they were given is live
# and passed. The last line but one says
# which state the preview ended in, and the same is left in
#   /srv/pol-releases/.last-deploy.json   (Result in scripts/preview-rollback.ts)
#     state      live                   the release is live and passed
#                rolled-back            it failed; the one before is live again and passed
#                rolled-back-unhealthy  it failed; the one before is live again and failed too
#                no-way-back            it failed and is still live: nothing to go back to,
#                                       it was live already before the run, or
#                                       the run was told --no-rollback
#                unchanged              the activation stopped before the switch
#     deployed, replaced, live          {name, commit}: the release given, the one
#                                       live before, the one live now
#     check, rollback.check             {ok, failed, problem}
#     rolledBack, rollback.to, noRollback, at
# The file is removed when `switch` or `deploy` starts: when there is none
# after a run that exited, the run stopped before its switch and the preview
# is as it was. A run killed between its switch and the end of its check
# leaves none either, with its release live. So the file is the only record
# that the live release passed its check: the deploy job (job.sh) checks the
# live release again, rather than skip it, when the file does not say so.
# `activate` alone checks nothing and leaves no result: it is the one step both
# directions are made of.
#
# The check is run from the checkout this script is in, and needs nothing in
# it but the committed scripts/: no dependencies. So `switch` of a release kept
# on the machine may be run from any checkout of main, whatever the release
# itself carries (one made before 2026-11-25 has no install.sh).
#
# /srv/pol-data, the city's data, is not read or written by anything here.
#
# POL_MACHINE_ROOT stands for the machine's / where this is proved locally
# (scripts/preview-deploy.test.ts, scripts/preview-rollback.test.ts,
# scripts/rehearse-preview-deploy.sh). It is empty on the machine. Such a proof
# also names what stands for the preview's public URL and for its directory,
# POL_MACHINE_SITE and POL_MACHINE_DIRECTORY: it never asks the real ones.
set -euo pipefail

NODE_VERSION=v22.23.4
# The iroh relay: the version the device's iroh is built with, and the SHA-256
# of the release's archives on GitHub (n0-computer/iroh, v1.3.0), as
# deploy/zuchiangmai.com/deploy.sh pins them.
IROH_VERSION=1.3.0
IROH_SHA256_X86_64=677f4c62342a6ba8044459b5fd4302f2b1dcb8402542072e3a4ade5039bc0b9e
IROH_SHA256_AARCH64=dc4b9d620642026966d498763ec8ba3a6eefde8d39994b2d63e3d15d7af770f8

ROOT=${POL_MACHINE_ROOT:-}
RELEASES=$ROOT/srv/pol-releases
LIVE=$ROOT/srv/pol
PREVIOUS=$ROOT/srv/pol-previous
# What is downloaded for the machine (Node, the relay) waits here for sudo.
TOOLS=$RELEASES/.tools
# Where a release keeps this machine's files.
HERE=deploy/polis.exe.xyz
# The host, asked on the machine itself.
HOST_URL=http://127.0.0.1:4100
# The preview as it answers from outside, and the did:zu directory its city is
# in (deploy/devplc.zuzalu.ink): what the check after a switch asks.
SITE=${POL_MACHINE_SITE:-https://polis.exe.xyz}
DIRECTORY=${POL_MACHINE_DIRECTORY:-https://devplc.zuzalu.ink}
# What the last switch did (scripts/preview-rollback.ts).
RESULT=$RELEASES/.last-deploy.json
# The checkout this script is run from: typed modules under scripts/ are run from it.
checkout=$(cd "$(dirname "$0")/../.." && pwd -P)

die() {
  echo "install: $*" >&2
  exit 1
}

usage() {
  echo "usage: install.sh install <shipped> | activate <release> | switch <release> | deploy <shipped> [--no-rollback] | privileged | allowed" >&2
  exit 2
}

# The physical path of a directory; nothing when it is not one.
physical() { (cd "$1" 2>/dev/null && pwd -P) || true; }

# ---- what needs root --------------------------------------------------------
# Every command run through sudo is a line of this table, run as written: a
# name, then the command. No argument changes from one run to the next, so the
# account that runs install needs these command lines in sudoers and nothing
# else (`install.sh privileged` prints them). The first block is run at each
# activation; then the one line that removes what is on its way out (an
# outdated release, or what a stopped install of another account left), at
# each deploy; the last block only when the machine lacks the pinned Node,
# nginx or the pinned relay.
# The sudoers file that allows exactly these lines is made from them
# (scripts/preview-sudoers.ts, by deploy/polis.exe.xyz/runner-setup.sh): a new
# or changed line here is allowed on the machine only once that is run again.

# GNU mv renames over a symlink to a directory with -T; BSD mv (macOS, for the local proof) with -h.
if mv --version 2>/dev/null | grep -q GNU; then over="mv -Tf"; else over="mv -fh"; fi

root_commands() {
  cat <<EOF
live $over $RELEASES/.live.new $LIVE
previous $over $RELEASES/.previous.new $PREVIOUS
nginx-site cp $LIVE/$HERE/nginx.conf $ROOT/etc/nginx/sites-available/pol
nginx-enable ln -sfn $ROOT/etc/nginx/sites-available/pol $ROOT/etc/nginx/sites-enabled/pol
nginx-default rm -f $ROOT/etc/nginx/sites-enabled/default
nginx-test nginx -t
nginx-start systemctl enable --now nginx
nginx-reload systemctl reload nginx
unit-pol cp $LIVE/$HERE/pol.service $ROOT/etc/systemd/system/pol.service
unit-relay cp $LIVE/$HERE/pol-iroh-relay.service $ROOT/etc/systemd/system/pol-iroh-relay.service
units-reload systemctl daemon-reload
pol-enable systemctl enable pol
pol-restart systemctl restart pol
relay-enable systemctl enable --quiet pol-iroh-relay
relay-restart systemctl restart pol-iroh-relay
release-remove rm -rf $RELEASES/.removed $RELEASES/.incoming/.removed
node-clear rm -rf $ROOT/opt/node
node-dir mkdir -p $ROOT/opt/node
node-unpack tar -xJf $TOOLS/node.tar.xz -C $ROOT/opt/node --strip-components=1
node-link ln -sfn $ROOT/opt/node/bin/node $ROOT/usr/local/bin/node
npm-link ln -sfn $ROOT/opt/node/bin/npm $ROOT/usr/local/bin/npm
npx-link ln -sfn $ROOT/opt/node/bin/npx $ROOT/usr/local/bin/npx
apt-update apt-get update -qq
nginx-install env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx
relay-install install -m 755 $TOOLS/iroh-relay $ROOT/usr/local/bin/iroh-relay
EOF
}

# as_root <name>: runs that line of the table through sudo.
as_root() {
  local line
  line=$(root_commands | sed -n "s/^$1 //p")
  [ -n "$line" ] || die "no privileged command is named $1"
  # Split into the command and its arguments on purpose: no path here has a space (checked below).
  # shellcheck disable=SC2086
  sudo $line
}

# Where sudo looks for a command (Ubuntu's secure_path).
SECURE_PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# allowed: asks sudo (`sudo -n -l`, which runs nothing) whether the account
# running this may run each line of the table as written, without a password.
# A command the machine does not have yet (nginx before the first install) is
# said and not asked: sudo cannot find it to compare.
cmd_allowed() {
  local line refused=0
  while IFS= read -r line <&3; do
    if ! PATH=$SECURE_PATH command -v "${line%% *}" >/dev/null; then
      echo "not on this machine yet, not asked: $line"
      continue
    fi
    # shellcheck disable=SC2086
    sudo -n -l $line >/dev/null 2>&1 || {
      echo "install: not allowed: $line" >&2
      refused=1
    }
  done 3< <(root_commands | sed 's/^[^ ]* //')
  [ "$refused" = 0 ] ||
    die "$(id -un) may not run all that install runs through sudo; deploy/polis.exe.xyz/runner-setup.sh sudoers makes its sudoers file again"
  echo "allowed: $(id -un) may run all that install runs through sudo"
}

# ---- the machine ------------------------------------------------------------

relay_is() { [ -x "$1" ] && "$1" --version 2>/dev/null | grep -qF " $IROH_VERSION"; }

# The pinned Node, nginx and the pinned relay, each installed only when it is not there.
machine_ready() {
  local file target sum bin
  # Node from nodejs.org, checked against its published SHA-256, unless this version is already here.
  if [ "$(node -v 2>/dev/null || true)" != "$NODE_VERSION" ]; then
    file=node-$NODE_VERSION-linux-x64.tar.xz
    rm -rf "$TOOLS" && mkdir -p "$TOOLS"
    curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/$file" -o "$TOOLS/$file"
    curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" -o "$TOOLS/SHASUMS256.txt"
    (cd "$TOOLS" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
    mv "$TOOLS/$file" "$TOOLS/node.tar.xz"
    as_root node-clear
    as_root node-dir
    as_root node-unpack
    as_root node-link
    as_root npm-link
    as_root npx-link
    rm -rf "$TOOLS"
  fi
  if ! command -v nginx >/dev/null; then
    as_root apt-update
    as_root nginx-install
  fi
  # iroh-relay $IROH_VERSION at /usr/local/bin/iroh-relay, unless it is there:
  # the release from GitHub, checked against its pinned SHA-256.
  if ! relay_is "$ROOT/usr/local/bin/iroh-relay"; then
    case "$(uname -m)" in
    x86_64 | amd64) target=x86_64-unknown-linux-musl sum=$IROH_SHA256_X86_64 ;;
    aarch64 | arm64) target=aarch64-unknown-linux-musl sum=$IROH_SHA256_AARCH64 ;;
    *) die "no iroh-relay release for $(uname -m)" ;;
    esac
    file=iroh-relay-v$IROH_VERSION-$target.tar.gz
    rm -rf "$TOOLS" && mkdir -p "$TOOLS/unpacked"
    curl -fsSL "https://github.com/n0-computer/iroh/releases/download/v$IROH_VERSION/$file" -o "$TOOLS/$file"
    echo "$sum  $TOOLS/$file" | sha256sum -c --quiet - || {
      rm -rf "$TOOLS"
      die "$file does not match its pinned SHA-256; nothing installed"
    }
    tar -xzf "$TOOLS/$file" -C "$TOOLS/unpacked"
    bin=$(find "$TOOLS/unpacked" -type f -name iroh-relay | head -n 1)
    [ -n "$bin" ] || {
      rm -rf "$TOOLS"
      die "no iroh-relay in $file"
    }
    mv "$bin" "$TOOLS/iroh-relay"
    as_root relay-install
    rm -rf "$TOOLS"
    relay_is "$ROOT/usr/local/bin/iroh-relay" || die "$ROOT/usr/local/bin/iroh-relay is not $IROH_VERSION"
    echo "iroh-relay $IROH_VERSION installed at $ROOT/usr/local/bin/iroh-relay"
  fi
}

# ---- install ----------------------------------------------------------------

# discard <a directory in .incoming>: removed. One another account left there
# this one may not be able to remove, but it can rename it beside itself to
# the one name the privileged removal is for.
discard() {
  rm -rf -- "$1" 2>/dev/null && return
  as_root release-remove
  mv -- "$1" "$releases/.incoming/.removed"
  as_root release-remove
}

# install <shipped>: sets `release`, the directory the shipped release now is.
cmd_install() {
  local shipped commit other said asked
  shipped=$(physical "$1")
  commit=$(basename "$shipped")
  [ -n "$shipped" ] && [ "$(dirname "$shipped")" = "$releases/.incoming" ] && [[ "$commit" =~ ^[0-9a-f]{40}$ ]] ||
    die "$1 is not a shipped release: build.sh's archive is unpacked into $RELEASES/.incoming/<its full commit SHA>"
  [ -f "$shipped/package-lock.json" ] && [ -f "$shipped/site/index.html" ] ||
    die "$shipped is not whole: a release is the commit's tree and the built page (site/)"
  # What an install that stopped midway left behind.
  for other in "$releases"/.incoming/*; do
    [ "$other" = "$shipped" ] || [ ! -e "$other" ] || discard "$other"
  done
  machine_ready
  # Asked before anything is installed or switched. How much is needed is ROOM
  # in scripts/preview-releases.ts; what was shipped does not stay on a disk
  # that is short of it, or whose room cannot be told.
  said=$(node "$checkout/scripts/preview-releases.ts" room "$(df -Pk "$releases")") && asked=0 || asked=$?
  case $asked in
  0) ;;
  1)
    discard "$shipped"
    die "too little room on the disk of $RELEASES ($said); nothing installed, nothing switched"
    ;;
  *)
    discard "$shipped"
    die "how much room the disk of $RELEASES has could not be told; nothing installed, nothing switched"
    ;;
  esac
  echo "room: $said"
  release=$releases/$commit
  if [ -d "$release" ]; then
    discard "$shipped"
    echo "installed already, kept as it is: $release"
  else
    echo "== the runtime dependencies of $commit"
    (cd "$shipped" && npm ci --omit=dev --no-audit --no-fund)
    # One rename, in one directory tree: from here on it is a release.
    mv "$shipped" "$release"
    echo "installed: $release"
  fi
  # Run from inside the shipped directory (deploy.sh does), this script went where the directory went.
  [ "$checkout" != "$shipped" ] || checkout=$release
}

# ---- activate ---------------------------------------------------------------

# a_release <release>: sets `release`, the directory in /srv/pol-releases that
# is named, by its name or by a path to it (/srv/pol-previous is one).
a_release() {
  local given=$1
  case "$given" in
  */*) ;;
  *) given=$RELEASES/$given ;;
  esac
  release=$(physical "$given")
  [ -n "$release" ] && [ "$(dirname "$release")" = "$releases" ] || die "$1 is not a release in $RELEASES"
  case "$(basename "$release")" in
  .*) die "$1 is not a release in $RELEASES" ;;
  esac
}

# activate <release>: the one operation that makes a release the live one, for
# a new release and for going back alike. Run again on the live release it
# leaves the same release live and the same one before it, puts the same files
# in place and restarts the services once more.
cmd_activate() {
  local live file nobody
  a_release "$1"
  # Checked before the switch: after it, these are copied from the live release.
  for file in nginx.conf pol.service pol-iroh-relay.service; do
    [ -f "$release/$HERE/$file" ] || die "$release has no $HERE/$file"
  done
  machine_ready

  live=$(physical "$LIVE")
  if [ "$live" = "$release" ]; then
    echo "live already: $release"
  else
    # A page opened before the switch still asks for the scripts of its own
    # build. The live release's own files (its precache.json) are put next to
    # the ones of the release that replaces it, so that page can finish
    # starting; one release back, no further.
    if [ -f "$live/site/precache.json" ]; then
      node -e '
        const fs = require("fs"), path = require("path");
        const [from, to] = process.argv.slice(1);
        for (const file of JSON.parse(fs.readFileSync(path.join(from, "precache.json"), "utf8"))) {
          if (!file.startsWith("/assets/")) continue;
          const src = path.join(from, file), dst = path.join(to, file);
          if (!fs.existsSync(src) || fs.existsSync(dst)) continue;
          // Whole or not there: a copy that stopped midway must not pass for the file.
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(src, dst + ".part");
          fs.renameSync(dst + ".part", dst);
        }' "$live/site" "$release/site"
    fi
    # When a release was last made live is what orders the ones that are kept.
    # A switch does not wait on it: not written down, the release counts from
    # when it was installed, and stays anyway while it is live or the one before.
    node "$checkout/scripts/preview-releases.ts" live "$releases" "$(basename "$release")" ||
      echo "install: when $release is made live could not be written down" >&2
    # One symlink, made beside the releases and renamed over the live one.
    ln -sfn "$release" "$RELEASES/.live.new"
    as_root live
    # The release left behind is the one to go back to.
    if [ -n "$live" ]; then
      ln -sfn "$live" "$RELEASES/.previous.new"
      as_root previous
    fi
    echo "live: $release (was ${live:-nothing})"
  fi

  # nginx and systemd get the files of the release that is live now.
  as_root nginx-site
  as_root nginx-enable
  # The image's own welcome site also listens on 8000.
  as_root nginx-default
  as_root nginx-test
  as_root nginx-start
  as_root nginx-reload
  as_root unit-pol
  as_root unit-relay
  as_root units-reload
  as_root pol-enable
  as_root pol-restart
  # The relay reads its config from the live release when it starts.
  as_root relay-enable
  as_root relay-restart
  sleep 2
  systemctl --no-pager --lines=8 status pol
  systemctl --no-pager --lines=4 status pol-iroh-relay
  # The relay's pass says no to an endpoint nobody holds.
  for _ in $(seq 1 30); do
    curl -fsS -o /dev/null "$HOST_URL/.well-known/zu-svc" 2>/dev/null && break
    sleep 1
  done
  nobody=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  echo "relay pass for nobody: $(curl -fsS -X POST -H "X-Iroh-NodeId: $nobody" "$HOST_URL/.well-known/pol-near/_access")"
}

# ---- switch -----------------------------------------------------------------

# switch <release> [--no-rollback]: activate, the check of what the site
# answers, and back to the release that was live when that fails. Which release
# to go back to, what is checked and which state it ends in are decided in
# scripts/preview-rollback.ts, which runs this script's activate for each
# switch and leaves $RESULT. With --no-rollback nothing is gone back to.
# Unless the release is live and passed, the script exits here with its status.
cmd_switch() {
  a_release "$1"
  [ -z "$ROOT" ] || [ -n "${POL_MACHINE_SITE:-}" ] ||
    die "POL_MACHINE_ROOT stands for the machine, and nothing stands for its site: set POL_MACHINE_SITE and POL_MACHINE_DIRECTORY"
  machine_ready
  node "$checkout/scripts/preview-rollback.ts" switch "$(basename "$release")" \
    --releases "$releases" --live "$LIVE" --install "$checkout/$HERE/install.sh" \
    --site "$SITE" --directory "$DIRECTORY" --result "$RESULT" ${2:+"$2"} || exit
}

# ---- the releases that are kept -----------------------------------------------

# Removes the releases scripts/preview-releases.ts says are outdated: all but
# five, counted from the one made live most recently, and never the live one or
# the one before it. A release may have been installed by another account than
# the one running this, which cannot remove it but can rename it, having the
# right to write the directory they are all in. So each is renamed to the one
# name the privileged removal is for; from the rename on it is no release.
# Failing here leaves the new release live, and says so.
remove_outdated() {
  local live names name failed
  live=$(physical "$LIVE")
  failed="$live is live, but the old releases could not be removed"
  names=$(node "$checkout/scripts/preview-releases.ts" outdated "$releases" "$live" "$(physical "$PREVIOUS")") || die "$failed"
  # What a removal that stopped midway left.
  as_root release-remove || die "$failed"
  while IFS= read -r name <&3; do
    [ -n "$name" ] || continue
    mv -- "$releases/$name" "$RELEASES/.removed" || die "$failed"
    as_root release-remove || die "$failed"
    echo "removed: $releases/$name"
  done 3<<<"$names"
}

# ---- the command line -------------------------------------------------------

case "$ROOT" in
*[[:space:]]*) die "POL_MACHINE_ROOT has a space in it" ;;
esac

on_machine() {
  releases=$(physical "$RELEASES")
  [ -n "$releases" ] || die "no $RELEASES here; this runs on the preview machine"
}

case "${1:-}" in
install)
  [ $# -eq 2 ] || usage
  on_machine
  cmd_install "$2"
  ;;
activate)
  [ $# -eq 2 ] || usage
  on_machine
  cmd_activate "$2"
  ;;
switch)
  [ $# -eq 2 ] || usage
  on_machine
  rm -f "$RESULT"
  cmd_switch "$2"
  ;;
deploy)
  [ $# -eq 2 ] || { [ $# -eq 3 ] && [ "$3" = --no-rollback ]; } || usage
  on_machine
  rm -f "$RESULT"
  cmd_install "$2"
  # Exits here unless the release is live and passed (cmd_switch): a deploy
  # that rolled back, or could not, removes nothing.
  cmd_switch "$release" "${3:-}"
  remove_outdated
  ;;
privileged)
  [ $# -eq 1 ] || usage
  root_commands | sed 's/^[^ ]* //'
  ;;
allowed)
  [ $# -eq 1 ] || usage
  cmd_allowed
  ;;
*) usage ;;
esac
