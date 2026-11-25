#!/usr/bin/env bash
# Rehearses a deploy of the preview (deploy/polis.exe.xyz) on this machine,
# with the real build and the real runtime dependencies, and no network beyond
# 127.0.0.1 and the npm registry:
#   1. build.sh makes the release of HEAD, with ssh, scp and rsync replaced by
#      stand-ins that fail: the build half reaches no machine;
#   2. the archive is unpacked the way it is shipped, into
#      srv/pol-releases/.incoming/<commit> of a throwaway directory that stands
#      for the machine (POL_MACHINE_ROOT);
#   3. install.sh, the copy inside the release, installs and activates it:
#      `npm ci --omit=dev` for real, and sudo, systemctl, nginx and curl stood
#      in for (scripts/preview-machine/);
#   4. a host is started from the live release, on that release's own
#      dependencies, and answers;
#   5. the same release is shipped and deployed again: nothing is installed
#      twice, and the same release is live;
#   5b. with a df that says 411 MB are free, a deploy stops before it installs
#      or switches anything (every other step asks the real df of this disk);
#   5c. with six older releases put beside it, a deploy leaves five;
#   6. everything is stopped and removed.
#
# What install and activation do in the other cases (an older release, an
# install that stops midway, releases made before the split) is in
# scripts/preview-deploy.test.ts, which `npm run verify` runs.
#
# HEAD is what is rehearsed, as it is what is deployed: build.sh refuses a
# tree with uncommitted changes. Ports are found free on 127.0.0.1, outside
# 4100-4113, 5173-5190 and 8970-8981 (other work on this machine uses those).
#
# Run: scripts/rehearse-preview-deploy.sh
set -euo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
preview="$root/deploy/polis.exe.xyz"
node_bin=$(command -v node)
curl_bin=$(command -v curl)

step() { printf '\n== %s\n' "$*"; }
die() {
  echo "rehearsal: $*" >&2
  exit 1
}

tmp=$(mktemp -d "${TMPDIR:-/tmp}/pol-preview-rehearsal.XXXXXX")
tmp=$(cd "$tmp" && pwd -P)
machine="$tmp/machine"
pids=()
# Generated build outputs in the tree (both ignored by git). Whichever this
# run creates, it removes again; ones that were there are left as they were.
generated=("$root/market/dist" "$root/apps/web/public/market")
created=()
for path in "${generated[@]}"; do
  [ -e "$path" ] || created+=("$path")
done

