#!/usr/bin/env bash
# Rehearses a deploy of the preview (deploy/polis.exe.xyz) on this machine,
# with the real build and the real runtime dependencies, and no network beyond
# 127.0.0.1 and the npm registry:
#   1. build.sh makes the release of HEAD, with ssh, scp and rsync replaced by
#      stand-ins that fail: the build half reaches no machine;
#   2. the archive is unpacked the way it is shipped, into
#      srv/pol-releases/.incoming/<commit> of a throwaway directory that stands
#      for the machine (POL_MACHINE_ROOT);
#   3. install.sh, the copy inside the release, installs it: `npm ci
#      --omit=dev` for real;
#   4. a host and its did:zu directory are started from that release, on its
#      own dependencies, and the site is stood in for in front of them
#      (scripts/preview-machine/site.ts: nginx's rules over srv/pol/site,
#      /.well-known/ handed to the host);
#   5. `install.sh switch` makes the release live (sudo, systemctl, nginx and
#      curl stood in for, scripts/preview-machine/) and checks it through that
#      site: the version document names HEAD, and the release smoke client
#      passes read-only with the cache headers, against the real page and host;
#   6. the same release, shipped and deployed again: nothing is installed
#      twice, the same release is live and passes again;
#   7. with a df that says 411 MB are free, a deploy stops before it installs
#      or switches anything (every other step asks the real df of this disk);
#   8. with six older releases put beside it, a deploy leaves five;
#   9. a release whose version stamp is wrong is made live from another
#      checkout (this one), found out, and the preview goes back to HEAD's
#      release, which passes: the run fails and its result says rolled back;
#  10. the deploy job (deploy/polis.exe.xyz/job.sh), as the workflow runs it
#      from a runner's clone of main with its history, GitHub's REST API stood
#      in for (scripts/preview-machine/github.ts): CI's release of HEAD, which
#      is live, is skipped; nothing is installed or switched, the artifact is
#      deleted, and the run's summary says what is live;
#  11. the deploy job on a commit after HEAD whose release says it is HEAD:
#      installed with a real `npm ci`, made live, found out, rolled back to
#      HEAD's release; the run is red, the artifact deleted all the same, and
#      neither the archive nor what was unpacked from it is left;
#  12. a run by hand (job.sh look, as Run workflow from main runs it): what
#      is not a full SHA, and a commit that is not on main, are refused, red,
#      with nothing installed or switched and nothing said to the jobs after
#      it; a commit on main whose release is not kept is sent to a build;
#  13. a run by hand with a commit after HEAD whose release is kept on the
#      machine: the look says no build, and the deploy (job.sh manual) makes
#      it live with the checkout's `install.sh switch`, with no npm and no
#      call to GitHub; the summary says it was by hand, who started it, and
#      that it replaced HEAD's release;
#  14. a run by hand back to HEAD: the rollback the Actions page is for,
#      green, HEAD's release live again;
#  15. the city's data was closed throughout and is as it was;
#  16. everything is stopped and removed.
#
# What install and activation do in the other cases (an older release, an
# install that stops midway, releases made before the split) is in
# scripts/preview-deploy.test.ts, and so is what the deploy job does in its
# other cases (an older commit, a live release named by a short SHA, sudo
# rights out of date, an artifact that cannot be deleted, a shallow checkout;
# by hand: a release built on a hosted runner, one removed or kept between
# the look and the deploy, a run from another branch than main);
# what a switch ends in (rolled back and
# still unhealthy, nothing to go back to, a release made before there was a
# version document) is in scripts/preview-rollback.test.ts. `npm run verify` runs
# them.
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

# What the last switch left (scripts/preview-rollback.ts, Result): the fields asked for, one line.
result() {
  "$node_bin" -e '
    const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const at = (path) => path.split(".").reduce((v, k) => (v == null ? v : v[k]), r);
    console.log(process.argv.slice(2).map((path) => String(at(path))).join(" "));' "$releases/.last-deploy.json" "$@"
}

step "3. install.sh install, from inside the shipped release"
bash "$releases/.incoming/$sha/deploy/polis.exe.xyz/install.sh" install "$releases/.incoming/$sha"
release="$releases/$sha"
[ -d "$release" ] || die "no release at $release"
[ ! -e "$releases/.incoming/$sha" ] || die "the shipped release is still in .incoming"
[ -d "$release/node_modules" ] || die "the release has no dependencies of its own"
grep -qxF "npm ci --omit=dev --no-audit --no-fund" "$POL_STAND_IN_LOG" && die "npm was stood in for; the rehearsal runs the real one"
[ ! -e "$machine/srv/pol" ] || die "install made the release live; only a switch does"
echo "ok   installed: $release, $(du -sh "$release/node_modules" | cut -f1 | tr -d ' ') of dependencies"

