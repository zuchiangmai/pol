#!/usr/bin/env bash
# Takes https://zuchiangmai.com back one step, leaving all data where it is.
# Run by the operator, from their own machine (see deploy/zuchiangmai.com/README.md).
#
#   rollback.sh [--dry-run]                      back to the previous pol release
#   rollback.sh [--dry-run] --release <12-hex>   switch to a kept release in /srv/pol-releases/<12-hex>
#   rollback.sh [--dry-run] --to-v02             back to V0.2 (after deploy.sh --first)
#
# Back to the previous release (or a kept release): /srv/pol is pointed at
# /srv/pol-previous (or /srv/pol-releases/<12-hex>) via one symlink renamed
# into place, and /srv/pol-previous at the release rolled back from, so running
# it twice goes forward again. The host and the iroh relay (pol-iroh-relay,
# which reads its config from the live release) are restarted, nginx reloaded
# (each release carries its own locations), and the live port checked.
# /srv/pol-data is not touched.
#
# Back to V0.2: pol, its iroh relay and its nginx site are stopped and
# disabled, and V0.2's services (V02_UNITS, its own iroh-relay.service on the
# same port among them) are enabled and started again on port 8000. V0.2's data
# directory was only read by the release (backup.sh copied it), so V0.2 starts
# on its data as it was at the switch. What residents wrote to V0.3 in
# between stays in /srv/pol-data: not lost, and not seen by V0.2.
#
# The operator's values come from $POL_VALUES (default
# ~/.config/pol/zuchiangmai.com.env): PROD_SSH_HOST, DID_DIRECTORY, and for
# --to-v02 V02_UNITS.
set -euo pipefail

dry=0 to_v02=0 target_release=
while [ "$#" -gt 0 ]; do
  case "$1" in
  --dry-run) dry=1 ;;
  --to-v02) to_v02=1 ;;
  --release)
    [ "$#" -ge 2 ] || { echo "rollback: --release needs a 12-char hex release name" >&2; exit 2; }
    target_release=$2
    shift
    ;;
  *)
    echo "usage: rollback.sh [--dry-run] [--release <12-hex> | --to-v02]" >&2
    exit 2
    ;;
  esac
  shift
done

if [ "$to_v02" = 1 ] && [ -n "$target_release" ]; then
  echo "rollback: --to-v02 and --release cannot be combined" >&2
  exit 2
fi
if [ -n "$target_release" ] && ! [[ "$target_release" =~ ^[0-9a-f]{12}$ ]]; then
  echo "rollback: --release must be a 12-char lowercase hex commit prefix" >&2
  exit 2
fi

values=${POL_VALUES:-$HOME/.config/pol/zuchiangmai.com.env}

die() {
  echo "rollback: $*" >&2
  exit 1
}

