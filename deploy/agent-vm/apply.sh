#!/usr/bin/env bash
set -euo pipefail

mode=full
if_changed=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --auto) mode=auto; shift ;;
    --cli-only) mode=cli; shift ;;
    --if-changed) if_changed=1; shift ;;
    --) shift; break ;;
    -*) echo "usage: apply.sh [--auto|--cli-only] [--if-changed] [vm-name]" >&2; exit 2 ;;
    *) break ;;
  esac
done
VM="${1:-pol-agent-base}"
[[ "$VM" =~ ^[a-zA-Z0-9][a-zA-Z0-9-]*$ ]] || { echo "Invalid VM name" >&2; exit 1; }
: "${EXE_TOKEN:?set EXE_TOKEN to an exe.dev API token}"
exe_token="$EXE_TOKEN"
unset EXE_TOKEN
HERE="$(cd "$(dirname "$0")" && pwd)"
PI_ENV_DIR="$HERE/../../node_modules/@earendil-works/pi-env"
[ -f "$PI_ENV_DIR/package.json" ] || { echo "missing @earendil-works/pi-env in node_modules (run npm ci)" >&2; exit 1; }
pi_env_version="$(node -p 'require(process.argv[1]).version' "$PI_ENV_DIR/package.json")"
STAGE="/tmp/pol-agent-vm.$(node -p 'crypto.randomUUID()')"
temp="$(mktemp -d)"
state=""
egress=""

exe() {
  local cmd="$1"
  local attempt http body wait_sec
  for attempt in 1 2 3 4 5 6 7 8; do
    http="$(curl -sS -m 60 -X POST https://exe.dev/exec -H @- -D "$temp/headers" -o "$temp/body" -w '%{http_code}' --data-binary "$cmd" <<< "Authorization: Bearer $exe_token")" || return 1
    body="$(cat "$temp/body")"
    if [ "$http" = 422 ] && grep -qi 'host is busy' "$temp/body" && [ "$attempt" -lt 8 ]; then
      wait_sec="$(node -e 'const m=/try again in (\d+)s/i.exec(process.argv[1]);const n=m?Number(m[1])+2:10;console.log(Math.min(Math.max(n,2),65));' "$body")"
      echo "exe.dev host busy for $VM; retrying in ${wait_sec}s (attempt $attempt/7)" >&2
      sleep "$wait_sec"
      continue
    fi
    if [ "$http" -lt 200 ] || [ "$http" -ge 300 ]; then
      echo "exe.dev HTTP $http on $VM: $body" >&2
      return 1
    fi
    if grep -Eiq '^x-exe-exit:[[:space:]]*-?[1-9]' "$temp/headers"; then
      printf '%s\n' "$body" >&2
      echo "exe.dev command failed on $VM" >&2
      return 1
    fi
    printf '%s' "$body"
    return 0
  done
  return 1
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
cli_version="$(node -p 'require(process.argv[1]).version' "$temp/cli/package.json")"

check_install() {
  local versions
  versions="$(exe "ssh $VM '(cd \$(dirname \$(readlink -f \$(command -v pol))) && sha256sum --quiet -c /opt/pol-agent/pol.sha256) && pi-env --version && pol-mcp-read --check && sync'" | tr -d '\r')" || return 1
  [ "$versions" = "$(printf 'pi-env %s\npol %s' "$pi_env_version" "$cli_version")" ]
}

node "$HERE/pack-skills.mjs" "$temp/skills"
content_digest="$(node -e '
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const hash = crypto.createHash("sha256");
function walk(root, label) {
  const st = fs.statSync(root);
  if (st.isFile()) {
    hash.update(label + "\0");
    hash.update(fs.readFileSync(root));
    hash.update("\0");
    return;
  }
  for (const name of fs.readdirSync(root).sort()) {
    walk(path.join(root, name), label + "/" + name);
  }
}
walk(path.join(process.argv[1], "provision.sh"), "provision.sh");
walk(path.join(process.argv[1], "bin"), "bin");
walk(process.argv[4], "skills");
walk(process.argv[2], "cli");
walk(path.join(process.argv[3], "package.json"), "pi-env/package.json");
console.log(hash.digest("hex"));
' "$HERE" "$temp/cli" "$PI_ENV_DIR" "$temp/skills")"

provision_digest="$(node -p 'require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex")' "$HERE/provision.sh")"
state="$(exe ls | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=(JSON.parse(s).vms||[]).find(x=>x.vm_name===process.argv[1]);console.log(v?v.status:"absent")})' "$VM")"
[ "$state" = absent ] && { echo "no VM named $VM" >&2; exit 1; }
[ "$state" = paused ] && exe "resume $VM" >/dev/null