step "4. a host from the release, on its own dependencies, and the site in front of it"
host_port=$(free_port)
dir_port=$(free_port)
mkdir -m 0700 "$tmp/data"
# The development profile, as pol.service starts it, with the rehearsal's ports
# and a temp data directory in place of the preview's layer (which names the
# shared test directory and /srv/pol-data).
cat >"$tmp/layer.json" <<LAYER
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
LAYER
(cd "$release" && exec "$node_bin" apps/cli/src/main.ts --profile dev --patch "$tmp/layer.json") >"$tmp/host.log" 2>&1 &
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
  die "the host did not start from the release"
fi
echo "ok   zu-svc answers on :$host_port from $release"
# The site as nginx serves it: whichever release srv/pol points at, and this host behind /.well-known/.
"$node_bin" "$root/scripts/preview-machine/site.ts" "$machine" "$tmp/site.port" "http://127.0.0.1:$host_port" >"$tmp/site.log" 2>&1 &
pids+=("$!")
for _ in $(seq 1 100); do
  [ -s "$tmp/site.port" ] && break
  /bin/sleep 0.1
done
[ -s "$tmp/site.port" ] || die "the stand-in site did not start: $(cat "$tmp/site.log")"
site="http://127.0.0.1:$(cat "$tmp/site.port")"
export POL_MACHINE_SITE="$site" POL_MACHINE_DIRECTORY="http://127.0.0.1:$dir_port"
echo "ok   the site stands in at $site"

step "5. install.sh switch: the release made live and checked through the site"
: >"$POL_STAND_IN_LOG"
bash "$release/deploy/polis.exe.xyz/install.sh" switch "$sha" 2>&1 | tee "$tmp/switch.log" || die "the switch to $sha did not pass"
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$release" ] || die "srv/pol does not point at $release"
cmp -s "$preview/nginx.conf" "$machine/etc/nginx/sites-enabled/pol" || die "nginx does not have the release's file"
cmp -s "$preview/pol.service" "$machine/etc/systemd/system/pol.service" || die "systemd does not have the release's unit"
grep -qxF "systemctl restart pol" "$POL_STAND_IN_LOG" || die "the host was not restarted"
grep -qxF "systemctl restart pol-iroh-relay" "$POL_STAND_IN_LOG" || die "the relay was not restarted"
for said in "ok   version.json names $sha" "ok   cache headers:" "ok   the city's DID document resolves, marked as a city" \
  "preview: new release live: $sha"; do
  grep -qF "$said" "$tmp/switch.log" || die "the switch did not say: $said"
done
[ "$(result state deployed.name rolledBack check.ok)" = "live $sha false true" ] || die "the result says: $(result state deployed.name rolledBack)"
echo "ok   live and passed: $(result state deployed.name)"

step "6. the same release, shipped and deployed again"
: >"$POL_STAND_IN_LOG"
touch "$release/node_modules/.kept"
ship
bash "$releases/.incoming/$sha/deploy/polis.exe.xyz/install.sh" deploy "$releases/.incoming/$sha" 2>&1 | tee "$tmp/deploy.log" ||
  die "the deploy of $sha again did not pass"
[ -f "$release/node_modules/.kept" ] || die "the release was installed a second time"
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$release" ] || die "srv/pol does not point at $release"
[ ! -e "$machine/srv/pol-previous" ] || die "the live release became its own previous one"
[ "$(result state rolledBack)" = "live false" ] || die "the result says: $(result state rolledBack)"
echo "ok   kept as it was, live, and passed again"

step "7. too little room on the disk"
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

step "8. six older releases beside it"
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

