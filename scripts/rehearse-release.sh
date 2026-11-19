#!/usr/bin/env bash
# Rehearses the production release of pol (deploy/zuchiangmai.com) on this
# machine, with no network beyond 127.0.0.1:
#   1. builds the release once: the workshop's apps and the page;
#   2. renders the production layer with throwaway values (a local did:zu
#      directory, a fresh coordinator) and checks that a layer with a
#      placeholder left is refused;
#   3. starts the host from the production layer (profile host) in a temp
#      directory, makes the city once (--create-city, as the first release
#      does), serves the page, and runs the smoke check with --write: the
#      page, zu-svc, the city's DID document, an identity made, a record
#      written and read back, the listed coordinator admitted and appointed;
#   4. restarts the host the way production runs it (no --create-city) and
#      checks again, read-only, as a later release would be checked;
#   5. runs the side-port check of deploy.sh: a second host on a copy of the
#      data, on other ports, read-only;
#   6. rehearses backup.sh on a throwaway "V0.2 data directory": copy,
#      manifest, check against the source, restore into an empty directory;
#   7. stops everything and removes what it made.
#
# Ports are found free on 127.0.0.1, outside 4100-4113, 5173-5190 and
# 8970-8981 (other work on this machine uses those).
#
# Run: scripts/rehearse-release.sh
set -euo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
deploy="$root/deploy/zuchiangmai.com"
node_bin=$(command -v node)
vite="$root/node_modules/vite/bin/vite.js"

step() { printf '\n== %s\n' "$*"; }
die() {
  echo "rehearsal: $*" >&2
  exit 1
}

if [ -n "$(git -C "$root" status --porcelain --untracked-files=no)" ]; then
  echo "rehearsal: note: the tree has uncommitted changes; they are rehearsed too, but deploy.sh would refuse them"
fi

tmp=$(mktemp -d "${TMPDIR:-/tmp}/pol-rehearsal.XXXXXX")
pids=()
# Generated build outputs in the tree (both ignored by git). Whichever this
# run creates, it removes again; ones that were there are left as they were.
generated=("$root/market/dist" "$root/apps/web/public/market")
created=()
for path in "${generated[@]}"; do
  [ -e "$path" ] || created+=("$path")
done
ignored_before=$(git -C "$root" status --porcelain --ignored | grep '^!!' || true)

cleanup() {
  local status=$?
  for pid in "${pids[@]+"${pids[@]}"}"; do
    kill "$pid" 2>/dev/null || true
  done
  for pid in "${pids[@]+"${pids[@]}"}"; do
    wait "$pid" 2>/dev/null || true
  done
  # The rehearsal's temp directory: its build, its throwaway keys and data,
  # and a backup that backup.sh made read-only (hence the chmod first).
  chmod -R u+w "$tmp" 2>/dev/null || true
  rm -rf "$tmp"
  for path in "${created[@]+"${created[@]}"}"; do
    rm -rf "$path"
  done
  local ignored_after
  ignored_after=$(git -C "$root" status --porcelain --ignored | grep '^!!' || true)
  if [ "$ignored_before" != "$ignored_after" ]; then
    echo "rehearsal: files left in the tree:" >&2
    diff <(echo "$ignored_before") <(echo "$ignored_after") >&2 || true
    status=1
  fi
  if [ "$status" -eq 0 ]; then
    printf '\nrehearsal passed; nothing left behind\n'
  else
    printf '\nrehearsal FAILED (exit %s); logs were in %s, now removed\n' "$status" "$tmp" >&2
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# A free port on 127.0.0.1 outside the ranges other work uses, not one already picked.
picked=" "
free_port() {
  local port
  for _ in $(seq 1 50); do
    port=$("$node_bin" -e '
      const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });')
    if { [ "$port" -ge 4100 ] && [ "$port" -le 4113 ]; } || { [ "$port" -ge 5173 ] && [ "$port" -le 5190 ]; } ||
      { [ "$port" -ge 8970 ] && [ "$port" -le 8981 ]; } || [[ "$picked" == *" $port "* ]]; then
      continue
    fi
    picked="$picked$port "
    echo "$port"
    return 0
  done
  die "no free port found"
}

# Waits until a URL answers 200, or the process behind it has died.
wait_for() {
  local url=$1 pid=$2 log=$3
  for _ in $(seq 1 150); do
    if curl -fsS -o /dev/null --max-time 2 "$url" 2>/dev/null; then return 0; fi
    kill -0 "$pid" 2>/dev/null || {
      cat "$log" >&2
      die "the process for $url stopped"
    }
    sleep 0.2
  done
  cat "$log" >&2
  die "$url did not answer within 30 s"
}

# Starts a host from a rendered layer; prints its PID.
start_host() {
  local layer=$1 log=$2
  (cd "$root" && exec "$node_bin" apps/cli/src/main.ts --profile host --patch "$layer") >"$log" 2>&1 &
  echo $!
}

# Serves the built page on a port, passing /.well-known/ to a host (the
# Vite config's proxy, which `vite preview` uses too); prints its PID.
start_page() {
  local port=$1 host_port=$2 log=$3
  (cd "$root" && POL_HOST="http://127.0.0.1:$host_port" exec "$node_bin" "$vite" preview apps/web \
    --outDir "$tmp/site" --host 127.0.0.1 --port "$port" --strictPort) >"$log" 2>&1 &
  echo $!
}

stop() {
  kill "$1" 2>/dev/null || true
  wait "$1" 2>/dev/null || true
}

