#!/usr/bin/env bash
# Puts the committed HEAD of pol on https://zuchiangmai.com. Run by the
# operator, from their own machine, with SSH access to the production machine
# (README.md and .agents/skills/pol-release/SKILL.md describe flags and procedures).
#
#   deploy.sh [--dry-run] [--first] [--create-city] [--commit <40-hex>] [--skip-verify] [--auto-rollback] [--site-dir <dir>]
#   deploy.sh [--dry-run] --fresh --create-city
#   deploy.sh [--dry-run] --layer-only
#   deploy.sh [--dry-run] --import-dry-run
#
#   --dry-run      every step on the machine (and every upload) is printed
#                  instead of run; the local gates and the build still run
#   --commit <sha> deploy this exact 40-char commit SHA reachable from
#                  origin/main (for CI promotion of a preview-verified commit)
#   --skip-verify  skip local `npm run verify` when CI has already verified the
#                  commit (intended for GitHub Actions after scripts/prod-gate.ts)
#   --auto-rollback when a post-switch live or public check fails (non-first),
#                  run rollback.sh automatically and still exit non-zero
#   --site-dir <dir> promote a prebuilt environment-agnostic site/ directory
#                  (validated against HEAD's commit SHA) instead of rebuilding locally
#   --first        the release that replaces V0.2: before the switch V0.2's
#                  services are stopped and disabled and its data directory is
#                  backed up (backup.sh); V0.2's data is only read
#   --fresh        the first release on a machine where V0.2 never ran (a
#                  stand-in, such as a rehearsal):
#                  as --first, with no V0.2 to stop or back up; refused when
#                  V0.2's site.service or iroh-relay.service runs there
#   --create-city  the city's keys are made (once, on the first release):
#                  refused when /srv/pol-data/city.json exists already
#   --layer-only   no new release: the live release's layer is rendered again
#                  from the values file (say, the first coordinator's DID once
#                  they have one), the host restarted and checked. HEAD must be
#                  the live release; the layer it replaces is kept beside it
#   --import-dry-run the import of V0.2's data (the `upgrade` row, its values
#                  V02_IMPORT_KEEP, V02_CITY, V02_ROSTER filled) is run once on
#                  a COPY of /srv/pol-data, by the live release on the side
#                  port; its report is printed and saved beside the values
#                  file as upgrade-report.<time>.json for a person to read
#                  (not in the checkout: an untracked file there stops the
#                  next deploy.sh at its first gate)
#                  (see packages/upgrade and README.md). The live data is not touched
#
# The operator's values come from a file outside the repository,
# $POL_VALUES (default ~/.config/pol/zuchiangmai.com.env); README.md lists
# them. Nothing secret is in it: the city's keys are made on the machine.
#
# In order, and it stops at the first thing that fails:
#   1. gates: the tree is clean (untracked files too), on main and pushed
#      (HEAD is origin/main), or at the exact --commit reachable from origin/main
#   2. the layers (production, side port, city creation) and the units (pol,
#      pol-iroh-relay) are rendered; a placeholder left anywhere stops it
#   3. the full verification (npm run verify) passes for this commit (unless
#      --skip-verify); then it is built once, here: the workshop's apps and page
#   4. uploaded to a new release directory, /srv/pol-releases/<commit>
#   5. on the machine: Node, nginx, iroh-relay and the shot row's browser
#      (with what it needs) when missing, the browser started once, the
#      release's runtime dependencies, the previous release's files kept
#      next to the new ones
#   6. (--create-city) the city is made
#   7. the smoke check against the new release on a side port (nginx on
#      127.0.0.1:8090, the host on 4190, on a copy of the data: databases
#      through SQLite's backup, blobs linked, scripts/data-backup.ts copy),
#      BEFORE the switch;
#      the page's title is the city's name and its head the city's card, filled
#      by the host (--head, zumind 0173); with V02_IMPORT_KEEP filled, the
#      import's report must answer too
#   8. (--first) V0.2 stopped, its data backed up and checked
#   9. the switch: /srv/pol points to the new release (one symlink, renamed
#      into place); /srv/pol-previous keeps the one before, for rollback.sh;
#      pol and the iroh relay (pol-iroh-relay) restarted, the relay after
#      V0.2's (--first), which listened on the same port, was stopped; the
#      daily snapshot of the data (pol-backup.timer) put in place
#  10. the smoke check on the live port, the relay running and its pass
#      refusing an endpoint nobody holds, then the public address (with
#      --auto-rollback, switches back to /srv/pol-previous if live checks fail)
set -euo pipefail

dry=0 first=0 fresh=0 create=0 layer_only=0 import_dry=0 skip_verify=0 auto_rollback=0 target_commit='' site_dir=''
while [ "$#" -gt 0 ]; do
  case "$1" in
  --dry-run) dry=1 ;;
  --first) first=1 ;;
  --fresh) fresh=1 ;;
  --create-city) create=1 ;;
  --layer-only) layer_only=1 ;;
  --import-dry-run) import_dry=1 ;;
  --skip-verify) skip_verify=1 ;;
  --auto-rollback) auto_rollback=1 ;;
  --commit)
    [ "$#" -ge 2 ] || { echo "deploy: --commit needs a 40-char commit SHA" >&2; exit 2; }
    target_commit=$2
    shift
    ;;
  --site-dir)
    [ "$#" -ge 2 ] && [ -n "$2" ] || { echo "deploy: --site-dir needs a directory path" >&2; exit 2; }
    site_dir=$2
    shift
    ;;
  *)
    echo "usage: deploy.sh [--dry-run] [--first] [--create-city] [--commit <40-hex>] [--skip-verify] [--auto-rollback] [--site-dir <dir>] | [--dry-run] --fresh --create-city | [--dry-run] --layer-only | [--dry-run] --import-dry-run" >&2
    exit 2
    ;;
  esac
  shift
done