step "9. a release whose version stamp is wrong: made live, found out, and gone back from"
# Shipped under another commit than the one it is built from: its page says $sha.
# Made a release by hand, without dependencies of its own: no host is started
# from it here (systemctl is stood in for, and the host of step 4 answers), so
# its page's stamp is what tells it apart, as it is meant to.
wrong=$(printf '%040d' 0 | tr 0 f)
rm -rf "$releases/.incoming/$wrong"
mkdir -p "$releases/.incoming/$wrong"
tar -xzf "$archive" -C "$releases/.incoming/$wrong"
mv "$releases/.incoming/$wrong" "$releases/$wrong"
: >"$POL_STAND_IN_LOG"
# From another checkout than the release's (this one), as a runner's checkout of main switches.
if bash "$preview/install.sh" switch "$wrong" 2>&1 | tee "$tmp/wrong.log"; then
  die "a release whose stamp says $sha passed as $wrong"
fi
grep -qF "live: $releases/$wrong (was $release)" "$tmp/wrong.log" || die "$wrong was not made live first"
grep -qF "preview: rolled back and healthy: $sha is live again; $wrong failed (version: $site/version.json: built from $sha, expected $wrong)" \
  "$tmp/wrong.log" || die "the run did not say it rolled back to a healthy $sha"
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$release" ] || die "srv/pol does not point at $release again"
[ "$(cd "$machine/srv/pol-previous" && pwd -P)" = "$releases/$wrong" ] || die "srv/pol-previous is not the release that failed"
[ "$(grep -cxF "systemctl restart pol" "$POL_STAND_IN_LOG")" = 2 ] || die "the host was not restarted for each of the two switches"
[ "$(result state deployed.name check.failed rolledBack rollback.to.name rollback.check.ok live.name)" = "rolled-back $wrong version true $sha true $sha" ] ||
  die "the result says: $(result state deployed.name check.failed rolledBack rollback.to.name rollback.check.ok live.name)"
echo "ok   rolled back: $(result state check.failed), $sha live again and passed"

# The runner's checkout: a clone with main's history, main at HEAD, detached at it.
checkout="$tmp/runner/pol"
git clone --quiet "$root" "$checkout"
git -C "$checkout" update-ref refs/remotes/origin/main "$sha"
git -C "$checkout" checkout --quiet --detach "$sha"
# A commit after HEAD on main, for step 11; its release is HEAD's, misnamed.
git -C "$checkout" -c user.name=rehearsal -c user.email=rehearsal@localhost commit --quiet --allow-empty -m "chore: after HEAD"
after=$(git -C "$checkout" rev-parse HEAD)
git -C "$checkout" update-ref refs/remotes/origin/main "$after"
mkdir -p "$tmp/download-$sha" "$tmp/download-$after"
cp "$archive" "$tmp/download-$sha/pol-$sha.tar.gz"
cp "$archive" "$tmp/download-$after/pol-$after.tar.gz"
"$node_bin" "$root/scripts/preview-machine/github.ts" "$tmp/github.port" "$tmp/github.log" \
  "7001:pol-release-$sha" "7002:pol-release-$after" >"$tmp/github.out" 2>&1 &
pids+=("$!")
for _ in $(seq 1 100); do
  [ -s "$tmp/github.port" ] && break
  /bin/sleep 0.1
done
[ -s "$tmp/github.port" ] || die "the stand-in GitHub did not start: $(cat "$tmp/github.out")"
export GITHUB_API_URL="http://127.0.0.1:$(cat "$tmp/github.port")" GITHUB_SERVER_URL=https://github.com \
  GITHUB_REPOSITORY=zuchiangmai/pol GITHUB_TOKEN=the-job-token

# job.sh automatic <commit> <run>, from the runner's checkout; its summary in $tmp/summary-<run>.md.
job() {
  GITHUB_STEP_SUMMARY="$tmp/summary-$2.md" bash "$checkout/deploy/polis.exe.xyz/job.sh" automatic "$1" "$2" "$tmp/download-$1"
}

step "10. the deploy job: CI's release of HEAD, which is live, skipped"
: >"$POL_STAND_IN_LOG"
job "$sha" 7001 2>&1 | tee "$tmp/job-skip.log" || die "the job did not skip $sha, which is live, successfully"
[ "$(head -n 1 "$tmp/summary-7001.md")" = "### Preview: skipped, $sha is live already" ] ||
  die "the summary says: $(head -n 1 "$tmp/summary-7001.md")"