host_port=$(free_port)
dir_port=$(free_port)
page_port=$(free_port)
side_host_port=$(free_port)
side_page_port=$(free_port)
directory="http://127.0.0.1:$dir_port"
page="http://127.0.0.1:$page_port"
echo "rehearsal: in $tmp; host :$host_port, directory :$dir_port, page :$page_port, side :$side_host_port/:$side_page_port"

step "1. build once"
(cd "$root" && npm run --silent build:market)
(cd "$root" && VITE_DIRECTORY="$directory" "$node_bin" "$vite" build apps/web --outDir "$tmp/site" --emptyOutDir --logLevel warn)
[ -f "$tmp/site/index.html" ] && [ -f "$tmp/site/sw.js" ] && [ -f "$tmp/site/precache.json" ] || die "the build has no page, worker or list"
echo "built: $(find "$tmp/site" -type f | wc -l | tr -d ' ') files"

step "2. the production layer, with throwaway values"
coordinator=$(cd "$root" && "$node_bin" scripts/release-smoke.ts identity "$tmp/coordinator.json")
cat >"$tmp/values.env" <<EOF
# Throwaway values for the rehearsal; the operator's real ones live outside the repository.
DID_DIRECTORY=$directory
CITY_NAME=rehearsal
FIRST_COORDINATOR_DID=$coordinator
EOF
: >"$tmp/empty.env"
if (cd "$root" && "$node_bin" scripts/render-layer.ts "$deploy/layer.json" "$tmp/empty.env" >/dev/null 2>&1); then
  die "a layer with its placeholders left was not refused"
fi
echo "ok   a layer with a placeholder left is refused"
if (cd "$root" && "$node_bin" scripts/render-layer.ts "$deploy/layer.json" "$tmp/values.env" >/dev/null 2>&1); then
  die "a directory on plain HTTP was accepted for production"
fi
echo "ok   a directory that is not https is refused for production"
render() {
  (cd "$root" && "$node_bin" scripts/render-layer.ts "$deploy/layer.json" "$tmp/values.env" --local "$@")
}
mkdir -m 0700 "$tmp/data"
render --create-city --port "$host_port" --data "$tmp/data" --origin "$page" --devdir "$dir_port" >"$tmp/layer.create.json"
render --port "$host_port" --data "$tmp/data" --origin "$page" --devdir "$dir_port" >"$tmp/layer.json"
echo "ok   rendered: coordinator $coordinator"

step "3. first start: the city is made; smoke check with an identity and a record"
host_pid=$(start_host "$tmp/layer.create.json" "$tmp/host.log")
pids+=("$host_pid")
wait_for "http://127.0.0.1:$host_port/.well-known/zu-svc" "$host_pid" "$tmp/host.log"
page_pid=$(start_page "$page_port" "$host_port" "$tmp/page.log")
pids+=("$page_pid")
wait_for "$page/" "$page_pid" "$tmp/page.log"
[ -f "$tmp/data/city.json" ] || die "the city's keys were not made"
(cd "$root" && "$node_bin" scripts/release-smoke.ts check "$page" --directory "$directory" --write "$tmp/coordinator.json")

step "4. restart as production runs it: the same city, nothing signed twice"
stop "$host_pid"
host_pid=$(start_host "$tmp/layer.json" "$tmp/host2.log")
pids+=("$host_pid")
wait_for "http://127.0.0.1:$host_port/.well-known/zu-svc" "$host_pid" "$tmp/host2.log"
(cd "$root" && "$node_bin" scripts/release-smoke.ts check "$page" --directory "$directory" --appointed "$coordinator")

step "5. the side-port check: a second host on a copy of the data"
# deploy.sh checks a new release this way: on a copy, so the live data is not touched.
cp -a "$tmp/data" "$tmp/data-copy"
# No directory of its own: it uses the one running, as production uses the real one.
render --port "$side_host_port" --data "$tmp/data-copy" --origin "http://127.0.0.1:$side_page_port" >"$tmp/layer.side.json"
side_pid=$(start_host "$tmp/layer.side.json" "$tmp/side.log")
pids+=("$side_pid")
wait_for "http://127.0.0.1:$side_host_port/.well-known/zu-svc" "$side_pid" "$tmp/side.log"
side_page_pid=$(start_page "$side_page_port" "$side_host_port" "$tmp/side-page.log")
pids+=("$side_page_pid")
wait_for "http://127.0.0.1:$side_page_port/" "$side_page_pid" "$tmp/side-page.log"
(cd "$root" && "$node_bin" scripts/release-smoke.ts check "http://127.0.0.1:$side_page_port" --directory "$directory" --appointed "$coordinator")
stop "$side_pid"
stop "$side_page_pid"

step "6. backup of a V0.2 data directory"
mkdir -p "$tmp/v02/did" "$tmp/v02/sites/0123456789abcdef"
printf 'throwaway\n' >"$tmp/v02/did/witness.key"
printf '{"tag":"x"}\n' >"$tmp/v02/hub.jsonl"
printf 'file with a space\n' >"$tmp/v02/sites/0123456789abcdef/a b.json"
before=$(cd "$tmp/v02" && find . -type f -exec ls -l {} + | sort)
backup=$(bash "$deploy/backup.sh" "$tmp/v02" "$tmp/backups" | tail -n 1)
bash "$deploy/backup.sh" --verify "$backup" "$tmp/v02"
bash "$deploy/backup.sh" --restore-to "$backup" "$tmp/restored"
[ "$before" = "$(cd "$tmp/v02" && find . -type f -exec ls -l {} + | sort)" ] || die "backup.sh changed the source"
echo "ok   the source is as it was"

step "7. stop"
stop "$page_pid"
stop "$host_pid"
