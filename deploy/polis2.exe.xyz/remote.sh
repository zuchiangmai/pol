#!/usr/bin/env bash
# Runs on polis2.exe.xyz with the release unpacked at $RELEASE (its page at $RELEASE/site): Node, nginx, the host's
# service, then /srv/pol points at the release. deploy.sh sends it over ssh; it can also be run on the machine.
set -euo pipefail
: "${RELEASE:?}" "${NODE_VERSION:?}"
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
# A device that runs the previous page still asks for its files: they stay until the next release.
if [ -f /srv/pol/site/precache.json ] && [ "$(readlink -f /srv/pol)" != "$RELEASE" ]; then
  node -e '
    const fs = require("fs"), path = require("path");
    const [from, to] = process.argv.slice(1);
    for (const file of JSON.parse(fs.readFileSync(path.join(from, "precache.json"), "utf8"))) {
      if (!file.startsWith("/assets/")) continue;
      const src = path.join(from, file), dst = path.join(to, file);
      if (fs.existsSync(src) && !fs.existsSync(dst)) fs.copyFileSync(src, dst);
    }' /srv/pol/site "$RELEASE/site"
fi
sudo ln -sfn "$RELEASE" /srv/pol

sudo cp deploy/polis2.exe.xyz/nginx.conf /etc/nginx/sites-available/pol
sudo ln -sfn /etc/nginx/sites-available/pol /etc/nginx/sites-enabled/pol
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx

sudo cp deploy/polis2.exe.xyz/pol.service /etc/systemd/system/pol.service
sudo systemctl daemon-reload
sudo systemctl enable pol
sudo systemctl restart pol
# Up to five minutes: the host answers once its catalog is up to the stores (a full fill after a new catalog layout).
for _ in $(seq 1 300); do curl -fsS -o /dev/null http://127.0.0.1:4100/.well-known/zu-svc 2>/dev/null && break; sleep 1; done
systemctl --no-pager --lines=8 status pol || true
cd /srv/pol-releases
ls -1t | { grep -vxF "$(basename "$RELEASE")" || true; } | tail -n +2 | while read -r old; do rm -rf -- "/srv/pol-releases/$old"; done
echo "releases kept: $(ls -1 /srv/pol-releases | tr '\n' ' ')"