if [ "$mode" = auto ] || [ "$if_changed" = 1 ]; then
  stamps="$(exe "ssh $VM 'head -n 1 /opt/pol-agent/provision.sha256 2>/dev/null || echo none; head -n 1 /opt/pol-agent/content.sha256 2>/dev/null || echo none'" | tr -d '\r' | tail -n 2)"
  remote_provision="$(printf '%s\n' "$stamps" | sed -n '1p' | tr -d ' ')"
  remote_content="$(printf '%s\n' "$stamps" | sed -n '2p' | tr -d ' ')"

  if [ "$mode" = auto ]; then
    if [ -n "$remote_provision" ] && [ "$remote_provision" = "$provision_digest" ]; then
      mode=cli
    else
      mode=full
    fi
    echo "auto mode selected: $mode on $VM (provision=${remote_provision:-none}, target=$provision_digest)"
  fi

  if [ "$if_changed" = 1 ] && [ -n "$remote_content" ] && [ "$remote_content" = "$content_digest" ]; then
    if [ "$mode" = cli ] || { [ -n "$remote_provision" ] && [ "$remote_provision" = "$provision_digest" ]; }; then
      if check_install; then
        echo "up-to-date: $VM ($content_digest)"
        exit 0
      fi
      echo "Installed CLI check failed. Refreshing $VM." >&2
    fi
  fi
fi

remote_meta="$(exe "ssh $VM 'uname -m; /usr/local/bin/pi-env --version 2>/dev/null || echo none'" | tr -d '\r' | tail -n 2)"
vm_arch="$(printf '%s\n' "$remote_meta" | sed -n '1p' | tr -d ' ')"
remote_pi_env="$(printf '%s\n' "$remote_meta" | sed -n '2p')"
bundle_extra=(pol.tgz)
if [ "$mode" = full ] || [ "$remote_pi_env" != "pi-env $pi_env_version" ]; then
  case "$vm_arch" in
    x86_64|amd64) pi_env_bin="$PI_ENV_DIR/bin/pi-env-linux-x64/pi-env" ;;
    aarch64|arm64) pi_env_bin="$PI_ENV_DIR/bin/pi-env-linux-arm64/pi-env" ;;
    *) echo "unsupported VM architecture for pi-env: $vm_arch" >&2; exit 1 ;;
  esac
  [ -f "$pi_env_bin" ] || { echo "missing prebuilt pi-env binary: $pi_env_bin" >&2; exit 1; }
  cp "$pi_env_bin" "$temp/pi-env"
  chmod 755 "$temp/pi-env"
  bundle_extra+=(pi-env)
fi

COPYFILE_DISABLE=1 tar --no-xattrs --format ustar -czf "$temp/bundle.tgz" -C "$HERE" provision.sh bin -C "$temp" skills "${bundle_extra[@]}"
digest="$(shasum -a 256 "$temp/bundle.tgz" | cut -d' ' -f1)"
echo "Uploading CLI, tools, and skills (bundle $digest, content $content_digest)"
split -b 27000 "$temp/bundle.tgz" "$temp/part-"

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
exe "ssh $VM 'nohup bash $STAGE/provision.sh $STAGE $mode $content_digest $provision_digest > $STAGE/log 2>&1 & echo started'"

tail=""
for _ in $(seq 1 120); do
  sleep 10
  tail="$(exe "ssh $VM 'tail -n 3 $STAGE/log'")"
  case "$tail" in
    *"PROVISION OK"*) echo "$tail"; break ;;
    *"PROVISION FAILED"*|*"E: "*) echo "$tail"; exe "ssh $VM 'tail -n 40 $STAGE/log'"; exit 1 ;;
  esac
done
case "$tail" in *"PROVISION OK"*) ;; *) echo "timed out waiting for provision.sh" >&2; exit 1 ;; esac

check_install || { echo "VM CLI check failed" >&2; exit 1; }
exe "ssh $VM 'rm -rf $STAGE'"
echo "done: $VM"
