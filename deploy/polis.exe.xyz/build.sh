#!/usr/bin/env bash
# The half of the preview's deploy that runs where the code is: a laptop
# (deploy.sh) or a CI runner. It makes a release from the committed HEAD and
# reaches no machine. The other half, install.sh, is given that release on
# the preview machine.
#
#   build.sh <output directory>
#
# makes <output directory>/pol-<full commit SHA>.tar.gz and prints its path as
# the last line. The archive is the release: the tree of that commit, as git
# has it, and the page built from it, as site/. Whoever ships it unpacks it
# into /srv/pol-releases/.incoming/<full commit SHA>/ on the machine
# (install.sh says what happens there).
#
# The page is built for one site and one directory, the preview's. The
# dependencies of the build (npm ci) are in place already.
set -euo pipefail

SITE=https://polis.exe.xyz
# The test environment's did:zu directory (deploy/devplc.zuzalu.ink), with the city index at /cities.
DIRECTORY=https://devplc.zuzalu.ink

die() {
  echo "build: $*" >&2
  exit 1
}

[ $# -eq 1 ] || {
  echo "usage: build.sh <output directory>" >&2
  exit 2
}
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
mkdir -p "$1"
out=$(cd "$1" && pwd)
cd "$root"
[ -z "$(git status --porcelain --untracked-files=no)" ] || die "commit or stash the changes first; only HEAD is released"
sha=$(git rev-parse HEAD)

stage=$(mktemp -d "${TMPDIR:-/tmp}/pol-build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
# The archive's top entry is this directory, and GNU tar gives its mode to the
# directory a release is unpacked into: nginx and the host, which run as other
# accounts, must be able to read that one.
chmod 755 "$stage"

echo "== the page, built for $SITE"
npm run build:market
VITE_DIRECTORY="$DIRECTORY" npx vite build apps/web --outDir "$stage/site" --emptyOutDir
[ -f "$stage/site/index.html" ] || die "the build made no page"

echo "== release $sha"
git archive --format=tar "$sha" | tar -x -C "$stage"
# Written beside, then renamed: an archive under its name is a whole one.
# COPYFILE_DISABLE and --no-xattrs: on macOS tar would otherwise add files and
# headers of its own, which the machine's tar does not know.
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$out/pol-$sha.tar.gz.part" -C "$stage" .
mv "$out/pol-$sha.tar.gz.part" "$out/pol-$sha.tar.gz"
echo "$out/pol-$sha.tar.gz"
