#!/usr/bin/env bash
# Puts the committed HEAD of pol on https://polis2.exe.xyz, the second test city of one page, several cities
# (zumind 0157). Its directory and city index are the test environment's: the page is built with
# VITE_DIRECTORY=https://devplc.zuzalu.ink. Each release gets its own directory; /srv/pol points to the
# current one, and /srv/pol-data stays across releases. Needs ssh to polis2.exe.xyz (README.md).
set -euo pipefail

HOST=polis2.exe.xyz
SITE=https://polis2.exe.xyz
DIRECTORY=https://devplc.zuzalu.ink
NODE_VERSION=v22.23.4

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$root"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "deploy: commit or stash the changes first; only HEAD is shipped" >&2
  exit 1
fi
sha=$(git rev-parse --short HEAD)
release=/srv/pol-releases/$sha

echo "== the page, built for $SITE"
npm run build:market
VITE_DIRECTORY="$DIRECTORY" npx vite build apps/web --outDir dist --emptyOutDir

echo "== release $sha"
ssh "$HOST" "sudo mkdir -p /srv/pol-releases /srv/pol-data && sudo chown exedev:exedev /srv/pol-releases /srv/pol-data && rm -rf $release && mkdir -p $release"
git archive --format=tar HEAD | ssh "$HOST" "tar -x -C $release"
rsync -az --delete apps/web/dist/ "$HOST:$release/site/"
ssh "$HOST" RELEASE="$release" NODE_VERSION="$NODE_VERSION" bash -s <deploy/polis2.exe.xyz/remote.sh

echo "== check"
curl -fsS -o /dev/null -w "page %{http_code}\n" "$SITE/"
curl -fsS -o /dev/null -w "zu-svc %{http_code}\n" "$SITE/.well-known/zu-svc"
curl -fsS -w "\npol-city\n" "$SITE/.well-known/pol-city"
# The page's head is the city's card, filled by the host (zumind 0173): its title is the name pol-city gives.
node scripts/release-smoke.ts head "$SITE"
