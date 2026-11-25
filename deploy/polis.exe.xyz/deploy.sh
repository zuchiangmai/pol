#!/usr/bin/env bash
# Puts the committed HEAD of pol on https://polis.exe.xyz. Run from anywhere;
# it finds the repository from where it lives. Each release gets its own directory; /srv/pol points to
# the current one, and /srv/pol-data stays across releases. The iroh relay of
# same-network transfer runs beside the host (pol-iroh-relay.service).
set -euo pipefail

HOST=polis.exe.xyz
SITE=https://polis.exe.xyz
# The test environment's did:zu directory (deploy/devplc.zuzalu.ink), with the city index at /cities.
DIRECTORY=https://devplc.zuzalu.ink
NODE_VERSION=v22.23.4
# The iroh relay: the version the device's iroh is built with, and the SHA-256
# of the release's archives on GitHub (n0-computer/iroh, v1.3.0), as
# deploy/zuchiangmai.com/deploy.sh pins them.
IROH_VERSION=1.3.0
IROH_SHA256_X86_64=677f4c62342a6ba8044459b5fd4302f2b1dcb8402542072e3a4ade5039bc0b9e
IROH_SHA256_AARCH64=dc4b9d620642026966d498763ec8ba3a6eefde8d39994b2d63e3d15d7af770f8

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

ssh "$HOST" NODE_VERSION="$NODE_VERSION" RELEASE="$release" IROH_VERSION="$IROH_VERSION" \
  IROH_SHA256_X86_64="$IROH_SHA256_X86_64" IROH_SHA256_AARCH64="$IROH_SHA256_AARCH64" bash -s <<'REMOTE'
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
# iroh-relay $IROH_VERSION at /usr/local/bin/iroh-relay, unless it is there:
# the release from GitHub, checked against its pinned SHA-256.
relay_is() { [ -x "$1" ] && "$1" --version 2>/dev/null | grep -qF " $IROH_VERSION"; }
if ! relay_is /usr/local/bin/iroh-relay; then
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

cd "$RELEASE"
npm ci --omit=dev --no-audit --no-fund
# A page opened before this release still asks for the scripts of its own
# build. Keep recent /assets/ files from the previous release directory (up to
# 7 days old) next to the new ones, so tabs open across rapid releases never
# hit lazy-chunk 404s.
if [ -d /srv/pol/site/assets ] && [ "$(readlink -f /srv/pol)" != "$RELEASE" ]; then
  node -e '
    const fs = require("fs"), path = require("path");
    const [fromDir, toDir] = process.argv.slice(1);
    const cutoff = Date.now() - 7 * 86400 * 1000;
    const copyDir = (srcDir, dstDir) => {
      if (!fs.existsSync(srcDir)) return;
      fs.mkdirSync(dstDir, { recursive: true });
      for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
        const s = path.join(srcDir, ent.name), d = path.join(dstDir, ent.name);
        if (ent.isDirectory()) { copyDir(s, d); continue; }
        if (!ent.isFile() || fs.existsSync(d)) continue;
        const st = fs.statSync(s);
        if (st.mtimeMs >= cutoff) fs.copyFileSync(s, d);
      }
    };
    copyDir(fromDir, toDir);' /srv/pol/site/assets "$RELEASE/site/assets"
fi
sudo ln -sfn "$RELEASE" /srv/pol

sudo cp deploy/polis.exe.xyz/nginx.conf /etc/nginx/sites-available/pol
sudo ln -sfn /etc/nginx/sites-available/pol /etc/nginx/sites-enabled/pol
# The image's own welcome site also listens on 8000.
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx

sudo cp deploy/polis.exe.xyz/pol.service /etc/systemd/system/pol.service
sudo cp deploy/polis.exe.xyz/pol-iroh-relay.service /etc/systemd/system/pol-iroh-relay.service
sudo systemctl daemon-reload
sudo systemctl enable pol
sudo systemctl restart pol
# The relay reads its config from the live release when it starts.
sudo systemctl enable --quiet pol-iroh-relay
sudo systemctl restart pol-iroh-relay
sleep 2
systemctl --no-pager --lines=8 status pol
systemctl --no-pager --lines=4 status pol-iroh-relay
# The relay's pass says no to an endpoint nobody holds.
for _ in $(seq 1 30); do curl -fsS -o /dev/null http://127.0.0.1:4100/.well-known/zu-svc 2>/dev/null && break; sleep 1; done
nobody=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
echo "relay pass for nobody: $(curl -fsS -X POST -H "X-Iroh-NodeId: $nobody" http://127.0.0.1:4100/.well-known/pol-near/_access)"
# A release with its node_modules is a few hundred MB, and the disk is 25 GB:
# keep the live one and the one before it (to roll back to), no more.
cd /srv/pol-releases
ls -1t | grep -vxF "$(basename "$RELEASE")" | tail -n +2 | while read -r old; do rm -rf -- "/srv/pol-releases/$old"; done
echo "releases kept: $(ls -1 /srv/pol-releases | tr '\n' ' ')"
REMOTE

echo "== check"
curl -fsS -o /dev/null -w "page %{http_code}\n" "$SITE/"
curl -fsS -o /dev/null -w "zu-svc %{http_code}\n" "$SITE/.well-known/zu-svc"
