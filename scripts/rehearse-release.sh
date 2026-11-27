#!/usr/bin/env bash
# Rehearses the production release of pol (deploy/zuchiangmai.com) on this
# machine, with no network beyond 127.0.0.1:
#   1. builds the release once: the workshop's apps and the page, stamped
#      with this tree's commit (version.json);
#   2. renders the production layer with throwaway values (a local did:zu
#      directory, a fresh coordinator) and checks that a layer with a
#      placeholder left is refused;
#   3. starts the host from the production layer (profile host) in a temp
#      directory, makes the city once (--create-city, as the first release
#      does), serves the page, and runs the smoke check with --write: the
#      page, zu-svc, the city's DID document, an identity made, a record
#      written and read back, the listed coordinator admitted and appointed;
#   4. restarts the host the way production runs it (no --create-city) and
#      checks again, read-only, as a later release would be checked, this
#      time with the commit expected (--commit): it passes for the commit
#      built, and fails for another;
#   4b. the import of V0.2's data (the `upgrade` row) from the production
#      layer, filled with the values of a tiny city V0.2's own code made
#      (packages/upgrade/test/fixtures/v02-city), on a copy of the data, as
#      deploy.sh --import-dry-run does: every record verifies and is archived,
#      the roster signed; started again, it signs nothing; the layer without
#      those values has the row off, and a half-filled set is refused; the
#      Social Layer row is off without SOLA_INTAKE, on with its intake when
#      it is "on", rendered with the intake off on a copy, and any other
#      value is refused;
#   5. runs the side-port check of deploy.sh: a second host on a copy of the
#      data, on other ports, read-only;
#   6. rehearses backup.sh on a throwaway "V0.2 data directory": copy,
#      manifest, check against the source, restore into an empty directory;
#   6b. rehearses the preview's daily backup (scripts/data-backup.ts) on the
#      data directory of the host that is running: a snapshot, checked
#      against the source; a second one, which stores nothing again; a
#      restore into an empty directory, and a host started on it that passes
#      the smoke check; a run that fails says so and exits non-zero;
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

# What the build's version document must say (step 1).
commit=$(git -C "$root" rev-parse HEAD)
dirty=false
started=$(date -u +%s)
if [ -n "$(git -C "$root" status --porcelain --untracked-files=no)" ]; then
  dirty=true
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
# The build's stamp (scripts/version.ts): the commit this tree is at, whether
# it had uncommitted changes, and a build time that is not before this run
# began; the worker's list does not name it, so no device keeps a copy.
[ -f "$tmp/site/version.json" ] || die "the build has no version document"
COMMIT="$commit" DIRTY="$dirty" STARTED="$started" "$node_bin" -e '
  const fs = require("fs"), site = process.argv[1];
  const fail = (why) => { console.error(`rehearsal: version.json: ${why}`); process.exit(1); };
  const v = JSON.parse(fs.readFileSync(`${site}/version.json`, "utf8"));
  if (v.commit !== process.env.COMMIT) fail(`says commit ${v.commit}, the tree is at ${process.env.COMMIT}`);
  if (v.dirty !== (process.env.DIRTY === "true")) fail(`says dirty ${v.dirty}, the tree: ${process.env.DIRTY}`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v.builtAt)) fail(`builtAt "${v.builtAt}" is not a time in UTC`);
  const built = Date.parse(v.builtAt) / 1000, started = Number(process.env.STARTED);
  if (!(built >= started && built <= Date.now() / 1000 + 1)) fail(`builtAt ${v.builtAt} is not within this run`);
  if (JSON.parse(fs.readFileSync(`${site}/precache.json`, "utf8")).includes("/version.json")) fail("precache.json lists it");
  console.log(`ok   version.json: ${v.commit}, built ${v.builtAt}, dirty ${v.dirty}; not in precache.json`);' "$tmp/site"

step "2. the production layer, with throwaway values"
coordinator=$(cd "$root" && "$node_bin" scripts/release-smoke.ts identity "$tmp/coordinator.json")
cat >"$tmp/values.env" <<EOF
# Throwaway values for the rehearsal; the operator's real ones live outside the repository.
DID_DIRECTORY=$directory
SITE=https://zuchiangmai.com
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
(cd "$root" && "$node_bin" scripts/release-smoke.ts check "$page" --directory "$directory" --appointed "$coordinator" --commit "$commit")
# The same check told to expect another commit fails, and says which commit the page is of.
wrong=0000000000000000000000000000000000000000
if said=$(cd "$root" && "$node_bin" scripts/release-smoke.ts check "$page" --directory "$directory" --commit "$wrong" 2>&1); then
  die "the smoke check passed with an expected commit the page was not built from"
fi
echo "$said" | grep -qF "FAIL $page/version.json: built from $commit, expected $wrong" ||
  die "the smoke check failed for a wrong expected commit, but not by saying so: $said"
