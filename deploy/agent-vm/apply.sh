#!/usr/bin/env bash
set -euo pipefail

VM="${1:-pol-agent-base}"
: "${EXE_TOKEN:?set EXE_TOKEN to an exe.dev API token}"
HERE="$(cd "$(dirname "$0")" && pwd)"
STAGE=/tmp/pol-agent-vm

exe() {
  curl -sS -m 60 -X POST https://exe.dev/exec -H "Authorization: Bearer $EXE_TOKEN" -d "$1"
}

state="$(exe ls | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=(JSON.parse(s).vms||[]).find(x=>x.vm_name===process.argv[1]);console.log(v?v.status:"absent")})' "$VM")"
[ "$state" = absent ] && { echo "no VM named $VM"; exit 1; }
[ "$state" = paused ] && exe "resume $VM" >/dev/null
egress="$(exe "egress $VM" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).egress_policy))')"
restore() {
  exe "egress $VM $egress" >/dev/null
  [ "$state" = paused ] && exe "pause $VM" >/dev/null
  return 0
}
trap restore EXIT
exe "egress $VM all" >/dev/null

bundle="$(COPYFILE_DISABLE=1 tar -C "$HERE" -czf - provision.sh skills | base64 | tr -d '\n')"
exe "ssh $VM 'rm -rf $STAGE && mkdir -p $STAGE && echo $bundle | base64 -d | tar -xzf - -C $STAGE'" >/dev/null
exe "ssh $VM 'nohup bash $STAGE/provision.sh $STAGE > $STAGE/log 2>&1 & echo started'"

for _ in $(seq 1 120); do
  sleep 10
  tail="$(exe "ssh $VM 'tail -n 3 $STAGE/log'")"
  case "$tail" in
    *"PROVISION OK"*) echo "$tail"; break ;;
    *"PROVISION FAILED"*|*"E: "*) echo "$tail"; exe "ssh $VM 'tail -n 40 $STAGE/log'"; exit 1 ;;
  esac
done
case "$tail" in *"PROVISION OK"*) ;; *) echo "timed out waiting for provision.sh"; exit 1 ;; esac

echo "done: $VM"
