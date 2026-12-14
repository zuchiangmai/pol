#!/usr/bin/env bash
set -euo pipefail

mode=full
if [ "${1:-}" = --cli-only ]; then mode=cli; shift; fi
VM="${1:-pol-agent-base}"
[[ "$VM" =~ ^[a-zA-Z0-9][a-zA-Z0-9-]*$ ]] || { echo "Invalid VM name" >&2; exit 1; }
: "${EXE_TOKEN:?set EXE_TOKEN to an exe.dev API token}"
exe_token="$EXE_TOKEN"
unset EXE_TOKEN
HERE="$(cd "$(dirname "$0")" && pwd)"
STAGE="/tmp/pol-agent-vm.$(node -p 'crypto.randomUUID()')"
temp="$(mktemp -d)"
state=""
egress=""

exe() {
  curl -fsS -m 60 -X POST https://exe.dev/exec -H @- -D "$temp/headers" --data-binary "$1" <<< "Authorization: Bearer $exe_token" || return 1
  if grep -Eiq '^x-exe-exit:[[:space:]]*-?[1-9]' "$temp/headers"; then
    echo "exe.dev command failed on $VM" >&2
    return 1
  fi
}

restore() {
  local code=$?
  if [ -n "$egress" ]; then exe "egress $VM $egress" >/dev/null || code=1; fi
  if [ "$state" = paused ]; then exe "pause $VM" >/dev/null || code=1; fi
  rm -rf "$temp"
  exit "$code"
}
trap restore EXIT

node "$HERE/../../scripts/pack-cli.ts" --out-dir "$temp/cli" --tarball "$temp/pol.tgz"
COPYFILE_DISABLE=1 tar --no-xattrs --format ustar -czf "$temp/bundle.tgz" -C "$HERE" provision.sh bin skills -C "$temp" pol.tgz
digest="$(shasum -a 256 "$temp/bundle.tgz" | cut -d' ' -f1)"
echo "Uploading CLI, tools, and skills (SHA-256 $digest)"
split -b 27000 "$temp/bundle.tgz" "$temp/part-"

state="$(exe ls | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=(JSON.parse(s).vms||[]).find(x=>x.vm_name===process.argv[1]);console.log(v?v.status:"absent")})' "$VM")"
[ "$state" = absent ] && { echo "no VM named $VM"; exit 1; }
[ "$state" = paused ] && exe "resume $VM" >/dev/null
exe "ssh $VM 'umask 077 && mkdir $STAGE'"
for part in "$temp"/part-*; do
  chunk="$(base64 < "$part" | tr -d '\r\n')"
  exe "ssh $VM 'printf %s $chunk | base64 -d >> $STAGE/bundle.tgz'" >/dev/null
done
verified="$(exe "ssh $VM 'cd $STAGE && echo \"$digest  bundle.tgz\" | sha256sum -c - --status && tar -xzf bundle.tgz && echo verified'" | tail -n 1 | tr -d '\r')"
[ "$verified" = verified ] || { echo "VM bundle verification failed" >&2; exit 1; }

echo "Verified on $VM"
if [ "$mode" = full ]; then
  egress="$(exe "egress $VM" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).egress_policy))')"
  case "$egress" in all|integrations|none) ;; *) egress=""; echo "Cannot read VM egress policy" >&2; exit 1 ;; esac
  exe "egress $VM all" >/dev/null
fi
exe "ssh $VM 'nohup bash $STAGE/provision.sh $STAGE $mode > $STAGE/log 2>&1 & echo started'"

for _ in $(seq 1 120); do
  sleep 10
  tail="$(exe "ssh $VM 'tail -n 3 $STAGE/log'")"
  case "$tail" in
    *"PROVISION OK"*) echo "$tail"; break ;;
    *"PROVISION FAILED"*|*"E: "*) echo "$tail"; exe "ssh $VM 'tail -n 40 $STAGE/log'"; exit 1 ;;
  esac
done
case "$tail" in *"PROVISION OK"*) ;; *) echo "timed out waiting for provision.sh"; exit 1 ;; esac

exe "ssh $VM 'rm -rf $STAGE'"
echo "done: $VM"
