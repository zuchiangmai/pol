#!/usr/bin/env bash
# Puts the test environment's did:zu directory on https://devplc.zuzalu.ink: did-method-zu's server at
# PLC_COMMIT (the same software as https://plc.zuzalu.ink) and, beside it, the city index from the committed
# HEAD of pol (zumind 0153). Each pol release gets its own directory and each directory commit its own build;
# /srv/pol and /srv/plc point at what runs. The database stays across releases. Needs ssh to devplc.exe.xyz.
set -euo pipefail

HOST=devplc.exe.xyz
SITE=https://devplc.zuzalu.ink
NODE_VERSION=v22.23.4
PNPM_VERSION=11.11.0
PLC_REPO=https://github.com/zuchiangmai/did-method-zu.git
PLC_COMMIT=6e06ac43cd02c26e4a1909d32437babdb19aeebf

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$root"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "deploy: commit or stash the changes first; only HEAD is shipped" >&2
  exit 1
fi
sha=$(git rev-parse --short HEAD)
release=/srv/pol-releases/$sha

echo "== release $sha, directory ${PLC_COMMIT:0:12}"
ssh "$HOST" "sudo mkdir -p /srv/pol-releases && sudo chown exedev:exedev /srv/pol-releases && rm -rf $release && mkdir -p $release"
git archive --format=tar HEAD | ssh "$HOST" "tar -x -C $release"
ssh "$HOST" RELEASE="$release" NODE_VERSION="$NODE_VERSION" PNPM_VERSION="$PNPM_VERSION" PLC_REPO="$PLC_REPO" \
  PLC_COMMIT="$PLC_COMMIT" bash -s <deploy/devplc.zuzalu.ink/remote.sh

echo "== check"
curl -fsS -w "\n" "$SITE/_health"
curl -fsS -w "\n" "$SITE/cities?limit=5"
