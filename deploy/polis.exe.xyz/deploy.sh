#!/usr/bin/env bash
# Puts the committed HEAD of pol on https://polis.exe.xyz. Run from anywhere;
# it finds the repository from where it lives. Each release gets its own directory; /srv/pol points to
# the current one, and /srv/pol-data stays across releases.
set -euo pipefail

HOST=polis.exe.xyz
SITE=https://polis.exe.xyz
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
VITE_DIRECTORY="$SITE/directory" npx vite build apps/web --outDir dist --emptyOutDir

echo "== release $sha"
ssh "$HOST" "sudo mkdir -p /srv/pol-releases /srv/pol-data && sudo chown exedev:exedev /srv/pol-releases /srv/pol-data && rm -rf $release && mkdir -p $release"
git archive --format=tar HEAD | ssh "$HOST" "tar -x -C $release"
rsync -az --delete apps/web/dist/ "$HOST:$release/site/"

ssh "$HOST" NODE_VERSION="$NODE_VERSION" RELEASE="$release" bash -s <<'REMOTE'
set -euo pipefail
# Node from nodejs.org, checked against its published SHA-256, unless this version is already here.
if [ "$(node -v 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  tmp=$(mktemp -d)
  file=node-$NODE_VERSION-linux-x64.tar.xz
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/$file" -o "$tmp/$file"
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
  sudo rm -rf /opt/node && sudo mkdir -p /opt/node
  sudo tar -xJf "$tmp/$file" -C /opt/node --strip-components=1
  sudo ln -sfn /opt/node/bin/node /usr/local/bin/node
  sudo ln -sfn /opt/node/bin/npm /usr/local/bin/npm
  sudo ln -sfn /opt/node/bin/npx /usr/local/bin/npx
  rm -rf "$tmp"
fi
command -v nginx >/dev/null || { sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx; }

cd "$RELEASE"
npm ci --omit=dev --no-audit --no-fund
sudo ln -sfn "$RELEASE" /srv/pol

sudo cp deploy/polis.exe.xyz/nginx.conf /etc/nginx/sites-available/pol
sudo ln -sfn /etc/nginx/sites-available/pol /etc/nginx/sites-enabled/pol
# The image's own welcome site also listens on 8000.
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx

sudo cp deploy/polis.exe.xyz/pol.service /etc/systemd/system/pol.service
sudo systemctl daemon-reload
sudo systemctl enable pol
sudo systemctl restart pol
sleep 2
systemctl --no-pager --lines=8 status pol
REMOTE

echo "== check"
curl -fsS -o /dev/null -w "page %{http_code}\n" "$SITE/"
curl -fsS -o /dev/null -w "zu-svc %{http_code}\n" "$SITE/.well-known/zu-svc"