cleanup() {
  local status=$?
  for pid in "${pids[@]+"${pids[@]}"}"; do
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  # The stand-in for the city's data was closed (step 3 on); open it so it can go.
  chmod -R u+rwx "$tmp" 2>/dev/null || true
  rm -rf "$tmp"
  for path in "${created[@]+"${created[@]}"}"; do
    rm -rf "$path"
  done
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

# The stand-ins come first on the PATH from here on; what they note is in asked.log.
export PATH="$root/scripts/preview-machine:$PATH"
export POL_MACHINE_ROOT="$machine"
export POL_STAND_IN_LOG="$tmp/asked.log"
export POL_STAND_IN_NODE="$node_bin"
POL_STAND_IN_NODE_VERSION=$(sed -n 's/^NODE_VERSION=//p' "$preview/install.sh")
POL_STAND_IN_IROH_VERSION=$(sed -n 's/^IROH_VERSION=//p' "$preview/install.sh")
export POL_STAND_IN_NODE_VERSION POL_STAND_IN_IROH_VERSION
: >"$POL_STAND_IN_LOG"
[ "$(command -v sudo)" = "$root/scripts/preview-machine/sudo" ] || die "the stand-in for sudo is not the one on the PATH"

releases="$machine/srv/pol-releases"
mkdir -p "$releases" "$machine/usr/local/bin" "$machine/etc/nginx/sites-available" "$machine/etc/nginx/sites-enabled" \
  "$machine/etc/systemd/system" "$machine/srv/pol-data"
cp "$root/scripts/preview-machine/iroh-relay" "$machine/usr/local/bin/iroh-relay"
# The city's data, closed: a step that reads it fails.
echo '{"the city keys":"not for a deploy"}' >"$machine/srv/pol-data/city.json"
chmod 000 "$machine/srv/pol-data"

step "1. build: the release of HEAD, reaching no machine"
"$preview/build.sh" "$tmp/out"
sha=$(git -C "$root" rev-parse HEAD)
archive="$tmp/out/pol-$sha.tar.gz"
[ -f "$archive" ] || die "build.sh made no $archive"
tar -tzf "$archive" >"$tmp/archive.list"
for file in package.json package-lock.json apps/cli/src/main.ts deploy/polis.exe.xyz/install.sh deploy/polis.exe.xyz/nginx.conf \
  site/index.html site/sw.js site/precache.json site/version.json; do
  grep -qxF "./$file" "$tmp/archive.list" || die "the release has no $file"
done
if grep -qE '(^|/)(node_modules|\.git)/|/\._' "$tmp/archive.list"; then
  die "the release holds what is not the commit's tree or the page: $(grep -E '(^|/)(node_modules|\.git)/|/\._' "$tmp/archive.list" | head -n 3)"
fi
# The page in the release says which commit it is (scripts/version.ts): the one the archive is named by.
stamp=$(tar -xzOf "$archive" ./site/version.json)
case "$stamp" in
*"\"commit\":\"$sha\""*"\"dirty\":false"*) ;;
*) die "site/version.json does not say $sha, built clean: $stamp" ;;
esac
echo "ok   $(basename "$archive"): $(wc -l <"$tmp/archive.list" | tr -d ' ') entries, $(du -h "$archive" | cut -f1 | tr -d ' ')"

ship() {
  rm -rf "$releases/.incoming/$sha"
  mkdir -p "$releases/.incoming/$sha"
  tar -xzf "$archive" -C "$releases/.incoming/$sha"
}

step "2. shipped: unpacked into srv/pol-releases/.incoming/$sha"
ship

step "3. install.sh deploy, from inside the shipped release"
bash "$releases/.incoming/$sha/deploy/polis.exe.xyz/install.sh" deploy "$releases/.incoming/$sha"
release="$releases/$sha"
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$release" ] || die "srv/pol does not point at $release"
[ ! -e "$releases/.incoming/$sha" ] || die "the shipped release is still in .incoming"
[ -d "$release/node_modules" ] || die "the release has no dependencies of its own"
cmp -s "$preview/nginx.conf" "$machine/etc/nginx/sites-enabled/pol" || die "nginx does not have the release's file"
cmp -s "$preview/pol.service" "$machine/etc/systemd/system/pol.service" || die "systemd does not have the release's unit"
grep -qxF "npm ci --omit=dev --no-audit --no-fund" "$POL_STAND_IN_LOG" && die "npm was stood in for; the rehearsal runs the real one"
grep -qxF "systemctl restart pol" "$POL_STAND_IN_LOG" || die "the host was not restarted"
grep -qxF "systemctl restart pol-iroh-relay" "$POL_STAND_IN_LOG" || die "the relay was not restarted"
echo "ok   live: $release, $(du -sh "$release/node_modules" | cut -f1 | tr -d ' ') of dependencies"

