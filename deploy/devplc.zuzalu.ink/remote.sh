#!/usr/bin/env bash
# Runs on devplc.exe.xyz with pol's release unpacked at $RELEASE: Node, nginx and PostgreSQL; did-method-zu's
# directory server at $PLC_COMMIT; pol's city index from the release; then /srv/plc and /srv/pol point at what
# runs. deploy.sh sends it over ssh; it can also be run on the machine.
set -euo pipefail
: "${RELEASE:?}" "${NODE_VERSION:?}" "${PNPM_VERSION:?}" "${PLC_REPO:?}" "${PLC_COMMIT:?}"

if [ "$(node -v 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  tmp=$(mktemp -d)
  file=node-$NODE_VERSION-linux-x64.tar.xz
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/$file" -o "$tmp/$file"
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
  sudo rm -rf /opt/node && sudo mkdir -p /opt/node
  sudo tar -xJf "$tmp/$file" -C /opt/node --strip-components=1
  for bin in node npm npx; do sudo ln -sfn "/opt/node/bin/$bin" "/usr/local/bin/$bin"; done
  rm -rf "$tmp"
fi
if [ "$(pnpm -v 2>/dev/null || true)" != "$PNPM_VERSION" ]; then
  sudo npm install -g --no-audit --no-fund "pnpm@$PNPM_VERSION"
  sudo ln -sfn /opt/node/bin/pnpm /usr/local/bin/pnpm
fi
missing=()
command -v nginx >/dev/null || missing+=(nginx)
command -v psql >/dev/null || missing+=(postgresql)
if [ ${#missing[@]} -gt 0 ]; then
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${missing[@]}"
fi
sudo systemctl enable --now postgresql

# The directory's database: one role, one database. Its password is made here once and kept only in /etc/plc.env.
if [ ! -f /etc/plc.env ]; then
  password=$(openssl rand -hex 24)
  if [ -z "$(sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname = 'plc'")" ]; then
    sudo -u postgres psql -v ON_ERROR_STOP=1 -qc "CREATE ROLE plc LOGIN PASSWORD '$password'"
  else
    sudo -u postgres psql -v ON_ERROR_STOP=1 -qc "ALTER ROLE plc PASSWORD '$password'"
  fi
  [ -n "$(sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname = 'plc'")" ] ||
    sudo -u postgres psql -v ON_ERROR_STOP=1 -qc "CREATE DATABASE plc OWNER plc"
  creds="{\"username\":\"plc\",\"password\":\"$password\",\"host\":\"127.0.0.1\",\"port\":\"5432\",\"database\":\"plc\"}"
  printf "DB_CREDS_JSON='%s'\nDB_MIGRATE_CREDS_JSON='%s'\n" "$creds" "$creds" | sudo tee /etc/plc.env >/dev/null
  sudo chmod 600 /etc/plc.env
fi

# did-method-zu at the commit asked for, built once per commit beside the earlier ones.
sudo mkdir -p /srv/plc-releases /srv/pol-data
sudo chown exedev:exedev /srv/plc-releases /srv/pol-data
plc=/srv/plc-releases/$PLC_COMMIT
if [ ! -f "$plc/packages/server/dist/index.js" ]; then
  rm -rf "$plc"
  git clone --quiet "$PLC_REPO" "$plc"
  git -C "$plc" checkout --quiet "$PLC_COMMIT"
  (cd "$plc" && pnpm install --frozen-lockfile && pnpm run build)
fi
sudo ln -sfn "$plc" /srv/plc
echo "PLC_VERSION=${PLC_COMMIT:0:12}" | sudo tee /etc/plc-version.env >/dev/null

# pol's release: the city index.
(cd "$RELEASE" && npm ci --omit=dev --no-audit --no-fund)
sudo ln -sfn "$RELEASE" /srv/pol

for unit in plc plc-sequencer pol-index; do
  sudo cp "$RELEASE/deploy/devplc.zuzalu.ink/$unit.service" "/etc/systemd/system/$unit.service"
done
sudo systemctl daemon-reload
sudo systemctl enable plc plc-sequencer pol-index
sudo systemctl restart plc
for _ in $(seq 1 60); do curl -fsS -o /dev/null http://127.0.0.1:3000/_health 2>/dev/null && break; sleep 1; done
# The server migrates the database when it starts; the sequencer comes after.
sudo systemctl restart plc-sequencer pol-index

sudo cp "$RELEASE/deploy/devplc.zuzalu.ink/nginx.conf" /etc/nginx/sites-available/devplc
sudo ln -sfn /etc/nginx/sites-available/devplc /etc/nginx/sites-enabled/devplc
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx
for _ in $(seq 1 30); do curl -fsS -o /dev/null http://127.0.0.1:8000/cities 2>/dev/null && break; sleep 1; done
systemctl --no-pager --lines=4 status plc plc-sequencer pol-index || true

cd /srv/pol-releases
ls -1t | { grep -vxF "$(basename "$RELEASE")" || true; } | tail -n +2 | while read -r old; do rm -rf -- "/srv/pol-releases/$old"; done
cd /srv/plc-releases
ls -1t | { grep -vxF "$PLC_COMMIT" || true; } | tail -n +2 | while read -r old; do rm -rf -- "/srv/plc-releases/$old"; done
echo "pol releases kept: $(ls -1 /srv/pol-releases | tr '\n' ' ')"
echo "directory releases kept: $(ls -1 /srv/plc-releases | tr '\n' ' ')"