[ -f "$values" ] || die "no values file at $values"
value() {
  local line
  line=$(grep -E "^$1=" "$values" | tail -n 1 || true)
  line=${line#*=}
  line=${line%\"}
  echo "${line#\"}"
}
HOST=$(value PROD_SSH_HOST)
DID_DIRECTORY=$(value DID_DIRECTORY)
V02_UNITS=$(value V02_UNITS)
# The public address checked last; production leaves SITE out (deploy.sh says why).
SITE=$(value SITE)
SITE=${SITE:-https://zuchiangmai.com}
[[ "$SITE" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "SITE must be an origin (scheme, host, port)"
HANDLES=$(value HANDLES)
[ -z "$HANDLES" ] || [ "$HANDLES" = on ] || [ "$HANDLES" = off ] || die "HANDLES is on, off or empty"
HANDLE_DOMAIN=
if [ "$HANDLES" = on ]; then
  HANDLE_DOMAIN=${SITE#*://}
  HANDLE_DOMAIN=${HANDLE_DOMAIN%%:*}
fi
[[ "$HOST" =~ ^[A-Za-z0-9@._-]+$ ]] || die "PROD_SSH_HOST is missing or not a plain SSH destination"
[[ "$DID_DIRECTORY" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "DID_DIRECTORY must be the directory's https origin"
if [ "$to_v02" = 1 ]; then
  [[ "$V02_UNITS" =~ ^[A-Za-z0-9@._-]+(\ [A-Za-z0-9@._-]+)*$ ]] || die "--to-v02 needs V02_UNITS"
fi

remote_lock_dir=${POL_REMOTE_LOCK_DIR:-/srv/pol-releases/.deploy.lock}
remote_lock_ttl=${POL_REMOTE_LOCK_TTL:-1800}
[[ "$remote_lock_ttl" =~ ^[1-9][0-9]*$ ]] || die "POL_REMOTE_LOCK_TTL must be a positive integer"
remote_lock_owned=0
remote_lock_inherited=0
host_tag=$(hostname -s 2>/dev/null || echo local)
host_tag=${host_tag//[^A-Za-z0-9._-]/_}
user_tag=${GITHUB_ACTOR:-${USER:-operator}}
user_tag=${user_tag//[^A-Za-z0-9._-]/_}
if [ -n "${GITHUB_RUN_ID:-}" ]; then
  remote_lock_actor="gha:${user_tag}:run-${GITHUB_RUN_ID}"
else
  remote_lock_actor="${user_tag}@${host_tag}:pid-$$"
fi
if [ "$to_v02" = 1 ]; then
  remote_lock_action="rollback:v02"
elif [ -n "$target_release" ]; then
  remote_lock_action="rollback:$target_release"
else
  remote_lock_action="rollback:previous"
fi
if [ -n "${POL_REMOTE_LOCK_TOKEN:-}" ]; then
  remote_lock_token=$POL_REMOTE_LOCK_TOKEN
  remote_lock_inherited=1
else
  remote_lock_token="${host_tag}-$$-$(date -u +%s)-${RANDOM}${RANDOM}"
fi

remote_env=(
  "DID_DIRECTORY=$(printf %q "$DID_DIRECTORY")"
  "HANDLE_DOMAIN=$(printf %q "$HANDLE_DOMAIN")"
  "V02_UNITS=$(printf %q "$V02_UNITS")"
  "TARGET_RELEASE=$(printf %q "$target_release")"
  "LOCK_DIR=$(printf %q "$remote_lock_dir")"
  "LOCK_TOKEN=$(printf %q "$remote_lock_token")"
  "LOCK_ACTION=$(printf %q "$remote_lock_action")"
  "LOCK_ACTOR=$(printf %q "$remote_lock_actor")"
  "LOCK_TTL=$(printf %q "$remote_lock_ttl")"
  "LOCK_INHERITED=$remote_lock_inherited"
)
ssh_opts=(-o ControlMaster=no -o ControlPath=none)
ssh_cmd="ssh -o ControlMaster=no -o ControlPath=none"

# Remote deploy lock shared with deploy.sh at /srv/pol-releases/.deploy.lock.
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
}'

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
  [ "$remote_lock_inherited" = 1 ] || remote_lock_owned=1
}

release_remote_lock() {
  local script
  script="$remote_lock_lib"'
remote_lock_release'
  if [ "$dry" = 1 ]; then
    printf '\n# --- on the machine: release remote deploy lock\n%s %q env %s bash -s <<'\''REMOTE'\''\nset -euo pipefail\n%s\nREMOTE\n' \
      "$ssh_cmd" "$HOST" "${remote_env[*]}" "$script"
    return 0
  fi
  ssh "${ssh_opts[@]}" -o ConnectTimeout=10 "$HOST" env \
    "LOCK_DIR=$(printf %q "$remote_lock_dir")" \
    "LOCK_TOKEN=$(printf %q "$remote_lock_token")" \
    bash -s <<<"set -euo pipefail
$script"
  remote_lock_owned=0
}

cleanup_remote_lock() {
  if [ "$dry" = 0 ] && [ "$remote_lock_owned" = 1 ]; then
    release_remote_lock || true
  fi
}
trap 'exit 130' INT
trap 'exit 143' TERM
trap cleanup_remote_lock EXIT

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

acquire_remote_lock

if [ "$to_v02" = 1 ]; then
  on_machine "back to V0.2" <<'REMOTE'
# sudo: a drop-in of V0.2's units (site.service.d/50-garden-prepared.conf) is readable by root only, and an unreadable
# drop-in makes `systemctl cat` fail for the whole unit.
for unit in $V02_UNITS; do sudo systemctl cat "$unit" >/dev/null || { echo "no unit $unit" >&2; exit 1; }; done
# pol off port 8000. Its files, its release directories and /srv/pol-data
# stay; the nginx site is only unlinked (it stays in sites-available).
sudo systemctl disable --now --quiet pol
# Its relay holds 127.0.0.1:3340, where V0.2's iroh-relay.service listens.
if sudo systemctl cat pol-iroh-relay >/dev/null 2>&1; then sudo systemctl disable --now --quiet pol-iroh-relay; fi
sudo rm -f /etc/nginx/sites-enabled/pol /etc/nginx/sites-enabled/pol-handles
sudo nginx -t
sudo systemctl reload nginx
# V0.2 on port 8000 again, on its own data, as it was at the switch.
for unit in $V02_UNITS; do sudo systemctl enable --now --quiet "$unit"; done
for _ in $(seq 1 120); do curl -fsS -o /dev/null http://127.0.0.1:8000/ 2>/dev/null && break; sleep 1; done
curl -fsS -o /dev/null -w "V0.2 page %{http_code}\n" http://127.0.0.1:8000/
curl -fsS -o /dev/null -w "V0.2 /_node %{http_code}\n" http://127.0.0.1:8000/_node
REMOTE
else
  what="back to the previous release"
  [ -n "$target_release" ] && what="switch to kept release $target_release"
  on_machine "$what" <<'REMOTE'
current=$(readlink -e /srv/pol 2>/dev/null || true)
if [ -n "$TARGET_RELEASE" ]; then
  target=$(readlink -e "/srv/pol-releases/$TARGET_RELEASE" 2>/dev/null || true)
  [ -n "$target" ] && [ -d "$target" ] || { echo "no kept release at /srv/pol-releases/$TARGET_RELEASE" >&2; exit 1; }
  [ -f "$target/.complete" ] || { [ -f "$target/deploy/zuchiangmai.com/layer.rendered.json" ] && [ -f "$target/site/index.html" ] && [ -d "$target/node_modules" ]; } || {
    echo "kept release at /srv/pol-releases/$TARGET_RELEASE is incomplete" >&2
    exit 1
  }
else
  target=$(readlink -e /srv/pol-previous 2>/dev/null || true)
  [ -n "$target" ] && [ -d "$target" ] || { echo "no previous release (/srv/pol-previous)" >&2; exit 1; }
fi
[ "$target" != "$current" ] || { echo "the target release ($target) is already live" >&2; exit 1; }
echo "from $current to $target"
# One symlink, made beside and renamed over /srv/pol.
sudo ln -sfn "$target" /srv/pol.new
sudo mv -Tf /srv/pol.new /srv/pol
# The release rolled back from becomes the previous one: running this again goes forward.
if [ -n "$current" ]; then sudo ln -sfn "$current" /srv/pol-previous; fi
sudo cp /srv/pol/deploy/zuchiangmai.com/pol.service /etc/systemd/system/pol.service
# The iroh relay as that release has it; a release from before it had none.
relay=/srv/pol/deploy/zuchiangmai.com/pol-iroh-relay.service
if [ -f "$relay" ]; then sudo cp "$relay" /etc/systemd/system/pol-iroh-relay.service; fi
backup_svc=/srv/pol/deploy/zuchiangmai.com/pol-backup.service
backup_timer=/srv/pol/deploy/zuchiangmai.com/pol-backup.timer
if [ -f "$backup_svc" ]; then sudo cp "$backup_svc" /etc/systemd/system/pol-backup.service; fi
if [ -f "$backup_timer" ]; then sudo cp "$backup_timer" /etc/systemd/system/pol-backup.timer; fi
sudo systemctl daemon-reload
sudo systemctl restart pol
if [ -f "$backup_timer" ]; then
  sudo systemctl enable --now --quiet pol-backup.timer
fi
if [ -f "$relay" ]; then
  sudo systemctl enable --quiet pol-iroh-relay
  sudo systemctl restart pol-iroh-relay
elif sudo systemctl cat pol-iroh-relay >/dev/null 2>&1; then
  sudo systemctl disable --now --quiet pol-iroh-relay
fi
limits=/srv/pol/deploy/zuchiangmai.com/limits.conf
if [ -f "$limits" ]; then sudo cp "$limits" /etc/nginx/conf.d/pol-limits.conf; fi
nginx_site=/srv/pol/deploy/zuchiangmai.com/nginx.conf
if [ -f "$nginx_site" ]; then
  sudo cp "$nginx_site" /etc/nginx/sites-available/pol
  sudo ln -sfn /etc/nginx/sites-available/pol /etc/nginx/sites-enabled/pol
fi
handles_conf=/srv/pol/deploy/zuchiangmai.com/handles.conf
if [ -n "$HANDLE_DOMAIN" ] && [ -f "$handles_conf" ]; then
  sed -e "s/__DOMAIN_RE__/$(printf %s "$HANDLE_DOMAIN" | sed 's/\./\\\\./g')/g" -e "s/__DOMAIN__/$HANDLE_DOMAIN/g" \
    "$handles_conf" | sudo tee /etc/nginx/sites-available/pol-handles >/dev/null
  sudo ln -sfn /etc/nginx/sites-available/pol-handles /etc/nginx/sites-enabled/pol-handles
else
  sudo rm -f /etc/nginx/sites-enabled/pol-handles
fi
sudo nginx -t
sudo systemctl reload nginx
wait_host 4100 pol 900
cd /srv/pol
# Not --head: the release rolled back to may be from before the host filled the page's head (zumind 0173).
node scripts/release-smoke.ts check http://127.0.0.1:8000 --directory "$DID_DIRECTORY" --headers
REMOTE
fi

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
  release_remote_lock
  echo
  echo "dry run: nothing was sent to the machine"
  exit 0
fi
check_public "page" "$SITE/" || die "$SITE/ does not answer"
echo "== rolled back; verify https://zuchiangmai.com/version.json and node scripts/release-smoke.ts head https://zuchiangmai.com"