grep -qF "| Live now | \`$sha\` |" "$tmp/summary-7001.md" || die "the summary does not say what is live"
grep -qF "| Release artifact | deleted: pol-release-$sha of run 7001 |" "$tmp/summary-7001.md" || die "the artifact was not deleted"
grep -qxF "DELETE /repos/zuchiangmai/pol/actions/artifacts/1000" "$tmp/github.log" || die "GitHub was not asked to delete the artifact"
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$release" ] || die "srv/pol does not point at $release"
if grep -qE '^(npm |systemctl |sudo mv)' "$POL_STAND_IN_LOG"; then
  die "a skipped run installed or switched: $(grep -E '^(npm |systemctl |sudo mv)' "$POL_STAND_IN_LOG" | head -n 3)"
fi
echo "ok   skipped, $sha live as it was, the artifact deleted"

step "11. the deploy job: a commit after HEAD whose release fails its check, rolled back, red"
: >"$POL_STAND_IN_LOG"
if job "$after" 7002 2>&1 | tee "$tmp/job-red.log"; then
  die "a run that rolled back ended green"
fi
grep -qF "deploy: $after is newer than $sha, which is live" "$tmp/job-red.log" || die "the job did not say why it deploys $after"
head -n 1 "$tmp/summary-7002.md" | grep -qF "### Preview: rolled back and healthy: $sha is live again; $after failed (version:" ||
  die "the summary says: $(head -n 1 "$tmp/summary-7002.md")"
grep -qF "| Rolled back | yes, to \`$sha\`, which passed |" "$tmp/summary-7002.md" || die "the summary does not say it rolled back"
grep -qF "| Newest backup |" "$tmp/summary-7002.md" || die "the summary does not say how old the newest backup is"
grep -qxF "DELETE /repos/zuchiangmai/pol/actions/artifacts/1001" "$tmp/github.log" || die "the installed release's artifact was not deleted"
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$release" ] || die "srv/pol does not point at $release again"
[ -d "$releases/$after/node_modules" ] || die "$after was not installed with its dependencies"
[ ! -e "$tmp/download-$after/pol-$after.tar.gz" ] || die "the archive stayed after it was unpacked"
[ -z "$(ls -A "$releases/.incoming")" ] || die "something stayed in .incoming: $(ls -A "$releases/.incoming")"
echo "ok   red: $(head -n 1 "$tmp/summary-7002.md")"

# A run by hand, from the runner's checkout, started from main by @rehearser:
# look <typed> <run>, its summary in $tmp/look-<run>.md and what it says to
# the jobs after it in $tmp/output-<run>; manual <commit> <run>, with nothing
# built for it (an empty download), its summary in $tmp/summary-<run>.md.
look() {
  : >"$tmp/output-$2"
  GITHUB_REF=refs/heads/main GITHUB_ACTOR=rehearser GITHUB_RUN_ID=$2 GITHUB_OUTPUT="$tmp/output-$2" \
    GITHUB_STEP_SUMMARY="$tmp/look-$2.md" bash "$checkout/deploy/polis.exe.xyz/job.sh" look "$1"
}
manual() {
  mkdir -p "$tmp/download-$2"
  GITHUB_REF=refs/heads/main GITHUB_ACTOR=rehearser GITHUB_RUN_ID=$2 \
    GITHUB_STEP_SUMMARY="$tmp/summary-$2.md" bash "$checkout/deploy/polis.exe.xyz/job.sh" manual "$1" "$2" "$tmp/download-$2"
}
changed() { grep -E '^(npm |systemctl |sudo mv)' "$POL_STAND_IN_LOG" | head -n 3; }

step "12. by hand: refused before anything is built or installed, or sent to a build"
: >"$POL_STAND_IN_LOG"
if look "HEAD; touch $tmp/pwned" 8001 >"$tmp/look-typed.log" 2>&1; then
  die "what is not a full SHA was not refused"
fi
[ ! -e "$tmp/pwned" ] || die "what was typed was run"
grep -qF "pwned" "$tmp/look-typed.log" "$tmp/look-8001.md" && die "what was typed was repeated"
[ "$(head -n 1 "$tmp/look-8001.md")" = "### Preview: refused: what was typed is not the full SHA of a commit (40 characters, 0-9 and a-f)" ] ||
  die "the summary says: $(head -n 1 "$tmp/look-8001.md")"
off=$(git -C "$checkout" commit-tree "$sha^{tree}" -p "$sha" -m "chore: off main")
if look "$off" 8002 2>&1 | tee "$tmp/look-off.log"; then
  die "a commit that is not on main was not refused"
fi
head -n 1 "$tmp/look-8002.md" | grep -qF "### Preview: refused: $off is not on main" || die "the summary says: $(head -n 1 "$tmp/look-8002.md")"
for run in 8001 8002; do
  [ ! -s "$tmp/output-$run" ] || die "a refused look said to the jobs after it: $(cat "$tmp/output-$run")"