echo "ok   a wrong expected commit fails the smoke check"

step "4b. the import of a tiny V0.2 city, on a copy of the data"
fixture="$root/packages/upgrade/test/fixtures/v02-city"
if grep -q '"upgrade"' "$tmp/layer.json"; then die "the layer without V02_ values turns the upgrade row on"; fi
echo "ok   without V02_ values the upgrade row stays off"
if grep -q '"sola"' "$tmp/layer.json"; then die "the layer without SOLA_INTAKE turns the Social Layer row on"; fi
{
  cat "$tmp/values.env"
  echo "SOLA_INTAKE=on"
} >"$tmp/values.sola.env"
sola_row() {
  (cd "$root" && "$node_bin" scripts/render-layer.ts "$deploy/layer.json" "$tmp/values.sola.env" --local "$@") |
    "$node_bin" -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const p = JSON.parse(s).patches.filter((x) => x.id === "sola");
      console.log(`${p.find((x) => x.op === "config")?.config?.auto}/${p.find((x) => x.op === "disabled")?.disabled}`);
    });'
}
[ "$(sola_row)" = "true/false" ] || die "SOLA_INTAKE=on does not turn the Social Layer row and its intake on"
[ "$(sola_row --data "$tmp/data")" = "false/false" ] || die "a copy (--data) is rendered with the intake on"
sed 's/^SOLA_INTAKE=on$/SOLA_INTAKE=yes/' "$tmp/values.sola.env" >"$tmp/values.sola-bad.env"
if (cd "$root" && "$node_bin" scripts/render-layer.ts "$deploy/layer.json" "$tmp/values.sola-bad.env" --local >/dev/null 2>&1); then
  die "a SOLA_INTAKE that is not on, off or empty was not refused"
fi
echo "ok   the Social Layer row: off without SOLA_INTAKE, on with its intake when it is on, never taking in on a copy"
mkdir -m 0700 "$tmp/v02-import"
cp -R "$fixture/KEEP" "$tmp/v02-import/KEEP"
cp "$fixture/roster.json" "$tmp/v02-import/roster.json"
v02_city=$("$node_bin" -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).city' "$fixture/roster.json")
cp "$tmp/values.env" "$tmp/values.import.env"
{
  echo "V02_IMPORT_KEEP=$tmp/v02-import/KEEP"
  echo "V02_CITY=$v02_city"
  echo "V02_ROSTER=$tmp/v02-import/roster.json"
} >>"$tmp/values.import.env"
{
  cat "$tmp/values.env"
  echo "V02_CITY=$v02_city"
} >"$tmp/values.half.env"
if (cd "$root" && "$node_bin" scripts/render-layer.ts "$deploy/layer.json" "$tmp/values.half.env" --local >/dev/null 2>&1); then
  die "a half-filled import was not refused"
fi
echo "ok   a half-filled import is refused"
{
  cat "$tmp/values.env"
  echo "V02_CITY_KEYS=$tmp/v02-import/keys.json"
} >"$tmp/values.keys-alone.env"
if (cd "$root" && "$node_bin" scripts/render-layer.ts "$deploy/layer.json" "$tmp/values.keys-alone.env" --local >/dev/null 2>&1); then
  die "V02_CITY_KEYS without the import was not refused"
fi
echo "ok   the city's V0.2 keys or login without the import are refused"
cp -a "$tmp/data" "$tmp/data-import"
(cd "$root" && "$node_bin" scripts/render-layer.ts "$deploy/layer.json" "$tmp/values.import.env" --local \
  --port "$side_host_port" --data "$tmp/data-import") >"$tmp/layer.import.json"
grep -q "$tmp/v02-import/KEEP" "$tmp/layer.import.json" || die "the import's layer does not name the V0.2 copy"
# Reads the import's report and checks it; $1 is "first" (all archived now) or "again" (nothing signed).
check_import() {
  local want=$1 report=""
  for _ in $(seq 1 150); do
    report=$(curl -fsS --max-time 2 "http://127.0.0.1:$side_host_port/.well-known/pol-upgrade/report" 2>/dev/null) && break
    kill -0 "$import_pid" 2>/dev/null || {
      cat "$tmp/import.log" >&2
      die "the import's host stopped"
    }
    sleep 0.2
  done
  [ -n "$report" ] || die "the import gave no report"
  REPORT="$report" WANT="$want" "$node_bin" -e '
    const r = JSON.parse(process.env.REPORT), want = process.env.WANT;
    const fail = (why) => { console.error(`rehearsal: the import: ${why}\n${JSON.stringify(r, null, 2)}`); process.exit(1); };
    if (r.refused.length !== 0) fail("records refused");
    if (r.archived.failed !== 0 || r.files.failed !== 0) fail("records or files not kept");
    if (!r.itemVerdicts || r.leftOut.undecided !== 0) fail("the roster has no verdicts on archive items");
    const left = Object.values(r.withheld).reduce((a, b) => a + b, 0);
    if (want === "first" && (r.archived.signed !== r.records - left || r.archived.same !== 0 || r.roster !== "signed")) fail("not all archived");
    if (want === "again" && (r.archived.signed !== 0 || r.archived.same !== r.records - left || r.roster !== "same")) fail("signed again");
    console.log(`ok   import (${want}): ${r.records} records, ${r.archived.signed} archived now, ${r.archived.same} already, ${left} withheld, items left out ${JSON.stringify(r.leftOut)}, roster ${r.roster}`);'
}
import_pid=$(start_host "$tmp/layer.import.json" "$tmp/import.log")
pids+=("$import_pid")
check_import first
stop "$import_pid"
import_pid=$(start_host "$tmp/layer.import.json" "$tmp/import2.log")
pids+=("$import_pid")
check_import again
stop "$import_pid"

