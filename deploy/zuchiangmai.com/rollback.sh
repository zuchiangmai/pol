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
[[ "$HOST" =~ ^[A-Za-z0-9@._-]+$ ]] || die "PROD_SSH_HOST is missing or not a plain SSH destination"
[[ "$DID_DIRECTORY" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "DID_DIRECTORY must be the directory's https origin"
if [ "$to_v02" = 1 ]; then
  [[ "$V02_UNITS" =~ ^[A-Za-z0-9@._-]+(\ [A-Za-z0-9@._-]+)*$ ]] || die "--to-v02 needs V02_UNITS"
fi

remote_env=(
  "DID_DIRECTORY=$(printf %q "$DID_DIRECTORY")"
  "V02_UNITS=$(printf %q "$V02_UNITS")"
  "TARGET_RELEASE=$(printf %q "$target_release")"
)
ssh_opts=(-o ControlMaster=no -o ControlPath=none)
ssh_cmd="ssh -o ControlMaster=no -o ControlPath=none"

on_machine() {
  local what=$1 script
  script=$(cat)
  if [ "$dry" = 1 ]; then
    printf '\n# --- on the machine: %s\n%s %q env %s bash -s <<'\''REMOTE'\''\nset -euo pipefail\n%s\nREMOTE\n' \
      "$what" "$ssh_cmd" "$HOST" "${remote_env[*]}" "$script"
    return 0
  fi
  echo "== on the machine: $what"
  ssh "${ssh_opts[@]}" "$HOST" env "${remote_env[@]}" bash -s <<<"set -euo pipefail
$script"
}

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
sudo systemctl daemon-reload
sudo systemctl restart pol
if [ -f "$relay" ]; then
  sudo systemctl enable --quiet pol-iroh-relay
  sudo systemctl restart pol-iroh-relay
elif sudo systemctl cat pol-iroh-relay >/dev/null 2>&1; then
  sudo systemctl disable --now --quiet pol-iroh-relay
fi
sudo nginx -t
sudo systemctl reload nginx
for _ in $(seq 1 60); do curl -fsS -o /dev/null http://127.0.0.1:4100/.well-known/zu-svc 2>/dev/null && break; sleep 1; done
cd /srv/pol
# Not --head: the release rolled back to may be from before the host filled the page's head (zumind 0173).
node scripts/release-smoke.ts check http://127.0.0.1:8000 --directory "$DID_DIRECTORY" --headers
REMOTE
fi

if [ "$dry" = 1 ]; then
  echo
  echo "dry run: nothing was sent to the machine"
  exit 0
fi
curl -fsS -o /dev/null -w "page %{http_code}\n" "$SITE/" || die "$SITE/ does not answer"
echo "== rolled back; verify https://zuchiangmai.com/version.json and node scripts/release-smoke.ts head https://zuchiangmai.com"