if [ -n "$target_commit" ] && ! [[ "$target_commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "deploy: --commit must be a 40-char lowercase hex commit SHA" >&2
  exit 2
fi
if [ -n "$site_dir" ] && [ "$layer_only$import_dry" != 00 ]; then
  echo "deploy: --site-dir cannot be used with --layer-only or --import-dry-run" >&2
  exit 2
fi
if [ "$first$fresh" = 11 ]; then
  echo "deploy: --first replaces V0.2, --fresh is a machine without it; not both" >&2
  exit 2
fi
if [ "$import_dry" = 1 ] && [ "$first$fresh$create$layer_only" != 0000 ]; then
  echo "deploy: --import-dry-run goes with no other flag but --dry-run" >&2
  exit 2
fi
if [ "$layer_only" = 1 ] && [ "$first$fresh$create" != 000 ]; then
  echo "deploy: --layer-only changes the live release's layer only; it goes with no other flag but --dry-run" >&2
  exit 2
fi

# The Node of the preview (deploy/polis.exe.xyz/deploy.sh), from nodejs.org, checked against its SHA-256 list.
NODE_VERSION=v24.23.0
# The iroh relay of same-network transfer: the version the device's iroh is
# built with, as V0.2's scripts/node/install.sh pins it. The SHA-256 of the
# release's archives on GitHub (n0-computer/iroh, v1.3.0), per machine type;
# nothing else is downloaded.
IROH_VERSION=1.3.0
IROH_SHA256_X86_64=677f4c62342a6ba8044459b5fd4302f2b1dcb8402542072e3a4ade5039bc0b9e
IROH_SHA256_AARCH64=dc4b9d620642026966d498763ec8ba3a6eefde8d39994b2d63e3d15d7af770f8
# The browser of the shot row (packages/svc-shot), as the preview's install.sh
# pins it: chrome-headless-shell from Chrome for Testing, linux64 only, the
# Stable version with the SHA-256 of its zip; layer.json names the binary. The
# packages are what it needs from Ubuntu 24.04 (on an older Ubuntu each *t64
# name falls back to the name without it) and fonts for the pages' letters.
SHELL_VERSION=158.0.8127.88
SHELL_SHA256=63401333cc587645bfaeea7f0c90958b327d249251e23954a47f30112ca23d5b
SHELL_PACKAGES="libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libcups2t64 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2t64 libdbus-1-3 libexpat1 libx11-6 libxcb1 libxext6 libglib2.0-0t64 libudev1 fonts-liberation fonts-noto-cjk fonts-noto-color-emoji"

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
here="$root/deploy/zuchiangmai.com"
values=${POL_VALUES:-$HOME/.config/pol/zuchiangmai.com.env}

die() {
  echo "deploy: $*" >&2
  exit 1
}

validate_site_dir() {
  local dir=$1 expected_commit=$2
  [ -d "$dir" ] || die "--site-dir $dir does not exist or is not a directory"
  [ -f "$dir/index.html" ] || die "--site-dir $dir is missing index.html"
  [ -f "$dir/sw.js" ] || die "--site-dir $dir is missing sw.js"
  [ -f "$dir/precache.json" ] || die "--site-dir $dir is missing precache.json"
  [ -f "$dir/version.json" ] || die "--site-dir $dir is missing version.json"
  node -e '
    const fs = require("fs");
    const path = require("path");
    const [dir, expected] = process.argv.slice(1);
    let version;
    try { version = JSON.parse(fs.readFileSync(path.join(dir, "version.json"), "utf8")); }
    catch { console.error("deploy: --site-dir " + dir + "/version.json is not valid JSON"); process.exit(1); }
    if (!version || typeof version !== "object" || version.commit !== expected) {
      console.error("deploy: --site-dir " + dir + "/version.json commit (" + (version?.commit ?? "missing") + ") does not match " + expected);
      process.exit(1);
    }
    if (version.dirty === true) {
      console.error("deploy: --site-dir " + dir + "/version.json is marked dirty");
      process.exit(1);
    }
    let precache;
    try { precache = JSON.parse(fs.readFileSync(path.join(dir, "precache.json"), "utf8")); }
    catch { console.error("deploy: --site-dir " + dir + "/precache.json is not valid JSON"); process.exit(1); }
    if (!Array.isArray(precache) || precache.length === 0) {
      console.error("deploy: --site-dir " + dir + "/precache.json is empty");
      process.exit(1);
    }
  ' "$dir" "$expected_commit" || exit 1
}

# Only one deploy.sh runs on this machine at once: two runs together fight over
# local CPU and reset each other's SSH sessions through the tunnel.
lockdir=${POL_DEPLOY_LOCK:-/tmp/pol-deploy-zuchiangmai.lock}
if ! mkdir "$lockdir" 2>/dev/null; then
  holder=$(cat "$lockdir/pid" 2>/dev/null || true)
  if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then
    die "another deploy.sh (pid $holder) is already running; wait for it to finish"
  fi
  rm -rf "$lockdir"
  mkdir "$lockdir" || die "could not acquire deploy lock at $lockdir"
fi
printf '%s\n' "$$" >"$lockdir/pid"
stage=
remote_lock_owned=0
remote_stage_created=0
remote_lock_dir=${POL_REMOTE_LOCK_DIR:-/srv/pol-releases/.deploy.lock}
remote_lock_ttl=${POL_REMOTE_LOCK_TTL:-1800}
[[ "$remote_lock_ttl" =~ ^[1-9][0-9]*$ ]] || die "POL_REMOTE_LOCK_TTL must be a positive integer"
host_tag=$(hostname -s 2>/dev/null || echo local)
host_tag=${host_tag//[^A-Za-z0-9._-]/_}
user_tag=${GITHUB_ACTOR:-${USER:-operator}}
user_tag=${user_tag//[^A-Za-z0-9._-]/_}
if [ -n "${GITHUB_RUN_ID:-}" ]; then
  remote_lock_actor="gha:${user_tag}:run-${GITHUB_RUN_ID}"
else
  remote_lock_actor="${user_tag}@${host_tag}:pid-$$"
fi
remote_lock_token="${host_tag}-$$-$(date -u +%s)-${RANDOM}${RANDOM}"
staging=

cleanup_local() {
  if [ "$dry" = 0 ] && [ "$remote_lock_owned" = 1 ]; then
    release_remote_lock || true
  fi
  [ -z "$stage" ] || rm -rf "$stage"
  if [ "$(cat "$lockdir/pid" 2>/dev/null || true)" = "$$" ]; then
    rm -rf "$lockdir"
  fi
}
trap 'exit 130' INT
trap 'exit 143' TERM
trap cleanup_local EXIT

# ---- the operator's values -------------------------------------------------

[ -f "$values" ] || die "no values file at $values (README.md: \"Operator Values\")"
# Read as NAME=value lines, never sourced: the file is data.
value() {
  local line
  line=$(grep -E "^$1=" "$values" | tail -n 1 || true)
  line=${line#*=}
  line=${line%\"}
  echo "${line#\"}"
}
HOST=$(value PROD_SSH_HOST)
SERVICE_USER=$(value SERVICE_USER)
DID_DIRECTORY=$(value DID_DIRECTORY)
CITY_DID=$(value CITY_DID)
V02_DATA_DIR=$(value V02_DATA_DIR)
V02_UNITS=$(value V02_UNITS)
# V0.2's own iroh-relay on the machine (/home/<SERVICE_USER>/bin/iroh-relay):
# copied to /usr/local/bin when it is IROH_VERSION, so that nothing is
# downloaded. Empty, or another version: the release from GitHub.
IROH_RELAY_BIN=$(value IROH_RELAY_BIN)
# The site's origin. Production leaves SITE out; a stand-in (a rehearsal)
# sets its own: the layer's
# origins, login page and the city's address are it, and it is the public
# address checked after the switch, so that the real one is never asked.
SITE=$(value SITE)
SITE=${SITE:-https://zuchiangmai.com}
[[ "$SITE" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "SITE must be an origin (scheme, host, port)"
# Where the daily snapshots are mirrored, an rsync destination [user@]host:path reached over SSH as SERVICE_USER;
# empty: they stay on this machine only (README.md "Backups"). The owner's choice.
BACKUP_OFFSITE=$(value BACKUP_OFFSITE)
[ -z "$BACKUP_OFFSITE" ] || [[ "$BACKUP_OFFSITE" =~ ^([A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+:[A-Za-z0-9._/~+-]*$ ]] ||
  die "BACKUP_OFFSITE must be an rsync destination [user@]host:path, or empty"
# Each name also a handle, <name>.<the site's host> (README.md "Handles"): "on", or empty / "off" for names only.
HANDLES=$(value HANDLES)
[ -z "$HANDLES" ] || [ "$HANDLES" = on ] || [ "$HANDLES" = off ] || die "HANDLES is on, off or empty"
HANDLE_DOMAIN=
if [ "$HANDLES" = on ]; then
  HANDLE_DOMAIN=${SITE#*://}
  HANDLE_DOMAIN=${HANDLE_DOMAIN%%:*}
fi
[[ "$HOST" =~ ^[A-Za-z0-9@._-]+$ ]] || die "PROD_SSH_HOST is missing or not a plain SSH destination"
[[ "$SERVICE_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "SERVICE_USER is missing or not a user name"
[[ "$DID_DIRECTORY" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "DID_DIRECTORY must be the directory's https origin"
[ -z "$CITY_DID" ] || [[ "$CITY_DID" =~ ^did:zu:[a-z2-7]{24}$ ]] || die "CITY_DID must be a did:zu DID (did:zu:<24 base32 chars>), or empty"
[ -z "$IROH_RELAY_BIN" ] || [[ "$IROH_RELAY_BIN" =~ ^/[A-Za-z0-9/._-]+$ ]] || die "IROH_RELAY_BIN must be an absolute path, or empty"
if [ "$first" = 1 ]; then
  [[ "$V02_DATA_DIR" =~ ^/[A-Za-z0-9/._-]+$ ]] || die "--first needs V02_DATA_DIR, an absolute path"
  [[ "$V02_UNITS" =~ ^[A-Za-z0-9@._-]+(\ [A-Za-z0-9@._-]+)*$ ]] || die "--first needs V02_UNITS, systemd unit names separated by spaces"
fi

# ---- 1. gates ---------------------------------------------------------------

cd "$root"
[ -z "$(git status --porcelain)" ] || die "the tree is not clean (uncommitted or untracked files); only a pushed commit is released"
git fetch --quiet origin main
if [ -n "$target_commit" ]; then
  [ "$(git rev-parse HEAD)" = "$target_commit" ] || die "HEAD ($(git rev-parse HEAD)) does not match --commit $target_commit"
  git merge-base --is-ancestor "$target_commit" origin/main || die "$target_commit is not reachable from origin/main"
else
  [ "$(git rev-parse --abbrev-ref HEAD)" = main ] || die "not on main"
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "HEAD is not origin/main: push it, or pull, first"
fi
full_sha=$(git rev-parse HEAD)
sha=$(git rev-parse --short=12 HEAD)
if [ -n "$site_dir" ]; then
  validate_site_dir "$site_dir" "$full_sha"
fi
release=/srv/pol-releases/$sha
staging=/srv/pol-releases/.incoming/$sha.$$
remote_lock_action="deploy:$sha"
[ "$layer_only" = 1 ] && remote_lock_action="layer-only:$sha"
[ "$import_dry" = 1 ] && remote_lock_action="import-dry-run:$sha"
echo "== release $sha ($(git log -1 --format=%s))"

# ---- 2. rendered layers and unit (first: a wrong value stops it before the long steps) ----

# Only this run's staging directory (removed by cleanup_local on EXIT): the built page and the rendered files.
stage=$(mktemp -d "${TMPDIR:-/tmp}/pol-deploy.XXXXXX")
render() { node scripts/render-layer.ts "$here/layer.json" "$values" --site "$SITE" "$@"; }
render >"$stage/layer.rendered.json"
render --port 4190 --data /srv/pol-smoke --origin http://127.0.0.1:8090 >"$stage/layer.smoke.json"
render --create-city --port 4190 >"$stage/layer.create.json"
for unit in pol.service pol-iroh-relay.service pol-backup.service pol-backup.timer; do
  # BACKUP_OFFSITE holds no "|", "&" or backslash (checked above), so sed takes it as it is.
  sed -e "s/<SERVICE_USER>/$SERVICE_USER/g" -e "s|<BACKUP_OFFSITE>|$BACKUP_OFFSITE|g" "$here/$unit" >"$stage/$unit"
  if grep -q '<[A-Z_]*>' "$stage/$unit"; then die "a placeholder is left in $unit"; fi
done

# ---- how steps run on the machine ------------------------------------------------

# The values a step on the machine reads, quoted for the remote shell.
remote_env=(
  "SHA=$(printf %q "$sha")"
  "RELEASE=$(printf %q "$release")"
  "STAGE_RELEASE=$(printf %q "$staging")"
  "FULL_SHA=$(printf %q "$full_sha")"
  "HANDLE_DOMAIN=$(printf %q "$HANDLE_DOMAIN")"
  "SERVICE_USER=$(printf %q "$SERVICE_USER")"
  "DID_DIRECTORY=$(printf %q "$DID_DIRECTORY")"
  "NODE_VERSION=$(printf %q "$NODE_VERSION")"
  "IROH_VERSION=$(printf %q "$IROH_VERSION")"
  "IROH_SHA256_X86_64=$(printf %q "$IROH_SHA256_X86_64")"
  "IROH_SHA256_AARCH64=$(printf %q "$IROH_SHA256_AARCH64")"
  "IROH_RELAY_BIN=$(printf %q "$IROH_RELAY_BIN")"
  "SHELL_VERSION=$(printf %q "$SHELL_VERSION")"
  "SHELL_SHA256=$(printf %q "$SHELL_SHA256")"
  "SHELL_PACKAGES=$(printf %q "$SHELL_PACKAGES")"
  "V02_DATA_DIR=$(printf %q "$V02_DATA_DIR")"
  "V02_UNITS=$(printf %q "$V02_UNITS")"
  "LOCK_DIR=$(printf %q "$remote_lock_dir")"
  "LOCK_TOKEN=$(printf %q "$remote_lock_token")"
  "LOCK_ACTION=$(printf %q "$remote_lock_action")"
  "LOCK_ACTOR=$(printf %q "$remote_lock_actor")"
  "LOCK_TTL=$(printf %q "$remote_lock_ttl")"
  "LOCK_INHERITED=0"
  "FIRST=$first"
  "FRESH=$fresh"
  "CREATE=$create"
  # With the import's values filled, every smoke check also asks for its report:
  # a host whose upgrade row failed to start still answers everything else.
  "UPGRADE=$([ -n "$(value V02_IMPORT_KEEP)" ] && echo 1 || true)"
)

# Remote deploy lock shared with rollback.sh at /srv/pol-releases/.deploy.lock.
# Uses atomic mkdir with metadata + heartbeat TTL and a short critical section
# (flock on Linux, ctl dir fallback elsewhere) for safe stale-lock recovery.
# shellcheck disable=SC2016 # expanded on the machine
remote_lock_lib='_lock_field() {
  local file=$1 key=$2 line
  line=$(grep -E "^${key}=" "$file" 2>/dev/null | tail -n 1 || true)
  printf "%s" "${line#*=}"
}
_lock_mtime() {
  stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || echo 0
}
_lock_write_meta() {
  local dir=$1 token=$2 action=$3 actor=$4 acq_at=$5 acq_iso=$6 hb_at=$7 ttl=$8 tmp
  tmp="$dir/meta.tmp.$$"
  printf "token=%s\naction=%s\nactor=%s\nacquired_at=%s\nacquired_iso=%s\nheartbeat_at=%s\nttl=%s\n" \
    "$token" "$action" "$actor" "$acq_at" "$acq_iso" "$hb_at" "$ttl" >"$tmp"
  mv -f "$tmp" "$dir/meta"
}
_lock_with_ctl() {
  local fn=$1
  (
    set -euo pipefail
    local ctl_dir="${LOCK_DIR}.ctl" i=0
    if command -v flock >/dev/null 2>&1; then
      exec 9>>"${LOCK_DIR}.flock"
      flock -w 10 9 || { echo "timed out waiting for remote lock mutex ${LOCK_DIR}.flock" >&2; exit 1; }
    else
      while ! mkdir "$ctl_dir" 2>/dev/null; do
        i=$((i + 1))
        if [ "$i" -ge 100 ]; then
          echo "timed out waiting for remote lock mutex $ctl_dir" >&2
          exit 1
        fi
        sleep 0.1
      done
      trap "rmdir \"$ctl_dir\" 2>/dev/null || true" EXIT
    fi
    "$fn"
  )
}
_lock_acquire_inner() {
  local now now_iso cur_token cur_action cur_actor cur_acq_at cur_acq_iso cur_hb_at cur_ttl eff_ttl eff_hb age stale_dir
  now=$(date -u +%s)
  now_iso=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  if [ "${LOCK_INHERITED:-0}" = 1 ]; then
    [ -f "$LOCK_DIR/meta" ] || { echo "inherited remote deploy lock missing at $LOCK_DIR" >&2; exit 1; }
    cur_token=$(_lock_field "$LOCK_DIR/meta" token)
    [ "$cur_token" = "$LOCK_TOKEN" ] || { echo "inherited remote deploy lock token mismatch at $LOCK_DIR" >&2; exit 1; }
    cur_action=$(_lock_field "$LOCK_DIR/meta" action)
    cur_actor=$(_lock_field "$LOCK_DIR/meta" actor)
    cur_acq_at=$(_lock_field "$LOCK_DIR/meta" acquired_at)
    cur_acq_iso=$(_lock_field "$LOCK_DIR/meta" acquired_iso)
    cur_ttl=$(_lock_field "$LOCK_DIR/meta" ttl)
    _lock_write_meta "$LOCK_DIR" "$cur_token" "${cur_action:-$LOCK_ACTION}" "${cur_actor:-$LOCK_ACTOR}" "${cur_acq_at:-$now}" "${cur_acq_iso:-$now_iso}" "$now" "${cur_ttl:-$LOCK_TTL}"
    echo "using inherited remote deploy lock ($LOCK_DIR, actor ${cur_actor:-unknown})"
    return 0
  fi
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    _lock_write_meta "$LOCK_DIR" "$LOCK_TOKEN" "$LOCK_ACTION" "$LOCK_ACTOR" "$now" "$now_iso" "$now" "$LOCK_TTL"
    echo "acquired remote deploy lock ($LOCK_DIR, actor $LOCK_ACTOR, action $LOCK_ACTION)"
    return 0
  fi
  if [ -f "$LOCK_DIR/meta" ]; then
    cur_token=$(_lock_field "$LOCK_DIR/meta" token)
    cur_action=$(_lock_field "$LOCK_DIR/meta" action)
    cur_actor=$(_lock_field "$LOCK_DIR/meta" actor)
    cur_acq_at=$(_lock_field "$LOCK_DIR/meta" acquired_at)
    cur_acq_iso=$(_lock_field "$LOCK_DIR/meta" acquired_iso)
    cur_hb_at=$(_lock_field "$LOCK_DIR/meta" heartbeat_at)
    cur_ttl=$(_lock_field "$LOCK_DIR/meta" ttl)
    eff_ttl=$LOCK_TTL
    [[ "$cur_ttl" =~ ^[1-9][0-9]*$ ]] && eff_ttl=$cur_ttl
    eff_hb=0
    if [[ "$cur_hb_at" =~ ^[0-9]+$ ]]; then
      eff_hb=$cur_hb_at
    elif [[ "$cur_acq_at" =~ ^[0-9]+$ ]]; then
      eff_hb=$cur_acq_at
    fi
    age=$((now - eff_hb))
    [ "$age" -lt 0 ] && age=0
    if [ "$age" -lt "$eff_ttl" ]; then
      echo "remote deploy lock at $LOCK_DIR is held by ${cur_actor:-unknown} (${cur_action:-unknown}, acquired ${cur_acq_iso:-unknown}, last heartbeat ${age}s ago, ttl ${eff_ttl}s); wait for it to finish" >&2
      exit 1
    fi
    stale_dir="${LOCK_DIR}.stale.$$.${RANDOM}"
    mv "$LOCK_DIR" "$stale_dir"
    rm -rf -- "$stale_dir"
    mkdir "$LOCK_DIR"
    _lock_write_meta "$LOCK_DIR" "$LOCK_TOKEN" "$LOCK_ACTION" "$LOCK_ACTOR" "$now" "$now_iso" "$now" "$LOCK_TTL"
    echo "reclaimed stale remote deploy lock at $LOCK_DIR (previous holder: ${cur_actor:-unknown}, ${cur_action:-unknown}, last heartbeat ${age}s ago, ttl ${eff_ttl}s)"
    return 0
  fi
  age=$((now - $(_lock_mtime "$LOCK_DIR")))
  [ "$age" -lt 0 ] && age=0
  if [ "$age" -lt 15 ]; then
    echo "remote deploy lock at $LOCK_DIR is being initialized (${age}s old); wait and retry" >&2
    exit 1
  fi
  stale_dir="${LOCK_DIR}.stale.$$.${RANDOM}"
  mv "$LOCK_DIR" "$stale_dir"
  rm -rf -- "$stale_dir"
  mkdir "$LOCK_DIR"
  _lock_write_meta "$LOCK_DIR" "$LOCK_TOKEN" "$LOCK_ACTION" "$LOCK_ACTOR" "$now" "$now_iso" "$now" "$LOCK_TTL"
  echo "reclaimed incomplete remote deploy lock at $LOCK_DIR (${age}s old)"
}
_lock_heartbeat_inner() {
  local now cur_token cur_action cur_actor cur_acq_at cur_acq_iso cur_ttl
  [ -f "$LOCK_DIR/meta" ] || { echo "remote deploy lock at $LOCK_DIR disappeared unexpectedly" >&2; exit 1; }
  cur_token=$(_lock_field "$LOCK_DIR/meta" token)
  [ "$cur_token" = "$LOCK_TOKEN" ] || { echo "remote deploy lock at $LOCK_DIR was lost to another actor" >&2; exit 1; }
  now=$(date -u +%s)
  cur_action=$(_lock_field "$LOCK_DIR/meta" action)
  cur_actor=$(_lock_field "$LOCK_DIR/meta" actor)
  cur_acq_at=$(_lock_field "$LOCK_DIR/meta" acquired_at)
  cur_acq_iso=$(_lock_field "$LOCK_DIR/meta" acquired_iso)
  cur_ttl=$(_lock_field "$LOCK_DIR/meta" ttl)
  _lock_write_meta "$LOCK_DIR" "$cur_token" "${cur_action:-$LOCK_ACTION}" "${cur_actor:-$LOCK_ACTOR}" "${cur_acq_at:-$now}" "${cur_acq_iso:-unknown}" "$now" "${cur_ttl:-$LOCK_TTL}"
}
_lock_release_inner() {
  if [ -f "$LOCK_DIR/meta" ] && [ "$(_lock_field "$LOCK_DIR/meta" token)" = "$LOCK_TOKEN" ]; then
    rm -rf -- "$LOCK_DIR"
  fi
}
remote_lock_acquire() { _lock_with_ctl _lock_acquire_inner; }
remote_lock_heartbeat() { _lock_with_ctl _lock_heartbeat_inner; }
remote_lock_release() { _lock_with_ctl _lock_release_inner; }'

# What every step on the machine starts with: wait_host <port> <unit> <seconds> polls /.well-known/pol-ready first
# (200 = ready, 503 = still starting, 404 = older release fallback to /.well-known/zu-svc), saying every 15 seconds
# that it still waits and what the host last logged (packages/host/src/storage.ts), and stops at once when the unit
# is not running.
# shellcheck disable=SC2016 # expanded on the machine
prelude="$remote_lock_lib"'
wait_host() {
  local port=$1 unit=$2 most=$3 ticks=0 max_ticks=$(( $3 * 4 )) code
  while :; do
    code=$(curl -sS -o /dev/null -w "%{http_code}" --max-time 2 "http://127.0.0.1:$port/.well-known/pol-ready" 2>/dev/null) || code=000
    if [ "$code" = 200 ]; then
      printf "%s ready on %s after %d.%02d s (pol-ready)\n" "$unit" "$port" "$((ticks / 4))" "$(((ticks % 4) * 25))"
      return 0
    fi
    if [ "$code" = 404 ]; then
      if curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$port/.well-known/zu-svc" 2>/dev/null; then
        printf "%s answers on %s after %d.%02d s (zu-svc fallback)\n" "$unit" "$port" "$((ticks / 4))" "$(((ticks % 4) * 25))"
        return 0
      fi
    fi
    if ! systemctl is-active --quiet "$unit"; then
      sudo journalctl -u "$unit" --no-pager -n 40 >&2 || true
      echo "$unit is not running" >&2
      return 1
    fi
    if [ "$ticks" -ge "$max_ticks" ]; then
      sudo journalctl -u "$unit" --no-pager -n 40 >&2 || true
      echo "$unit is not ready on $port after $most s (last pol-ready status: $code)" >&2
      return 1
    fi
    if [ "$ticks" -gt 0 ] && [ $((ticks % 60)) = 0 ]; then
      echo "  waiting for $unit ($((ticks / 4)) s, pol-ready=$code): $(sudo journalctl -u "$unit" --no-pager -n 1 -o cat 2>/dev/null || true)"
    fi
    sleep 0.25
    ticks=$((ticks + 1))
  done
}
upgrade_smoke_stamp() {
  [ -n "${UPGRADE:-}" ] || return 1
  local target_release=${1:-$RELEASE}
  sudo -u "$SERVICE_USER" /usr/local/bin/node -e '\''
    const fs = require("fs"), path = require("path"), crypto = require("crypto");
    const [release, dataDir] = process.argv.slice(1);
    const layer = JSON.parse(fs.readFileSync(path.join(release, "deploy/zuchiangmai.com/layer.rendered.json"), "utf8"));
    const patch = layer.patches.find((p) => p.op === "config" && p.id === "upgrade");
    if (!patch?.config) process.exit(1);
    const report = JSON.parse(fs.readFileSync(path.join(dataDir, "upgrade/report.json"), "utf8"));
    if (!Array.isArray(report.refused) || report.archived?.failed !== 0 || (report.files?.failed ?? 0) !== 0) process.exit(1);
    const hash = crypto.createHash("sha256");
    hash.update(JSON.stringify(patch.config) + "\0");
    const walkCode = (dir) => {
      for (const name of fs.readdirSync(dir).sort()) {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) walkCode(full);
        else if (st.isFile()) { hash.update(full.slice(release.length) + "\0"); hash.update(fs.readFileSync(full)); hash.update("\0"); }
      }
    };
    walkCode(path.join(release, "packages/upgrade"));
    const statInput = (target) => {
      if (!target) return;
      const st = fs.statSync(target);
      hash.update(`${target}:${st.size}:${Math.trunc(st.mtimeMs)}\0`);
      if (st.isDirectory()) {
        for (const name of fs.readdirSync(target).sort()) {
          const cst = fs.statSync(path.join(target, name));
          hash.update(`${name}:${cst.size}:${Math.trunc(cst.mtimeMs)}\0`);
        }
      }
    };
    for (const key of ["from", "roster", "keys", "sola", "prepared"]) {
      const val = patch.config[key];
      if (typeof val === "string" && val !== "") statInput(val);
    }
    process.stdout.write(hash.digest("hex"));
  '\'' "$target_release" /srv/pol-data 2>/dev/null
}'

# Ignore any ControlMaster / ControlPath in ~/.ssh/config: tool runners that
# reap background helpers between steps leave dead sockets that hang the next
# connection, and long local verification steps outlive idle masters.
ssh_opts=(-o ControlMaster=no -o ControlPath=none)
ssh_cmd="ssh -o ControlMaster=no -o ControlPath=none"

acquire_remote_lock() {
  local script
  # shellcheck disable=SC2016 # expanded on the machine
  script="$remote_lock_lib"'
lock_parent=$(dirname "$LOCK_DIR")
if [ ! -d "$lock_parent" ]; then
  sudo -n true || { echo "the SSH user needs sudo without a password prompt" >&2; exit 1; }
  sudo mkdir -p "$lock_parent"
  sudo chown "$(id -un)": "$lock_parent"
fi
remote_lock_acquire'
  if [ "$dry" = 1 ]; then
    printf '\n# --- on the machine: acquire remote deploy lock\n%s %q env %s bash -s <<'\''REMOTE'\''\nset -euo pipefail\n%s\nREMOTE\n' \
      "$ssh_cmd" "$HOST" "${remote_env[*]}" "$script"
    return 0
  fi
  echo "== on the machine: acquire remote deploy lock"
  ssh "${ssh_opts[@]}" "$HOST" env "${remote_env[@]}" bash -s <<<"set -euo pipefail
$script"
  remote_lock_owned=1
}

release_remote_lock() {
  local cleanup_stage="" script
  [ "$remote_stage_created" = 1 ] && cleanup_stage="$staging"
  # shellcheck disable=SC2016 # expanded on the machine
  script="$remote_lock_lib"'
if [ -n "${CLEANUP_STAGE:-}" ] && [ -e "$CLEANUP_STAGE" ]; then
  rm -rf -- "$CLEANUP_STAGE" || true
fi
remote_lock_release'
  if [ "$dry" = 1 ]; then
    printf '\n# --- on the machine: release remote deploy lock\n%s %q env %s bash -s <<'\''REMOTE'\''\nset -euo pipefail\n%s\nREMOTE\n' \
      "$ssh_cmd" "$HOST" "${remote_env[*]}" "$script"
    return 0
  fi
  ssh "${ssh_opts[@]}" -o ConnectTimeout=10 "$HOST" env \
    "LOCK_DIR=$(printf %q "$remote_lock_dir")" \
    "LOCK_TOKEN=$(printf %q "$remote_lock_token")" \
    "CLEANUP_STAGE=$(printf %q "$cleanup_stage")" \
    bash -s <<<"set -euo pipefail
$script"
  remote_lock_owned=0
}

# Runs the script on stdin on the machine; with --dry-run, prints it.
on_machine() {
  local what=$1 script
  script="$prelude
remote_lock_heartbeat
$(cat)"
  if [ "$dry" = 1 ]; then
    printf '\n# --- on the machine: %s\n%s %q env %s bash -s <<'\''REMOTE'\''\nset -euo pipefail\n%s\nREMOTE\n' \
      "$what" "$ssh_cmd" "$HOST" "${remote_env[*]}" "$script"
    return 0
  fi
  echo "== on the machine: $what"
  ssh "${ssh_opts[@]}" "$HOST" env "${remote_env[@]}" bash -s <<<"set -euo pipefail
$script"
}

# Runs a command here that sends something to the machine; with --dry-run, prints it.
send() {
  local what=$1
  shift
  if [ "$dry" = 1 ]; then
    printf '\n# --- upload: %s\n%s\n' "$what" "$*"
    return 0
  fi
  echo "== upload: $what"
  bash -c "set -euo pipefail; $*"
}

# ---- --import-dry-run: the import on a copy of the data -------------------------------------

if [ "$import_dry" = 1 ]; then
  for name in V02_IMPORT_KEEP V02_CITY V02_ROSTER; do
    [ -n "$(value "$name")" ] || die "--import-dry-run needs $name in $values (see deploy/zuchiangmai.com/README.md)"
  done
  acquire_remote_lock
  send "import layer" "scp -q -o ControlMaster=no -o ControlPath=none $(printf %q "$stage/layer.smoke.json") $(printf %q "$HOST:/tmp/pol-layer.import.json")"
  on_machine "the import of V0.2's data, on a copy of the data" <<'REMOTE'
[ "$(readlink -f /srv/pol)" = "$RELEASE" ] || { echo "$RELEASE is not the live release" >&2; exit 1; }
cleanup() {
  sudo systemctl stop pol-import 2>/dev/null || true
  # The copy holds a copy of the city's keys.
  sudo rm -rf /srv/pol-smoke
  rm -f /tmp/pol-layer.import.json
}
trap cleanup EXIT
sudo rm -rf /srv/pol-smoke
# A copy of the data as it stands at one moment, for the service user (scripts/data-backup.ts copy).
sudo install -d -o "$SERVICE_USER" -m 0700 /srv/pol-smoke
(cd / && sudo -u "$SERVICE_USER" /usr/local/bin/node --disable-warning=ExperimentalWarning "$RELEASE/scripts/data-backup.ts" copy /srv/pol-data /srv/pol-smoke)
sudo systemd-run --quiet --collect --unit=pol-import --uid="$SERVICE_USER" --working-directory="$RELEASE" \
  /usr/local/bin/node apps/cli/src/main.ts --profile host --patch /tmp/pol-layer.import.json
for _ in $(seq 1 600); do curl -fsS -o /tmp/pol-upgrade-report.json http://127.0.0.1:4190/.well-known/pol-upgrade/report 2>/dev/null && break; sleep 1; done
[ -s /tmp/pol-upgrade-report.json ] || { sudo journalctl -u pol-import --no-pager -n 60; echo "no report from the import" >&2; exit 1; }
sudo journalctl -u pol-import --no-pager -n 400 | grep -E '\[upgrade\]' || true
cat /tmp/pol-upgrade-report.json
echo
REMOTE
  if [ "$dry" = 0 ]; then
    out="$(dirname "$values")/upgrade-report.$(date -u +%Y%m%dT%H%M%SZ).json"
    ssh "${ssh_opts[@]}" "$HOST" cat /tmp/pol-upgrade-report.json >"$out"
    ssh "${ssh_opts[@]}" "$HOST" rm -f /tmp/pol-upgrade-report.json
    echo "== the import's report is in $out: read it before the real import"
  else
    release_remote_lock
    echo && echo "dry run: nothing was sent to the machine"
  fi
  exit 0
fi

# ---- --layer-only: the live release's layer, rendered again --------------------------------

if [ "$layer_only" = 1 ]; then
  acquire_remote_lock
  send "rendered layer for $sha" "scp -q -o ControlMaster=no -o ControlPath=none $(printf %q "$stage/layer.rendered.json") $(printf %q "$HOST:/tmp/pol-layer.rendered.json")"
  on_machine "a new layer for the live release $sha" <<'REMOTE'
[ "$(readlink -f /srv/pol)" = "$RELEASE" ] || { echo "$RELEASE is not the live release: a new commit is a full release" >&2; exit 1; }
layer="$RELEASE/deploy/zuchiangmai.com/layer.rendered.json"
if [ -f "$layer" ]; then
  diff -u "$layer" /tmp/pol-layer.rendered.json || true
fi
# The layer replaced is kept beside it, dated, to put back by hand if needed.
cp "$layer" "$layer.before-$(date -u +%Y%m%dT%H%M%SZ)"
mv /tmp/pol-layer.rendered.json "$layer"
sudo systemctl restart pol
wait_host 4100 pol 900
cd /srv/pol
node scripts/release-smoke.ts check http://127.0.0.1:8000 --directory "$DID_DIRECTORY" --headers --head ${UPGRADE:+--upgrade}
REMOTE
  if [ "$dry" = 1 ]; then
    release_remote_lock
    echo && echo "dry run: nothing was sent to the machine"
  fi
  exit 0
fi

if [ "$skip_verify" = 1 ]; then
  echo "== skipping local npm run verify (--skip-verify; already verified by CI)"
else
  echo "== the full verification of $sha"
  npm run verify
fi

# ---- 3. build once (after the verification) -------------------------------------

if [ -n "$site_dir" ]; then
  echo "== reusing verified site bundle from $site_dir for $sha"
  mkdir -p "$stage/site"
  cp -R "$site_dir/." "$stage/site/"
else
  echo "== the page (environment-agnostic)"
  npx vite build apps/web --outDir "$stage/site" --emptyOutDir
fi
[ -f "$stage/site/index.html" ] && [ -f "$stage/site/sw.js" ] && [ -f "$stage/site/precache.json" ] || die "the build has no page, service worker, or precache manifest"

# ---- 4. upload ------------------------------------------------------------------------

acquire_remote_lock

on_machine "check the machine is ready for $sha" <<'REMOTE'
sudo -n true || { echo "the SSH user needs sudo without a password prompt" >&2; exit 1; }
id "$SERVICE_USER" >/dev/null || { echo "no user $SERVICE_USER on the machine" >&2; exit 1; }
if [ "$(readlink -f /srv/pol 2>/dev/null || true)" = "$RELEASE" ]; then
  echo "$RELEASE is live already; nothing to release" >&2; exit 1
fi
if [ "$CREATE" = 1 ] && sudo test -e /srv/pol-data/city.json; then
  echo "--create-city, but the city exists already (/srv/pol-data/city.json); never make a second one" >&2; exit 1
fi
if [ "$CREATE" = 0 ] && ! sudo test -f /srv/pol-data/city.json; then
  echo "no city at /srv/pol-data/city.json: the first release makes it with --create-city" >&2; exit 1
fi
if [ "$FIRST" = 1 ] || [ "$FRESH" = 1 ]; then
  [ ! -e /etc/nginx/sites-enabled/pol ] || { echo "a first release, but V0.3 is live already (/etc/nginx/sites-enabled/pol)" >&2; exit 1; }
fi
if [ "$FRESH" = 1 ]; then
  for unit in site.service iroh-relay.service; do
    if systemctl is-active --quiet "$unit"; then echo "--fresh, but V0.2's $unit runs here: the release that replaces V0.2 is --first" >&2; exit 1; fi
  done
elif [ "$FIRST" = 1 ]; then
  sudo test -d "$V02_DATA_DIR" || { echo "no V0.2 data directory at $V02_DATA_DIR" >&2; exit 1; }
  for unit in $V02_UNITS; do systemctl is-active --quiet "$unit" || echo "note: $unit is not active"; done
  # V0.2's relay listens on 127.0.0.1:3340, which pol-iroh-relay takes over: it must be stopped with V0.2.
  if systemctl is-active --quiet iroh-relay.service; then
    case " $V02_UNITS " in
    *" iroh-relay.service "* | *" iroh-relay "*) ;;
    *) echo "V0.2's iroh-relay.service is running on 127.0.0.1:3340, which pol-iroh-relay needs: add it to V02_UNITS" >&2; exit 1 ;;
    esac
  fi
else
  [ -e /etc/nginx/sites-enabled/pol ] || { echo "V0.3 is not live yet: the release that replaces V0.2 is deploy.sh --first (--fresh on a machine without V0.2)" >&2; exit 1; }
fi
sudo mkdir -p /srv/pol-releases /srv/pol-data /srv/pol-backups
sudo chown "$(id -un)": /srv/pol-releases
sudo chown "$SERVICE_USER": /srv/pol-data
# The data holds the city's keys; V0.2's backups hold V0.2's keys.
sudo chmod 0700 /srv/pol-data /srv/pol-backups
free_kib=$(df -Pk /srv/pol-releases | awk 'NR == 2 { for (i = 1; i <= NF; i++) if ($i ~ /^[0-9]+%$/) { print $(i-1); exit } }')
if ! [[ "$free_kib" =~ ^[0-9]+$ ]] || [ "$free_kib" -lt 1048576 ]; then
  echo "too little disk space on /srv/pol-releases: ${free_kib:-unknown} KiB free, 1048576 KiB (1 GiB) needed" >&2
  exit 1
fi
echo "disk: $((free_kib / 1024)) MiB free on /srv/pol-releases"
# Stage into .incoming/<sha12>.<pid>; promoted into /srv/pol-releases/<sha12> only after smoke passes.
mkdir -p /srv/pol-releases/.incoming
rm -rf -- /srv/pol-releases/.incoming/"$SHA".* "$STAGE_RELEASE"
mkdir -p "$STAGE_RELEASE"
REMOTE
[ "$dry" = 1 ] || remote_stage_created=1

mkdir -p "$stage/src"
git -C "$root" archive --format=tar "$sha" | tar -x -C "$stage/src"
rm -rf "$stage/src/docs" "$stage/src/vectors" "$stage/src/.github" "$stage/src/.agents"
find "$stage/src" -type d -name test -prune -exec rm -rf {} +
find "$stage/src" -type f -name '*.test.*' -delete
cp "$stage/layer.rendered.json" "$stage/layer.smoke.json" "$stage/layer.create.json" \
  "$stage/pol.service" "$stage/pol-iroh-relay.service" "$stage/pol-backup.service" "$stage/pol-backup.timer" \
  "$stage/src/deploy/zuchiangmai.com/"

send "source tree, rendered layers and systemd units for $sha (hardlinking unchanged /srv/pol files)" "rsync -rlptDcz --delete --link-dest=/srv/pol --exclude='/site/' --exclude='node_modules/' --exclude='**/node_modules/' -e '$ssh_cmd' $(printf %q "$stage/src/") $(printf %q "$HOST:$staging/")"
send "built site assets for $sha (hardlinking unchanged /srv/pol/site blobs and prebuilt .gz files)" "rsync -rlptDc --compress --skip-compress=gz/png/webp/woff2/zip/tgz --delete --link-dest=/srv/pol/site -e '$ssh_cmd' $(printf %q "$stage/site/") $(printf %q "$HOST:$staging/site/")"

# ---- 5. set up the release ------------------------------------------------------------

on_machine "Node, nginx, iroh-relay, the shot row's browser and the release's dependencies" <<'REMOTE'
# Node from nodejs.org, checked against its published SHA-256, unless this version is already here.
if [ "$(node -v 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "no Node build for $(uname -m) on nodejs.org" >&2; exit 1 ;;
  esac
  tmp=$(mktemp -d)
  # The .tar.gz, not .tar.xz: gzip is on every machine, xz is not (a minimal Ubuntu has no xz-utils).
  file=node-$NODE_VERSION-linux-$arch.tar.gz
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/$file" -o "$tmp/$file"
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
  # Replaces only the Node this script installed before, under /opt/node.
  sudo rm -rf /opt/node && sudo mkdir -p /opt/node
  sudo tar -xzf "$tmp/$file" -C /opt/node --strip-components=1
  sudo ln -sfn /opt/node/bin/node /usr/local/bin/node
  sudo ln -sfn /opt/node/bin/npm /usr/local/bin/npm
  sudo ln -sfn /opt/node/bin/npx /usr/local/bin/npx
  rm -rf "$tmp"
fi
command -v nginx >/dev/null || { sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx; }
# Each device's zu-live stream holds two of nginx's connections (the device's, and the one on to the host): the
# distribution's 768 a worker is reached by a few hundred devices. Raised to 8192, never lowered, with the open files
# a worker may hold; read at the next reload.
connections=$(awk '$1 == "worker_connections" { sub(";", "", $2); print $2; exit }' /etc/nginx/nginx.conf)
if [ "${connections:-0}" -lt 8192 ]; then
  sudo sed -i -E 's/^([[:space:]]*worker_connections[[:space:]]+)[0-9]+;/\18192;/' /etc/nginx/nginx.conf
  echo "nginx: worker_connections ${connections:-unset} -> 8192"
fi
if ! grep -qE '^[[:space:]]*worker_rlimit_nofile[[:space:]]' /etc/nginx/nginx.conf; then
  sudo sed -i '1i worker_rlimit_nofile 65536;' /etc/nginx/nginx.conf
  echo "nginx: worker_rlimit_nofile 65536"
fi
# iroh-relay $IROH_VERSION at /usr/local/bin/iroh-relay, for pol-iroh-relay.service:
# there already; or V0.2's own (IROH_RELAY_BIN) when it is this version; or
# the release from GitHub, checked against its pinned SHA-256.
relay_is() { [ -x "$1" ] && "$1" --version 2>/dev/null | grep -qF " $IROH_VERSION"; }
if relay_is /usr/local/bin/iroh-relay; then
  echo "iroh-relay $IROH_VERSION is at /usr/local/bin/iroh-relay"
elif [ -n "$IROH_RELAY_BIN" ] && relay_is "$IROH_RELAY_BIN"; then
  sudo install -m 755 "$IROH_RELAY_BIN" /usr/local/bin/iroh-relay
  echo "iroh-relay $IROH_VERSION copied from $IROH_RELAY_BIN to /usr/local/bin/iroh-relay"
else
  [ -z "$IROH_RELAY_BIN" ] || echo "note: $IROH_RELAY_BIN is missing or not iroh-relay $IROH_VERSION; the release is downloaded"
  case "$(uname -m)" in
  x86_64 | amd64) target=x86_64-unknown-linux-musl sum=$IROH_SHA256_X86_64 ;;
  aarch64 | arm64) target=aarch64-unknown-linux-musl sum=$IROH_SHA256_AARCH64 ;;
  *) echo "no iroh-relay release for $(uname -m)" >&2; exit 1 ;;
  esac
  file=iroh-relay-v$IROH_VERSION-$target.tar.gz
  tmp=$(mktemp -d)
  curl -fsSL "https://github.com/n0-computer/iroh/releases/download/v$IROH_VERSION/$file" -o "$tmp/$file"
  echo "$sum  $tmp/$file" | sha256sum -c --quiet - || { rm -rf "$tmp"; echo "$file does not match its pinned SHA-256; nothing installed" >&2; exit 1; }
  tar -xzf "$tmp/$file" -C "$tmp"
  bin=$(find "$tmp" -type f -name iroh-relay | head -n 1)
  [ -n "$bin" ] || { rm -rf "$tmp"; echo "no iroh-relay in $file" >&2; exit 1; }
  sudo install -m 755 "$bin" /usr/local/bin/iroh-relay
  rm -rf "$tmp"
  relay_is /usr/local/bin/iroh-relay || { echo "/usr/local/bin/iroh-relay is not $IROH_VERSION" >&2; exit 1; }
  echo "iroh-relay $IROH_VERSION installed at /usr/local/bin/iroh-relay"
fi
# The shot row's browser at /opt/chrome-headless-shell-linux64, unless this
# version is there and starts: the zip from Chrome for Testing, checked
# against its pinned SHA-256; the packages it needs when one is missing.
SHELL_DIR=/opt/chrome-headless-shell-linux64
BROWSER=$SHELL_DIR/chrome-headless-shell
# tried <on|off> [systemd-run property]: the browser prints about:blank as the
# service user, as packages/svc-shot checks it when the row starts (no way
# out, its own profile, the sandbox as asked), in a transient unit with the
# property given (pol.service's RestrictNamespaces).
tried() {
  local sandbox=() property=() out status=0
  [ "$1" = on ] || sandbox=(--no-sandbox)
  [ -z "${2:-}" ] || property=(-p "$2")
  out=$(sudo systemd-run --quiet --wait --pipe --collect --uid="$SERVICE_USER" -p PrivateTmp=yes "${property[@]}" \
    --setenv=HOME=/tmp --setenv=TMPDIR=/tmp --setenv=LANG=C.UTF-8 --setenv=PATH=/usr/bin:/bin --working-directory=/ \
    /usr/bin/timeout 30 "$BROWSER" --headless --user-data-dir=/tmp/pol-shot-try --proxy-server=http://127.0.0.1:9 \
    --proxy-bypass-list='<-loopback>' --host-resolver-rules='MAP * ~NOTFOUND' --no-first-run \
    --disable-extensions --disable-background-networking --disable-component-update --disable-breakpad \
    --disable-dev-shm-usage "${sandbox[@]}" --dump-dom about:blank 2>&1) || status=$?
  [ "$status" = 0 ] && [[ "$out" == *"<html"* ]] && return 0
  echo "$out" | tail -n 3 >&2
  return 1
}
if [ "$(uname -m)" != x86_64 ]; then
  echo "note: no chrome-headless-shell build for $(uname -m): the shot row cannot start here, and link screenshots stay off"
else
  # The sandbox, as the rendered layer has the row and pol.service lets it.
  row_sandbox=$(node -e '
    const rows = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).patches.filter((p) => p.op === "config" && p.id === "shot");
    process.stdout.write(rows.at(-1)?.config?.sandbox === false ? "off" : "on");' "$STAGE_RELEASE/deploy/zuchiangmai.com/layer.rendered.json")
  restrict=$(grep -E '^RestrictNamespaces=' "$STAGE_RELEASE/deploy/zuchiangmai.com/pol.service" | tail -n 1 || true)
  apparmor_userns=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)
  profile=$(cat <<'EOF'
abi <abi/4.0>,
include <tunables/global>

profile pol-chrome-headless-shell /opt/chrome-headless-shell-linux64/chrome-headless-shell flags=(unconfined) {
  userns,

  include if exists <local/pol-chrome-headless-shell>
}
EOF
  )
  compute_shell_stamp() {
    local bin_stat="" aa_current=""
    [ -x "$BROWSER" ] && bin_stat=$(stat -c '%i:%s:%Y' "$BROWSER" 2>/dev/null || true)
    if [ "$row_sandbox" = on ] && [ "$apparmor_userns" = 1 ]; then
      aa_current=$(sudo cat /etc/apparmor.d/pol-chrome-headless-shell 2>/dev/null || true)
      [ "$aa_current" = "$profile" ] || return 1
    fi
    [ -n "$bin_stat" ] || return 1
    printf '%s\n' \
      "version=$SHELL_VERSION:$SHELL_SHA256" \
      "bin=$bin_stat" \
      "boot=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || true)" \
      "user=$SERVICE_USER" \
      "sandbox=$row_sandbox" \
      "restrict=$restrict" \
      "aa=$apparmor_userns" \
      "pkgs=$SHELL_PACKAGES" | sha256sum | cut -d' ' -f1
  }
  shell_stamp=$(compute_shell_stamp || true)
  if [ -n "$shell_stamp" ] && [ "$(cat "$SHELL_DIR/.pol-ready" 2>/dev/null || true)" = "$shell_stamp" ]; then
    echo "chrome-headless-shell $SHELL_VERSION ready (${shell_stamp:0:12})"
  else
    missing=""
    for pkg in $SHELL_PACKAGES; do
      case $pkg in *t64) apt-cache show "$pkg" >/dev/null 2>&1 || pkg=${pkg%t64} ;; esac
      dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q 'ok installed' || missing="$missing $pkg"
    done
    command -v unzip >/dev/null || missing="$missing unzip"
    if [ -n "$missing" ]; then
      echo "the browser's packages:$missing"
      sudo apt-get update -qq
      # shellcheck disable=SC2086 # one word per package
      sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $missing
    fi
    if [ "$(cat "$SHELL_DIR/.pol-version" 2>/dev/null || true)" != "$SHELL_VERSION $SHELL_SHA256" ] || ! tried off 2>/dev/null; then
      tmp=$(mktemp -d)
      curl -fsSL "https://storage.googleapis.com/chrome-for-testing-public/$SHELL_VERSION/linux64/chrome-headless-shell-linux64.zip" -o "$tmp/shell.zip"
      echo "$SHELL_SHA256  $tmp/shell.zip" | sha256sum -c --quiet - || { rm -rf "$tmp"; echo "chrome-headless-shell $SHELL_VERSION does not match its pinned SHA-256; nothing installed" >&2; exit 1; }
      (cd "$tmp" && unzip -q shell.zip)
      [ -x "$tmp/chrome-headless-shell-linux64/chrome-headless-shell" ] || { rm -rf "$tmp"; echo "no chrome-headless-shell in the zip" >&2; exit 1; }
      echo "$SHELL_VERSION $SHELL_SHA256" >"$tmp/chrome-headless-shell-linux64/.pol-version"
      # Root's, readable and runnable by the service user; pol.service's ProtectHome hides /home, not /opt.
      sudo rm -rf "$SHELL_DIR"
      sudo cp -rT "$tmp/chrome-headless-shell-linux64" "$SHELL_DIR"
      rm -rf "$tmp"
      echo "chrome-headless-shell $SHELL_VERSION installed at $BROWSER"
    fi
    tried off || { echo "$BROWSER does not start as $SERVICE_USER (above: what it said)" >&2; exit 1; }
    # The AppArmor profile that lets the browser make the user namespace its
    # sandbox needs, where Ubuntu (24.04 on) keeps unprivileged ones from programs
    # without such a profile (kernel.apparmor_restrict_unprivileged_userns = 1).
    # Written as Ubuntu writes the one for Chrome: unconfined, plus userns.
    if [ "$row_sandbox" = on ] && [ "$apparmor_userns" = 1 ]; then
      command -v apparmor_parser >/dev/null || { echo "the kernel restricts user namespaces through AppArmor, but there is no apparmor_parser to let the browser have one" >&2; exit 1; }
      if [ "$(sudo cat /etc/apparmor.d/pol-chrome-headless-shell 2>/dev/null || true)" != "$profile" ]; then
        printf '%s\n' "$profile" | sudo tee /etc/apparmor.d/pol-chrome-headless-shell >/dev/null
        sudo chmod 644 /etc/apparmor.d/pol-chrome-headless-shell
        echo "the browser's AppArmor profile (userns) put in place"
      fi
      sudo apparmor_parser -r /etc/apparmor.d/pol-chrome-headless-shell
    fi
    shell_ready_ok=0
    if [ "$row_sandbox" = off ]; then
      echo "the shot row's browser starts; the layer has it run without its sandbox"
      shell_ready_ok=1
    elif tried on "$restrict"; then
      echo "the shot row's browser starts with its sandbox under pol.service's ${restrict:-namespaces}"
      shell_ready_ok=1
    elif tried on; then
      echo "ERROR (shot): the browser starts with its sandbox on this machine, but not under pol.service's $restrict, which should allow user pid net: link screenshots will not turn on (Embassy says the server has no usable browser); README.md \"Link Screenshots\"" >&2
    else
      echo "ERROR (shot): this machine gives the browser's sandbox no user namespaces, even with its AppArmor profile: link screenshots will not turn on (Embassy says the server has no usable browser) until they are allowed; the sandbox stays on (README.md \"Link Screenshots\")" >&2
    fi
    if [ "$shell_ready_ok" = 1 ]; then
      shell_stamp=$(compute_shell_stamp || true)
      if [ -n "$shell_stamp" ]; then
        printf '%s\n' "$shell_stamp" | sudo tee "$SHELL_DIR/.pol-ready" >/dev/null
        sudo chmod 644 "$SHELL_DIR/.pol-ready"
      fi
    else
      sudo rm -f "$SHELL_DIR/.pol-ready"
    fi
  fi
fi
cd "$STAGE_RELEASE"
if node "$STAGE_RELEASE/scripts/preview-deps.ts" restore /srv/pol-releases "$STAGE_RELEASE"; then
  echo "reused runtime dependencies"
else
  npm ci --omit=dev --no-audit --no-fund
  node "$STAGE_RELEASE/scripts/preview-deps.ts" store /srv/pol-releases "$STAGE_RELEASE"
fi
node "$STAGE_RELEASE/scripts/gzip-site.ts" "$STAGE_RELEASE/site" /srv/pol/site
# A page opened before this release still asks for the scripts of its own
# build. Carry the outgoing build and recent /assets/ (plus any legacy
# /market/*.js) via hardlinks so tabs open across rapid releases never hit
# lazy-chunk 404s.
if [ -d /srv/pol/site ]; then
  node "$STAGE_RELEASE/scripts/preview-assets.ts" /srv/pol/site "$STAGE_RELEASE/site"
fi
REMOTE

# ---- 6. the city, once -------------------------------------------------------------------

if [ "$create" = 1 ]; then
  on_machine "make the city (its keys in /srv/pol-data/city.json)" <<'REMOTE'
# The host of the new release, started once on the side port with
# cities.create, makes the city's keys and its DID in the directory, then is
# stopped. The DID is printed: the operator records it in CITY_DID.
sudo systemd-run --quiet --collect --unit=pol-create --uid="$SERVICE_USER" --working-directory="$STAGE_RELEASE" \
  /usr/local/bin/node apps/cli/src/main.ts --profile host --patch deploy/zuchiangmai.com/layer.create.json
for _ in $(seq 1 60); do sudo test -f /srv/pol-data/city.json && break; sleep 1; done
sleep 2
sudo systemctl stop pol-create || true
sudo test -f /srv/pol-data/city.json || { sudo journalctl -u pol-create --no-pager -n 40; echo "the city was not made" >&2; exit 1; }
echo "the city: $(sudo node -p 'JSON.parse(require("fs").readFileSync("/srv/pol-data/city.json","utf8")).did')"
REMOTE
fi

# ---- 7. smoke check on the side port, before the switch ----------------------------------

on_machine "smoke check of $sha on the side port" <<'REMOTE'
# Undone whatever happens: the side host, its nginx site, the copy of the data.
cleanup() {
  sudo systemctl stop pol-smoke 2>/dev/null || true
  sudo rm -f /etc/nginx/sites-enabled/pol-smoke
  sudo nginx -t -q && sudo systemctl reload nginx || true
  # The copy of the data made for this check (it holds a copy of the city's keys).
  sudo rm -rf /srv/pol-smoke
  sudo rm -f /srv/pol-next
}
trap cleanup EXIT
# A copy, so the check cannot change the live data: each SQLite file through SQLite's backup, as it stands at one
# moment, the catalog first; the files under blobs/ linked, never written in place; the rest copied
# (scripts/data-backup.ts copy). Not `cp -a` of files the host is writing: their copies are torn. The copy's catalog
# says it was not closed, so the side host compares each store with it and takes in what came after (seconds).
sudo rm -rf /srv/pol-smoke
sudo install -d -o "$SERVICE_USER" -m 0700 /srv/pol-smoke
(cd / && sudo -u "$SERVICE_USER" /usr/local/bin/node --disable-warning=ExperimentalWarning "$STAGE_RELEASE/scripts/data-backup.ts" copy /srv/pol-data /srv/pol-smoke)
sudo ln -sfn "$STAGE_RELEASE" /srv/pol-next
# The request limits both servers apply (locations.inc), defined once for nginx's http context.
sudo cp "$STAGE_RELEASE/deploy/zuchiangmai.com/limits.conf" /etc/nginx/conf.d/pol-limits.conf
sudo cp "$STAGE_RELEASE/deploy/zuchiangmai.com/nginx-smoke.conf" /etc/nginx/sites-available/pol-smoke
sudo ln -sfn /etc/nginx/sites-available/pol-smoke /etc/nginx/sites-enabled/pol-smoke
# The distribution's own welcome site; this machine serves pol only. Nothing
# else is in it (it is the stock page), and the file stays in sites-available.
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx
sudo systemd-run --quiet --collect --unit=pol-smoke --uid="$SERVICE_USER" --working-directory="$STAGE_RELEASE" \
  /usr/local/bin/node apps/cli/src/main.ts --profile host --patch deploy/zuchiangmai.com/layer.smoke.json
# Up to 15 minutes: a catalog of an older layout is filled from every store first.
wait_host 4190 pol-smoke 900
cd "$STAGE_RELEASE"
smoke_upgrade_flag=
if [ -n "${UPGRADE:-}" ]; then
  up_stamp=$(upgrade_smoke_stamp "$STAGE_RELEASE" || true)
  if [ "$FIRST" = 0 ] && [ -n "$up_stamp" ] && [ "$(cat /srv/pol-releases/.upgrade-smoke.stamp 2>/dev/null || true)" = "$up_stamp" ]; then
    echo "ok   V0.2 upgrade corpus and packages/upgrade unchanged (${up_stamp:0:12})"
  else
    smoke_upgrade_flag=--upgrade
  fi
fi
node scripts/release-smoke.ts check http://127.0.0.1:8090 --directory "$DID_DIRECTORY" --headers --head --commit "$FULL_SHA" ${smoke_upgrade_flag:+$smoke_upgrade_flag} || {
  sudo journalctl -u pol-smoke --no-pager -n 40
  exit 1
}
echo "the new release passed on the side port"
# Stop side host and unlink /srv/pol-next before atomically promoting the staged release into /srv/pol-releases/<sha12>.
cd /
sudo systemctl stop pol-smoke 2>/dev/null || true
sudo rm -f /etc/nginx/sites-enabled/pol-smoke /srv/pol-next
sudo nginx -t -q && sudo systemctl reload nginx || true
printf '%s %s\n' "$FULL_SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$STAGE_RELEASE/.complete"
if [ -e "$RELEASE" ] || [ -L "$RELEASE" ]; then
  old_target="${RELEASE}.replaced.$$"
  rm -rf -- "$old_target"
  mv -T "$RELEASE" "$old_target"
  if ! mv -T "$STAGE_RELEASE" "$RELEASE"; then
    mv -T "$old_target" "$RELEASE" || true
    echo "failed to promote staged release into $RELEASE" >&2
    exit 1
  fi
  rm -rf -- "$old_target"
else
  mv -T "$STAGE_RELEASE" "$RELEASE"
fi
echo "promoted complete release into $RELEASE"
REMOTE
remote_stage_created=0

# ---- 8. V0.2 stopped and backed up (--first) ------------------------------------------

if [ "$first" = 1 ]; then
  on_machine "stop V0.2 and back up its data" <<'REMOTE'
# From here V0.2 does not answer: residents see the city unavailable until the switch.
for unit in $V02_UNITS; do sudo systemctl stop "$unit"; done
# backup.sh only reads V0.2's data. If the backup fails, V0.2 is started
# again and nothing has changed.
if ! sudo bash "$RELEASE/deploy/zuchiangmai.com/backup.sh" "$V02_DATA_DIR" /srv/pol-backups | tee /tmp/pol-backup.log; then
  for unit in $V02_UNITS; do sudo systemctl start "$unit"; done
  echo "the backup failed; V0.2 was started again" >&2
  exit 1
fi
backup=$(tail -n 1 /tmp/pol-backup.log)
sudo bash "$RELEASE/deploy/zuchiangmai.com/backup.sh" --verify "$backup" "$V02_DATA_DIR"
# Disabled, so that a reboot does not start V0.2 on port 8000 again;
# rollback.sh --to-v02 enables them again.
for unit in $V02_UNITS; do sudo systemctl disable --quiet "$unit"; done
echo "V0.2's data is backed up in $backup"
REMOTE
fi

# ---- 9. the switch -------------------------------------------------------------------------

rollback_hint="deploy/zuchiangmai.com/rollback.sh"
[ "$first" = 1 ] && rollback_hint="deploy/zuchiangmai.com/rollback.sh --to-v02"
read_live_release() {
  ssh "${ssh_opts[@]}" -o ConnectTimeout=10 "$HOST" "readlink -e /srv/pol 2>/dev/null || true" 2>/dev/null || true
}
fail_after_switch() {
  local reason=$1 live_after=""
  if [ "$auto_rollback" = 1 ] && [ "$first" = 0 ] && [ "$fresh" = 0 ] && [ "$dry" = 0 ]; then
    live_after=$(read_live_release)
    if [ -z "$live_after" ]; then
      die "$reason; could not verify /srv/pol target; refusing blind automatic rollback — check /srv/pol and run $rollback_hint if needed"
    fi
    if [ "$live_after" != "$release" ]; then
      die "$reason; /srv/pol is still at $live_after (not switched to $release), skipping automatic rollback"
    fi
    echo "deploy: $reason; attempting automatic rollback to /srv/pol-previous" >&2
    if POL_VALUES="$values" POL_REMOTE_LOCK_TOKEN="$remote_lock_token" POL_REMOTE_LOCK_DIR="$remote_lock_dir" bash "$here/rollback.sh"; then
      die "$reason; automatically rolled back to /srv/pol-previous"
    else
      die "$reason; automatic rollback FAILED — intervene immediately ($rollback_hint)"
    fi
  fi
  die "$reason; rollback hint (deploy/zuchiangmai.com/README.md): $rollback_hint"
}

on_machine "diff layer and validate nginx for $sha" <<'REMOTE'
current=$(readlink -e /srv/pol 2>/dev/null || true)
if [ -n "$current" ] && [ -f "$current/deploy/zuchiangmai.com/layer.rendered.json" ]; then
  if cmp -s "$current/deploy/zuchiangmai.com/layer.rendered.json" "$RELEASE/deploy/zuchiangmai.com/layer.rendered.json"; then
    echo "layer.rendered.json: unchanged"
  else
    echo "layer.rendered.json diff (live -> $SHA):"
    diff -u "$current/deploy/zuchiangmai.com/layer.rendered.json" "$RELEASE/deploy/zuchiangmai.com/layer.rendered.json" || true
  fi
fi
nginx_precheck=$(mktemp -d /tmp/pol-nginx-precheck.XXXXXX)
trap 'rm -rf "$nginx_precheck"' EXIT
sed "s|/srv/pol/|$RELEASE/|g; s|/srv/pol;|$RELEASE;|g" "$RELEASE/deploy/zuchiangmai.com/nginx.conf" >"$nginx_precheck/pol.conf"
handles_include=""
if [ -n "$HANDLE_DOMAIN" ]; then
  sed -e "s/__DOMAIN_RE__/$(printf %s "$HANDLE_DOMAIN" | sed 's/\./\\\\./g')/g" -e "s/__DOMAIN__/$HANDLE_DOMAIN/g" \
    -e "s|/srv/pol/|$RELEASE/|g" \
    "$RELEASE/deploy/zuchiangmai.com/handles.conf" >"$nginx_precheck/pol-handles.conf"
  handles_include="include $nginx_precheck/pol-handles.conf;"
fi
cat >"$nginx_precheck/nginx.conf" <<EOF
pid $nginx_precheck/nginx.pid;
events {}
http {
  include /etc/nginx/mime.types;
  default_type application/octet-stream;
  access_log off;
  error_log stderr warn;
  include $RELEASE/deploy/zuchiangmai.com/limits.conf;
  include $nginx_precheck/pol.conf;
  $handles_include
}
EOF
sudo nginx -t -c "$nginx_precheck/nginx.conf"
REMOTE

on_machine "switch to $sha" <<'REMOTE' || fail_after_switch "the switch to $sha failed"
# -e, not -f: on the first release /srv/pol does not exist, and readlink -f
# would still print "/srv/pol", making /srv/pol-previous point at /srv/pol.
current=$(readlink -e /srv/pol 2>/dev/null || true)
relay_restart=0
if [ "$FIRST" = 1 ] || ! cmp -s "$RELEASE/deploy/zuchiangmai.com/pol-iroh-relay.service" /etc/systemd/system/pol-iroh-relay.service 2>/dev/null; then
  relay_restart=1
elif [ -z "$current" ] || ! cmp -s "$current/deploy/zuchiangmai.com/iroh-relay.toml" "$RELEASE/deploy/zuchiangmai.com/iroh-relay.toml" 2>/dev/null; then
  relay_restart=1
elif ! systemctl is-active --quiet pol-iroh-relay; then
  relay_restart=1
else
  relay_pid=$(systemctl show -p MainPID --value pol-iroh-relay 2>/dev/null || echo 0)
  if [ "${relay_pid:-0}" -le 0 ] || [ "$(sudo readlink "/proc/$relay_pid/exe" 2>/dev/null || true)" != "/usr/local/bin/iroh-relay" ]; then
    relay_restart=1
  fi
fi
# The release that was live becomes the previous one, for rollback.sh.
if [ -n "$current" ] && [ "$current" != "$RELEASE" ]; then sudo ln -sfn "$current" /srv/pol-previous; fi
# One symlink, made beside and renamed over /srv/pol: the switch is a single rename.
sudo ln -sfn "$RELEASE" /srv/pol.new
sudo mv -Tf /srv/pol.new /srv/pol
sudo cp "$RELEASE/deploy/zuchiangmai.com/pol.service" /etc/systemd/system/pol.service
sudo cp "$RELEASE/deploy/zuchiangmai.com/pol-iroh-relay.service" /etc/systemd/system/pol-iroh-relay.service
# The daily snapshot of the data: seven kept in /srv/pol-snapshots, for the service user only, and mirrored to
# BACKUP_OFFSITE when the values file names one (pol-backup.service).
sudo cp "$RELEASE/deploy/zuchiangmai.com/pol-backup.service" /etc/systemd/system/pol-backup.service
sudo cp "$RELEASE/deploy/zuchiangmai.com/pol-backup.timer" /etc/systemd/system/pol-backup.timer
sudo install -d -o "$SERVICE_USER" -m 0700 /srv/pol-snapshots
sudo systemctl daemon-reload
sudo systemctl enable --quiet pol
sudo systemctl restart pol
sudo systemctl enable --now --quiet pol-backup.timer
# Only restart pol-iroh-relay when its unit, binary, or config changed, or when
# it is not yet running, keeping live device connections uninterrupted otherwise.
sudo systemctl enable --quiet pol-iroh-relay
if [ "$relay_restart" = 1 ]; then
  sudo systemctl restart pol-iroh-relay
else
  echo "pol-iroh-relay unchanged and active; skipping restart"
fi
sudo cp "$RELEASE/deploy/zuchiangmai.com/limits.conf" /etc/nginx/conf.d/pol-limits.conf
sudo cp "$RELEASE/deploy/zuchiangmai.com/nginx.conf" /etc/nginx/sites-available/pol
sudo ln -sfn /etc/nginx/sites-available/pol /etc/nginx/sites-enabled/pol
# The handles' server (handles.conf), with HANDLES=on; without it, none.
if [ -n "$HANDLE_DOMAIN" ]; then
  sed -e "s/__DOMAIN_RE__/$(printf %s "$HANDLE_DOMAIN" | sed 's/\./\\\\./g')/g" -e "s/__DOMAIN__/$HANDLE_DOMAIN/g" \
    "$RELEASE/deploy/zuchiangmai.com/handles.conf" | sudo tee /etc/nginx/sites-available/pol-handles >/dev/null
  sudo ln -sfn /etc/nginx/sites-available/pol-handles /etc/nginx/sites-enabled/pol-handles
else
  sudo rm -f /etc/nginx/sites-enabled/pol-handles
fi
sudo nginx -t
sudo systemctl reload nginx
wait_host 4100 pol 900
systemctl --no-pager --lines=8 status pol
REMOTE

# ---- 10. checks after the switch -------------------------------------------------------------

on_machine "smoke check on the live port" <<'REMOTE' || fail_after_switch "the live check failed"
cd /srv/pol
live_upgrade_flag=
up_stamp=
if [ -n "${UPGRADE:-}" ]; then
  up_stamp=$(upgrade_smoke_stamp "$RELEASE" || true)
  if [ "$FIRST" = 0 ] && [ -n "$up_stamp" ] && [ "$(cat /srv/pol-releases/.upgrade-smoke.stamp 2>/dev/null || true)" = "$up_stamp" ]; then
    echo "ok   V0.2 upgrade corpus and packages/upgrade unchanged (${up_stamp:0:12})"
  else
    live_upgrade_flag=--upgrade
  fi
fi
node scripts/release-smoke.ts check http://127.0.0.1:8000 --directory "$DID_DIRECTORY" --headers --head --commit "$FULL_SHA" ${live_upgrade_flag:+$live_upgrade_flag}
if [ -n "$live_upgrade_flag" ]; then
  up_stamp=$(upgrade_smoke_stamp "$RELEASE" || true)
  [ -z "$up_stamp" ] || printf '%s\n' "$up_stamp" >/srv/pol-releases/.upgrade-smoke.stamp
fi
# The iroh relay: running, answering on 127.0.0.1:3340, and the host's pass
# for it says no to an endpoint nobody holds.
for _ in $(seq 1 120); do curl -sS -o /dev/null http://127.0.0.1:3340/ 2>/dev/null && break; sleep 0.25; done
systemctl is-active --quiet pol-iroh-relay || { systemctl --no-pager --lines=20 status pol-iroh-relay; echo "pol-iroh-relay is not running" >&2; exit 1; }
curl -sS -o /dev/null http://127.0.0.1:3340/ || { echo "nothing answers on 127.0.0.1:3340" >&2; exit 1; }
nobody=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
pass=$(curl -fsS -X POST -H "X-Iroh-NodeId: $nobody" http://127.0.0.1:4100/.well-known/pol-near/_access)
[ "$pass" = false ] || { echo "the relay's pass answered '$pass' for an endpoint nobody holds" >&2; exit 1; }
echo "ok   pol-iroh-relay is running; the pass says false for an endpoint nobody holds"
REMOTE

check_public() {
  local label=$1 url=$2 attempt=0 delay
  for delay in 1 2 3 5 8 0; do
    attempt=$((attempt + 1))
    if curl -fsS --max-time 15 -o /dev/null -w "$label %{http_code}\n" "$url"; then
      return 0
    fi
    if [ "$delay" -gt 0 ]; then
      echo "  retrying $label ($url) in ${delay}s (attempt $attempt/6)" >&2
      sleep "$delay"
    fi
  done
  return 1
}

if [ "$dry" = 1 ]; then
  printf '\n# --- the public address\ncurl -fsS -o /dev/null -w "page %%{http_code}\\n" %s/\ncurl -fsS -o /dev/null -w "zu-svc %%{http_code}\\n" %s/.well-known/zu-svc\n' "$SITE" "$SITE"
  release_remote_lock
  echo
  echo "dry run: nothing was sent to the machine"
  exit 0
fi
check_public "page" "$SITE/" || fail_after_switch "$SITE/ does not answer"
check_public "zu-svc" "$SITE/.well-known/zu-svc" || fail_after_switch "$SITE/.well-known/zu-svc does not answer"

# Keep the five newest release directories (always keeping live and previous) so
# fast rollbacks stay available without filling the disk.
on_machine "retain recent releases" <<'REMOTE'
live=$(readlink -e /srv/pol 2>/dev/null || true)
prev=$(readlink -e /srv/pol-previous 2>/dev/null || true)
node -e '
  const fs = require("fs"), path = require("path");
  const [root, live, prev, activeStage] = process.argv.slice(1);
  const dirs = fs.readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^[0-9a-f]{12}$/.test(e.name))
    .map((e) => {
      const full = path.join(root, e.name);
      return { full, mtime: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  const keep = new Set(dirs.slice(0, 5).map((d) => d.full));
  if (live) keep.add(live);
  if (prev) keep.add(prev);
  for (const d of dirs) {
    if (!keep.has(d.full)) fs.rmSync(d.full, { recursive: true, force: true });
  }
  const incomingDir = path.join(root, ".incoming");
  if (fs.existsSync(incomingDir)) {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const entry of fs.readdirSync(incomingDir, { withFileTypes: true })) {
      const full = path.join(incomingDir, entry.name);
      if (activeStage && full === activeStage) continue;
      try {
        if (fs.lstatSync(full).mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true });
      } catch {}
    }
  }
' /srv/pol-releases "$live" "$prev" "$STAGE_RELEASE"
node /srv/pol/scripts/preview-deps.ts prune /srv/pol-releases
REMOTE
echo "== $sha is live at $SITE; the previous release stays for: $rollback_hint"