step "4. a host from the live release, on its own dependencies"
host_port=$(free_port)
dir_port=$(free_port)
mkdir -m 0700 "$tmp/data"
# The development profile, as pol.service starts it, with the rehearsal's ports
# and a temp data directory in place of the preview's layer (which names the
# shared test directory and /srv/pol-data).
cat >"$tmp/layer.json" <<EOF
{
  "source": "preview rehearsal",
  "patches": [
    { "op": "config", "id": "http", "config": { "port": $host_port, "hostname": "127.0.0.1", "origins": [] } },
    { "op": "config", "id": "devdir", "config": { "port": $dir_port, "hostname": "127.0.0.1", "file": "$tmp/data/directory.jsonl" } },
    { "op": "config", "id": "did", "config": { "data": "$tmp/data", "directory": "http://127.0.0.1:$dir_port", "dev": true } },
    { "op": "config", "id": "records", "config": { "data": "$tmp/data" } },
    {
      "op": "config",
      "id": "cities",
      "config": { "keyFile": "$tmp/data/city.json", "create": true, "endpoint": "http://127.0.0.1:$host_port", "admit": "open" }
    }
  ]
}
EOF
(cd "$machine/srv/pol" && exec "$node_bin" apps/cli/src/main.ts --profile dev --patch "$tmp/layer.json") >"$tmp/host.log" 2>&1 &
host_pid=$!
pids+=("$host_pid")
answered=0
for _ in $(seq 1 150); do
  if "$curl_bin" -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$host_port/.well-known/zu-svc" 2>/dev/null; then
    answered=1
    break
  fi
  kill -0 "$host_pid" 2>/dev/null || break
  /bin/sleep 0.2
done
if [ "$answered" != 1 ]; then
  cat "$tmp/host.log" >&2
  die "the host did not start from the live release"
fi
echo "ok   zu-svc answers on :$host_port from $(cd "$machine/srv/pol" && pwd -P)"
kill "$host_pid" 2>/dev/null || true
wait "$host_pid" 2>/dev/null || true

step "5. the same release, shipped and deployed again"
: >"$POL_STAND_IN_LOG"
touch "$release/node_modules/.kept"
ship
bash "$releases/.incoming/$sha/deploy/polis.exe.xyz/install.sh" deploy "$releases/.incoming/$sha"
[ -f "$release/node_modules/.kept" ] || die "the release was installed a second time"
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$release" ] || die "srv/pol does not point at $release"
[ ! -e "$machine/srv/pol-previous" ] || die "the live release became its own previous one"
echo "ok   kept as it was, and live"

step "5b. too little room on the disk"
mkdir "$tmp/little"
cat >"$tmp/little/df" <<'DF'
#!/usr/bin/env bash
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/vda1 25624756 25202880 421876 99% /"
DF
chmod +x "$tmp/little/df"
ship
if PATH="$tmp/little:$PATH" bash "$releases/.incoming/$sha/deploy/polis.exe.xyz/install.sh" deploy "$releases/.incoming/$sha" >"$tmp/little.log" 2>&1; then
  die "a deploy went through with 411 MB free"
fi
grep -qF "411 MB free, 1024 MB needed" "$tmp/little.log" || {
  cat "$tmp/little.log" >&2
  die "the deploy that stopped does not say how much is free and how much is needed"
}
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$release" ] || die "srv/pol does not point at $release"
[ ! -e "$releases/.incoming/$sha" ] || die "what was shipped stayed on a disk short of room"
echo "ok   stopped: $(tail -n 1 "$tmp/little.log")"

step "5c. six older releases beside it"
# As the deploy.sh before the split left them: short names, and nothing written down of when they were live.
for n in 1 2 3 4 5 6; do
  mkdir "$releases/0ld000$n"
  touch -t "2026010${n}0000" "$releases/0ld000$n"
done
ship
bash "$releases/.incoming/$sha/deploy/polis.exe.xyz/install.sh" deploy "$releases/.incoming/$sha"
for gone in 0ld0001 0ld0002; do
  [ ! -e "$releases/$gone" ] || die "$gone, one of the two installed longest ago, was not removed"
done
for stays in 0ld0003 0ld0004 0ld0005 0ld0006 "$sha"; do
  [ -d "$releases/$stays" ] || die "$stays is not among the five that are kept"
done
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$release" ] || die "srv/pol does not point at $release"
[ ! -e "$releases/.removed" ] || die "a removed release is still on the disk"
echo "ok   five kept, the live one among them"

step "6. the city's data"
chmod 700 "$machine/srv/pol-data"
[ "$(ls -A "$machine/srv/pol-data")" = city.json ] || die "something was written into the data directory"
echo "ok   closed throughout, and as it was"