done
[ -z "$(changed)" ] || die "a refused run installed or switched: $(changed)"
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$release" ] || die "srv/pol does not point at $release"
before=$(git -C "$checkout" rev-parse "$sha^")
look "$before" 8003 >"$tmp/look-before.log" 2>&1 || die "the look at $before, on main, did not pass: $(cat "$tmp/look-before.log")"
[ "$(cat "$tmp/output-8003")" = "commit=$before
build=true" ] || die "the look at $before said: $(cat "$tmp/output-8003")"
echo "ok   refused, red, nothing changed; $before, not kept, is built first"

step "13. by hand: a release kept on the machine made live, nothing built"
git -C "$checkout" -c user.name=rehearsal -c user.email=rehearsal@localhost commit --quiet --allow-empty -m "chore: kept"
kept=$(git -C "$checkout" rev-parse HEAD)
git -C "$checkout" update-ref refs/remotes/origin/main "$kept"
# Its release, as an earlier deploy left it: HEAD's tree, its page saying it is $kept, without dependencies of its own (as in 9).
mkdir "$releases/$kept"
tar -xzf "$archive" -C "$releases/$kept"
sed "s/$sha/$kept/" "$release/site/version.json" >"$releases/$kept/site/version.json"
: >"$POL_STAND_IN_LOG"
: >"$tmp/github.log"
look "$kept" 8004 >"$tmp/look-kept.log" 2>&1 || die "the look at $kept did not pass: $(cat "$tmp/look-kept.log")"
[ "$(cat "$tmp/output-8004")" = "commit=$kept
build=false" ] || die "the look at $kept said: $(cat "$tmp/output-8004")"
manual "$kept" 8004 2>&1 | tee "$tmp/manual-kept.log" || die "the run by hand to $kept did not pass"
[ "$(head -n 1 "$tmp/summary-8004.md")" = "### Preview: new release live: $kept" ] || die "the summary says: $(head -n 1 "$tmp/summary-8004.md")"
for row in "| Run | by hand (Run workflow), started by @rehearser: https://github.com/zuchiangmai/pol/actions/runs/8004 |" \
  "| Replaced | \`$sha\` |" "| Check | passed |" "| Release artifact | none: nothing was built for this run |"; do
  grep -qF "$row" "$tmp/summary-8004.md" || die "the summary does not say: $row"
done
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$releases/$kept" ] || die "srv/pol does not point at $kept"
grep -qE '^npm ' "$POL_STAND_IN_LOG" && die "a kept release was installed again"
[ ! -s "$tmp/github.log" ] || die "GitHub was asked about an artifact no build made: $(cat "$tmp/github.log")"
echo "ok   $kept live and passed, replacing $sha; nothing built or installed"

step "14. by hand: back to HEAD, the rollback from the Actions page"
: >"$POL_STAND_IN_LOG"
look "$sha" 8005 >"$tmp/look-back.log" 2>&1 || die "the look at $sha did not pass: $(cat "$tmp/look-back.log")"
[ "$(cat "$tmp/output-8005")" = "commit=$sha
build=false" ] || die "the look at $sha said: $(cat "$tmp/output-8005")"
manual "$sha" 8005 2>&1 | tee "$tmp/manual-back.log" || die "the run by hand back to $sha did not pass"
[ "$(head -n 1 "$tmp/summary-8005.md")" = "### Preview: new release live: $sha" ] || die "the summary says: $(head -n 1 "$tmp/summary-8005.md")"
grep -qF "| Replaced | \`$kept\` |" "$tmp/summary-8005.md" || die "the summary does not say it replaced $kept"
[ "$(cd "$machine/srv/pol" && pwd -P)" = "$release" ] || die "srv/pol does not point at $release again"
[ "$(cd "$machine/srv/pol-previous" && pwd -P)" = "$releases/$kept" ] || die "srv/pol-previous is not $kept"
grep -qE '^npm ' "$POL_STAND_IN_LOG" && die "a kept release was installed again"
echo "ok   $sha live again and passed, replacing $kept"

step "15. the city's data"
chmod 700 "$machine/srv/pol-data"
[ "$(ls -A "$machine/srv/pol-data")" = city.json ] || die "something was written into the data directory"
echo "ok   closed throughout, and as it was"
