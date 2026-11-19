#!/usr/bin/env bash
# Copies V0.2's data directory to a dated backup, with a checksum manifest,
# and checks the copy. Read-only towards V0.2's data: it only reads it (cp,
# find, sha256), never moves, changes or deletes anything in it.
#
#   backup.sh <V0.2 data directory> <backup root>
#       makes <backup root>/v02-<UTC time>/ with data/ (the copy) and
#       MANIFEST.sha256 (one line per file of the source, path relative to it),
#       checks the copy against the manifest, and makes the backup read-only.
#       Prints the backup's directory as its last line.
#   backup.sh --verify <backup dir> [<V0.2 data directory>]
#       the restore check: every file of the copy matches the manifest, and no
#       file is in the copy that the manifest does not list. With the source
#       given, the source still matches too (V0.2's data unchanged since).
#   backup.sh --restore-to <backup dir> <empty directory>
#       copies the backup's data into an empty directory and checks it there:
#       the way back to V0.2's data if it were ever damaged.
#
# Stop V0.2 (site.service) before the backup that counts: a file that changes
# while it is copied makes the check fail, which is the point.
#
# Runs on the production machine (deploy.sh --first) and, against throwaway
# directories, in the rehearsal (scripts/rehearse-release.sh). Linux and macOS.
set -euo pipefail

die() {
  echo "backup: $*" >&2
  exit 1
}

# sha256sum on Linux, shasum on macOS; both print "<hash>  <path>".
if command -v sha256sum >/dev/null 2>&1; then
  hash_files() { sha256sum "$@"; }
  check_manifest() { sha256sum --quiet -c "$1"; }
else
  hash_files() { shasum -a 256 "$@"; }
  check_manifest() { shasum -a 256 --quiet -c "$1"; }
fi

# Every regular file under the current directory, sorted, as ./path, hashed.
manifest_here() {
  find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r -n 200 bash -c 'hash_files "$@"' _
}
export -f hash_files

# Whether the copy has exactly the files the manifest lists, no more.
same_file_set() {
  local manifest=$1 data=$2
  diff <(sed -E 's/^[0-9a-f]{64}  //' "$manifest" | LC_ALL=C sort) \
    <(cd "$data" && find . -type f | LC_ALL=C sort) >/dev/null
}

verify() {
  local dir=$1 source=${2:-}
  [ -f "$dir/MANIFEST.sha256" ] && [ -d "$dir/data" ] || die "$dir is not a backup (no MANIFEST.sha256 and data/)"
  (cd "$dir/data" && check_manifest "$dir/MANIFEST.sha256") || die "the copy in $dir does not match its manifest"
  same_file_set "$dir/MANIFEST.sha256" "$dir/data" || die "the copy in $dir has files the manifest does not list, or lacks some"
  echo "backup: $dir/data matches its manifest ($(wc -l <"$dir/MANIFEST.sha256" | tr -d ' ') files)"
  if [ -n "$source" ]; then
    (cd "$source" && check_manifest "$dir/MANIFEST.sha256") || die "$source has changed since the backup"
    same_file_set "$dir/MANIFEST.sha256" "$source" || die "$source has files added or removed since the backup"
    echo "backup: $source is unchanged since the backup"
  fi
}

case "${1:-}" in
--verify)
  [ $# -ge 2 ] || die "usage: backup.sh --verify <backup dir> [<source>]"
  verify "$(cd "$2" && pwd)" "${3:+$(cd "$3" && pwd)}"
  exit 0
  ;;
--restore-to)
  [ $# -eq 3 ] || die "usage: backup.sh --restore-to <backup dir> <empty directory>"
  backup=$(cd "$2" && pwd)
  mkdir -p "$3"
  target=$(cd "$3" && pwd)
  [ -z "$(ls -A "$target")" ] || die "$target is not empty; restore only into an empty directory"
  verify "$backup"
  cp -a "$backup/data/." "$target/"
  # The backup was made read-only; the restored copy is for use, so its owner may write it again.
  chmod -R u+w "$target"
  (cd "$target" && check_manifest "$backup/MANIFEST.sha256") || die "the restored copy in $target does not match"
  echo "backup: restored into $target and checked"
  exit 0
  ;;
-*)
  die "unknown option $1"
  ;;
esac

[ $# -eq 2 ] || die "usage: backup.sh <V0.2 data directory> <backup root>"
source_dir=$(cd "$1" && pwd) || die "no directory $1"
mkdir -p "$2"
root=$(cd "$2" && pwd)
case "$root/" in
"$source_dir"/*) die "the backup root may not be inside the data it backs up" ;;
esac

# Enough room for a second copy, with a tenth to spare.
need_kb=$(du -sk "$source_dir" | cut -f1)
free_kb=$(df -Pk "$root" | awk 'NR == 2 { print $4 }')
[ "$free_kb" -gt $((need_kb + need_kb / 10)) ] || die "$root has ${free_kb} KiB free; the copy needs about ${need_kb} KiB"

stamp=$(date -u +%Y%m%dT%H%M%SZ)
dir="$root/v02-$stamp"
[ ! -e "$dir" ] || die "$dir exists already"
# The backup holds V0.2's keys (the witness and city keys under did/): for
# the operator only.
mkdir -m 0700 "$dir"

echo "backup: hashing $source_dir"
(cd "$source_dir" && manifest_here) >"$dir/MANIFEST.sha256"
echo "backup: copying to $dir/data"
# cp -a reads the source and keeps modes, owners (as far as allowed) and times.
cp -a "$source_dir/." "$dir/data/"
verify "$dir"
{
  echo "source: $source_dir"
  echo "made: $stamp"
  echo "files: $(wc -l <"$dir/MANIFEST.sha256" | tr -d ' ')"
  echo "bytes: $(du -sk "$dir/data" | cut -f1) KiB"
} >"$dir/ABOUT"
# Read-only from now on, so that nothing that runs later writes into it by mistake.
chmod -R a-w "$dir/data" "$dir/MANIFEST.sha256" "$dir/ABOUT"
echo "$dir"