step "5. the side-port check: a second host on a copy of the data"
# deploy.sh checks a new release this way: on a copy, so the live data is not touched; the databases taken with
# SQLite's backup, the blobs linked (scripts/data-backup.ts copy).
(cd "$root" && "$node_bin" --disable-warning=ExperimentalWarning scripts/data-backup.ts copy "$tmp/data" "$tmp/data-copy")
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

step "6b. snapshots of the running host's data, as the preview takes them daily"
data_backup() {
  (cd "$root" && "$node_bin" --disable-warning=ExperimentalWarning scripts/data-backup.ts "$@")
}
# What the host itself keeps, without SQLite's side files, which come and go as it reads.
data_files() {
  (cd "$tmp/data" && find . -type f ! -name '*.sqlite-wal' ! -name '*.sqlite-shm' -exec ls -l {} + | sort)
}
# The host of step 4 is running on $tmp/data and has its databases open, as on the machine.
kill -0 "$host_pid" 2>/dev/null || die "the host is not running"
before=$(data_files)
snapshot=$(data_backup run "$tmp/data" "$tmp/data-backups" | tail -n 1)
[ -d "$snapshot/data" ] || die "no snapshot was made"
data_backup verify "$snapshot" "$tmp/data"
[ -z "$(cd "$snapshot/data" && find . -type f \( -name '*.sqlite-wal' -o -name '*.sqlite-shm' \))" ] || die "the snapshot holds SQLite's side files"
[ "$(find "$snapshot/data" -type f -name '*.sqlite' | wc -l | tr -d ' ')" -ge 4 ] || die "the snapshot lacks the host's databases"
# Snapshots are named by the second.
sleep 1
second=$(data_backup run "$tmp/data" "$tmp/data-backups" | tail -n 1)
[ "$second" != "$snapshot" ] && [ -d "$second/data" ] || die "no second snapshot was made"
[ -z "$(find "$second/data" -type f -links 1)" ] || die "the second snapshot stored a file again that had not changed"
echo "ok   a second snapshot shares all $(find "$second/data" -type f | wc -l | tr -d ' ') files with the first"
grep -q '"ok": true' "$tmp/data-backups/last.json" || die "last.json does not say the run worked"
[ "$before" = "$(data_files)" ] || die "data-backup.ts changed the source"
echo "ok   the source is as it was"
data_backup restore "$second" "$tmp/data-restored"
# A host on the restored directory, on the side ports: the same city, its keys and its records.
render --port "$side_host_port" --data "$tmp/data-restored" --origin "http://127.0.0.1:$side_page_port" >"$tmp/layer.restored.json"
side_pid=$(start_host "$tmp/layer.restored.json" "$tmp/restored.log")
pids+=("$side_pid")
wait_for "http://127.0.0.1:$side_host_port/.well-known/zu-svc" "$side_pid" "$tmp/restored.log"
side_page_pid=$(start_page "$side_page_port" "$side_host_port" "$tmp/restored-page.log")
pids+=("$side_page_pid")
wait_for "http://127.0.0.1:$side_page_port/" "$side_page_pid" "$tmp/restored-page.log"
(cd "$root" && "$node_bin" scripts/release-smoke.ts check "http://127.0.0.1:$side_page_port" --directory "$directory" --appointed "$coordinator")
stop "$side_pid"
stop "$side_page_pid"
echo "ok   a host started on the restored directory passes the smoke check"
if data_backup run "$tmp/no-such-data" "$tmp/data-backups" >/dev/null 2>&1; then
  die "a backup of a directory that is not there did not fail"
fi
grep -q '"ok": false' "$tmp/data-backups/last.json" || die "last.json does not say the run failed"
[ "$(find "$tmp/data-backups" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')" = 2 ] || die "a failed run changed the snapshots kept"
echo "ok   a run that fails exits non-zero, says so in last.json and keeps the snapshots"

step "7. stop"
stop "$page_pid"
stop "$host_pid"
