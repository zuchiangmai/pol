#!/usr/bin/env bash
# Puts https://polis.exe.xyz back to the start of the upgrade rehearsal, on the committed HEAD:
# a city just created, V0.2's data imported, and no one upgraded yet.
#
#   deploy/polis.exe.xyz/reset.sh                    the city's data and the test directory (devplc.zuzalu.ink)
#   deploy/polis.exe.xyz/reset.sh --keep-directory   the city's data only
#
# What is kept: V0.2's data and the roster (/srv/pol-upgrade), the rehearsal's layer
# (pol.service.d/rehearsal.conf), and the data just set aside, as /srv/pol-data.reset-<time>
# (the newest one only; older backups under other names are not touched).
# Emptying the test directory removes every identity and city it holds, those of the other
# test sites too (polis2.exe.xyz, dev.zuchiangmai.com): they must then be reset as well.
# --keep-directory leaves it, and with it the cities of earlier rounds in the city index.
#
# A person runs it by hand. It refuses to run under CI (not-under-ci.sh), and no workflow
# refers to it (scripts/reset-guard.test.ts keeps both so).
set -euo pipefail
. "$(dirname "$0")/not-under-ci.sh"

HOST=polis.exe.xyz
SITE=https://polis.exe.xyz
DIRECTORY_HOST=devplc.exe.xyz
DIRECTORY=https://devplc.zuzalu.ink

directory=true
for arg in "$@"; do
  case "$arg" in
  --keep-directory) directory=false ;;
  *) echo "reset: unknown argument $arg" >&2; exit 1 ;;
  esac
done

here=$(dirname "$0")
root=$(git -C "$here" rev-parse --show-toplevel)
git -C "$root" fetch --quiet origin
if [ "$(git -C "$root" rev-parse HEAD)" != "$(git -C "$root" rev-parse origin/main)" ]; then
  echo "reset: HEAD is not origin/main; the rehearsal runs what is on main" >&2
  exit 1
fi

echo "== the rehearsal's files on $HOST"
ssh "$HOST" 'set -e
  test -f /etc/systemd/system/pol.service.d/rehearsal.conf
  test -f /srv/pol-upgrade/simulate.json
  test -f /srv/pol-upgrade/roster.json
  test -d /srv/pol-upgrade/v02
  echo "V0.2 data: $(sudo du -sh /srv/pol-upgrade/v02 | cut -f1)"'

if $directory; then
  echo "== the test directory $DIRECTORY: backed up, then emptied"
  ssh "$DIRECTORY_HOST" bash -s <<'REMOTE'
set -euo pipefail
stamp=$(date -u +%Y%m%d-%H%M%S)
sudo mkdir -p /srv/plc-backups
sudo -u postgres pg_dump plc | gzip | sudo tee "/srv/plc-backups/plc-$stamp.sql.gz" >/dev/null
sudo cp /srv/pol-data/cities.json "/srv/plc-backups/cities-$stamp.json"
echo "backup: /srv/plc-backups/plc-$stamp.sql.gz"
sudo systemctl stop pol-index.service plc-sequencer.service plc.service
tables=$(sudo -u postgres psql -d plc -Atc "select string_agg(quote_ident(schemaname)||'.'||quote_ident(tablename), ', ') from pg_tables where schemaname not in ('pg_catalog','information_schema') and tablename not like '%migration%'")
sudo -u postgres psql -d plc -qc "truncate $tables restart identity cascade"
echo '{"cursor":0,"entries":[]}' | sudo tee /srv/pol-data/cities.json >/dev/null
sudo chown exedev:exedev /srv/pol-data/cities.json
sudo systemctl start plc.service plc-sequencer.service pol-index.service
REMOTE
  for _ in $(seq 1 30); do curl -fsS -o /dev/null "$DIRECTORY/cities" 2>/dev/null && break; sleep 1; done
  echo "identities in the directory: $(curl -fsS "$DIRECTORY/export?count=1000" | wc -l | tr -d ' ')"
fi

echo "== the city's data set aside"
ssh "$HOST" bash -s <<'REMOTE'
set -euo pipefail
stamp=$(date -u +%Y%m%d-%H%M%S)
sudo systemctl stop pol.service
if ! sudo test -f /srv/pol-data/city.json; then
  # No city here: an earlier run set the city's data aside and stopped before deploy.sh made the new one. That copy
  # is the one to keep; setting this empty directory aside would have it removed below (2026-11-20 22:41 it was).
  echo "set aside already: $(ls -d /srv/pol-data.reset-* 2>/dev/null | tail -n 1)"
  sudo mkdir -p /srv/pol-data
  sudo chown exedev:exedev /srv/pol-data
else
  sudo mv /srv/pol-data "/srv/pol-data.reset-$stamp"
  sudo mkdir -p /srv/pol-data
  sudo chown exedev:exedev /srv/pol-data
  # Each copy is the size of the city (about 2 GB) on a 25 GB disk: keep the one just made.
  for old in /srv/pol-data.reset-*; do
    [ "$old" = "/srv/pol-data.reset-$stamp" ] || sudo rm -rf -- "$old"
  done
  echo "set aside: /srv/pol-data.reset-$stamp"
fi
REMOTE

# The service is stopped from here until deploy.sh starts it on the empty directory, where it
# creates the city and imports V0.2's data. Not rolled back: the release that was live before ran
# on the data just set aside, and started on the empty directory it would make a city of its own.
# A release that fails its check stays live, and this stops here.
"$here/deploy.sh" --no-rollback

echo "== the import"
report=""
for _ in $(seq 1 120); do
  report=$(curl -fsS "$SITE/.well-known/pol-upgrade/report" 2>/dev/null || true)
  [ -n "$report" ] && break
  sleep 5
done
if [ -z "$report" ]; then
  echo "reset: no upgrade report after 10 minutes; see journalctl -u pol on $HOST" >&2
  exit 1
fi
printf '%s' "$report" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const line = (name, o) => o && console.log(name + ": " + Object.entries(o).filter(([, v]) => typeof v === "number").map(([k, v]) => k + " " + v).join(", "));
  console.log("records read: " + r.records + ", refused: " + (r.refused || []).length);
  line("archived", r.archived);
  line("the city’s reading", r.as);
  line("files", r.files);
  console.log("roster: " + r.roster);
  const failed = [r.archived, r.as, r.files].reduce((n, o) => n + ((o && o.failed) || 0), 0);
  if (failed > 0) { console.error("reset: " + failed + " failed in the import"); process.exit(1); }'
echo "city: $(ssh "$HOST" 'ls /srv/pol-data/actors/*/ 2>/dev/null | grep -c "^did:" || true') identities on the host, release $(git -C "$root" rev-parse --short HEAD)"
echo "reset done: $SITE"
