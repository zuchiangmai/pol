#!/usr/bin/env bash
# Install a preview archive, or switch to an already installed release.
# Only a completed install is moved out of .incoming. Switches share a lock
# with the shipping entry points and use preview-rollback.ts for readback.
set -euo pipefail

NODE_VERSION=v24.23.0
# The iroh relay: the version the device's iroh is built with, and the SHA-256
# of the release's archives on GitHub (n0-computer/iroh, v1.3.0), as
# deploy/zuchiangmai.com/deploy.sh pins them.
IROH_VERSION=1.3.0
IROH_SHA256_X86_64=677f4c62342a6ba8044459b5fd4302f2b1dcb8402542072e3a4ade5039bc0b9e
IROH_SHA256_AARCH64=dc4b9d620642026966d498763ec8ba3a6eefde8d39994b2d63e3d15d7af770f8
# The browser of the shot row (packages/svc-shot): chrome-headless-shell from
# Chrome for Testing, linux64 (there is no other Linux build), the Stable
# version pinned with the SHA-256 of its zip, as
# deploy/zuchiangmai.com/deploy.sh pins it. layer.json names BROWSER.
SHELL_VERSION=158.0.8127.88
SHELL_SHA256=63401333cc587645bfaeea7f0c90958b327d249251e23954a47f30112ca23d5b
SHELL_DIR=/opt/chrome-headless-shell-linux64
BROWSER=$SHELL_DIR/chrome-headless-shell
# What the browser needs from Ubuntu 24.04 (the zip's deb.deps, less what a
# headless shell does not load), and fonts for Latin, Chinese, Japanese,
# Korean and emoji, so that a page is pictured in its own letters.
SHELL_PACKAGES="libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libcups2t64 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2t64 libdbus-1-3 libexpat1 libx11-6 libxcb1 libxext6 libglib2.0-0t64 libudev1 fonts-liberation fonts-noto-cjk fonts-noto-color-emoji"

RELEASES=/srv/pol-releases
LIVE=/srv/pol
PREVIOUS=/srv/pol-previous
# What is downloaded for the machine (Node, the relay) waits here for sudo.
TOOLS=$RELEASES/.tools
# Where a release keeps this machine's files.
HERE=deploy/polis.exe.xyz
# The host, asked on the machine itself.
HOST_URL=http://127.0.0.1:4100
# What the check after a switch asks: this machine's nginx, on the port
# exe.dev's proxy sends https://polis.exe.xyz to (nginx.conf), and the did:zu
# directory the city is in (deploy/devplc.zuzalu.ink). Not the public name:
# exe.dev's /etc/hosts gives it this machine's own address, where nothing
# answers HTTPS, so from here it cannot be reached. What a deploy changes
# (nginx, the host, the page) is all behind this port.
SITE=http://127.0.0.1:8000
DIRECTORY=https://devplc.zuzalu.ink
# What the last switch did (scripts/preview-rollback.ts).
RESULT=$RELEASES/.last-deploy.json
# The checkout this script is run from: typed modules under scripts/ are run from it.
checkout=$(cd "$(dirname "$0")/../.." && pwd -P)

die() {
  echo "install: $*" >&2
  exit 1
}

usage() {
  echo "usage: install.sh install <shipped> | activate <release> | switch <release> | deploy <shipped> [--no-rollback] | privileged | allowed" >&2
  exit 2
}

# The physical path of a directory; nothing when it is not one.
physical() { (cd "$1" 2>/dev/null && pwd -P) || true; }

# ---- what needs root --------------------------------------------------------
# Every command run through sudo is a line of this table, run as written: a
# name, then the command. No argument changes from one run to the next, so the
# account that runs install needs these command lines in sudoers and nothing
# else (`install.sh privileged` prints them). The first block is run at each
# activation; then the one line that removes what is on its way out (an
# outdated release, or what a stopped install of another account left), at
# each deploy; the last block only when the machine lacks the pinned Node,
# nginx, the pinned relay, the pinned browser or what the browser needs.
# The sudoers file that allows exactly these lines is made from them
# (scripts/preview-sudoers.ts, by deploy/polis.exe.xyz/runner-setup.sh): a new
# or changed line here is allowed on the machine only once that is run again.

root_commands() {
  cat <<EOF
live mv -Tf $RELEASES/.live.new $LIVE
previous mv -Tf $RELEASES/.previous.new $PREVIOUS
nginx-site cp $LIVE/$HERE/nginx.conf /etc/nginx/sites-available/pol
nginx-enable ln -sfn /etc/nginx/sites-available/pol /etc/nginx/sites-enabled/pol
nginx-default rm -f /etc/nginx/sites-enabled/default
nginx-test nginx -t
nginx-start systemctl enable --now nginx
nginx-reload systemctl reload nginx
unit-pol cp $LIVE/$HERE/pol.service /etc/systemd/system/pol.service
unit-relay cp $LIVE/$HERE/pol-iroh-relay.service /etc/systemd/system/pol-iroh-relay.service
units-reload systemctl daemon-reload
pol-enable systemctl enable pol
pol-restart systemctl restart pol
relay-enable systemctl enable --quiet pol-iroh-relay
relay-restart systemctl restart pol-iroh-relay
release-remove rm -rf $RELEASES/.removed $RELEASES/.incoming/.removed
node-clear rm -rf /opt/node
node-dir mkdir -p /opt/node
node-unpack tar -xJf $TOOLS/node.tar.xz -C /opt/node --strip-components=1
node-link ln -sfn /opt/node/bin/node /usr/local/bin/node
npm-link ln -sfn /opt/node/bin/npm /usr/local/bin/npm
npx-link ln -sfn /opt/node/bin/npx /usr/local/bin/npx
apt-update apt-get update -qq
nginx-install env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx
relay-install install -m 755 $TOOLS/iroh-relay /usr/local/bin/iroh-relay
browser-clear rm -rf $SHELL_DIR
browser-copy cp -rT $TOOLS/chrome-headless-shell-linux64 $SHELL_DIR
browser-packages env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $SHELL_PACKAGES
browser-apparmor-copy install -m 644 $TOOLS/pol-chrome-headless-shell /etc/apparmor.d/pol-chrome-headless-shell
browser-apparmor-load apparmor_parser -r /etc/apparmor.d/pol-chrome-headless-shell
EOF
}

# as_root <name>: runs that line of the table through sudo.
as_root() {
  local line
  line=$(root_commands | sed -n "s/^$1 //p")
  [ -n "$line" ] || die "no privileged command is named $1"
  # Split into the command and its arguments on purpose: no path here has a space (checked below).
  # shellcheck disable=SC2086
  sudo $line
}

# Where sudo looks for a command (Ubuntu's secure_path).
SECURE_PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# allowed: asks sudo (`sudo -n -l`, which runs nothing) whether the account
# running this may run each line of the table as written, without a password.
# A command the machine does not have yet (nginx before the first install) is
# said and not asked: sudo cannot find it to compare.
cmd_allowed() {
  local line refused=0
  while IFS= read -r line <&3; do
    if ! PATH=$SECURE_PATH command -v "${line%% *}" >/dev/null; then
      echo "not on this machine yet, not asked: $line"
      continue
    fi
    # shellcheck disable=SC2086
    sudo -n -l $line >/dev/null 2>&1 || {
      echo "install: not allowed: $line" >&2
      refused=1
    }
  done 3< <(root_commands | sed 's/^[^ ]* //')
  [ "$refused" = 0 ] ||
    die "$(id -un) may not run all that install runs through sudo; deploy/polis.exe.xyz/runner-setup.sh sudoers makes its sudoers file again"
  echo "allowed: $(id -un) may run all that install runs through sudo"
}

# ---- the machine ------------------------------------------------------------

relay_is() { [ -x "$1" ] && "$1" --version 2>/dev/null | grep -qF " $IROH_VERSION"; }

# The pinned Node, nginx and the pinned relay, each installed only when it is not there.
machine_ready() {
  local file target sum bin
  # Node from nodejs.org, checked against its published SHA-256, unless /usr/local/bin/node is already this version.
  if [ "$(/usr/local/bin/node -v 2>/dev/null || true)" != "$NODE_VERSION" ]; then
    file=node-$NODE_VERSION-linux-x64.tar.xz
    rm -rf "$TOOLS" && mkdir -p "$TOOLS"
    curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/$file" -o "$TOOLS/$file"
    curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" -o "$TOOLS/SHASUMS256.txt"
    (cd "$TOOLS" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
    mv "$TOOLS/$file" "$TOOLS/node.tar.xz"
    as_root node-clear
    as_root node-dir
    as_root node-unpack
    as_root node-link
    as_root npm-link
    as_root npx-link
    rm -rf "$TOOLS"
  fi
  if ! PATH=$SECURE_PATH command -v nginx >/dev/null; then
    as_root apt-update
    as_root nginx-install
  fi
  # iroh-relay $IROH_VERSION at /usr/local/bin/iroh-relay, unless it is there:
  # the release from GitHub, checked against its pinned SHA-256.
  if ! relay_is "/usr/local/bin/iroh-relay"; then
    case "$(uname -m)" in
    x86_64 | amd64) target=x86_64-unknown-linux-musl sum=$IROH_SHA256_X86_64 ;;
    aarch64 | arm64) target=aarch64-unknown-linux-musl sum=$IROH_SHA256_AARCH64 ;;
    *) die "no iroh-relay release for $(uname -m)" ;;
    esac
    file=iroh-relay-v$IROH_VERSION-$target.tar.gz
    rm -rf "$TOOLS" && mkdir -p "$TOOLS/unpacked"
    curl -fsSL "https://github.com/n0-computer/iroh/releases/download/v$IROH_VERSION/$file" -o "$TOOLS/$file"
    echo "$sum  $TOOLS/$file" | sha256sum -c --quiet - || {
      rm -rf "$TOOLS"
      die "$file does not match its pinned SHA-256; nothing installed"
    }
    tar -xzf "$TOOLS/$file" -C "$TOOLS/unpacked"
    bin=$(find "$TOOLS/unpacked" -type f -name iroh-relay | head -n 1)
    [ -n "$bin" ] || {
      rm -rf "$TOOLS"
      die "no iroh-relay in $file"
    }
    mv "$bin" "$TOOLS/iroh-relay"
    as_root relay-install
    rm -rf "$TOOLS"
    relay_is "/usr/local/bin/iroh-relay" || die "/usr/local/bin/iroh-relay is not $IROH_VERSION"
    echo "iroh-relay $IROH_VERSION installed at /usr/local/bin/iroh-relay"
  fi
}

# ---- the browser of the shot row --------------------------------------------

# tried <sandbox: on|off>: the browser prints about:blank and exits, as
# packages/svc-shot checks it when the row starts (shot-chrome.ts triedArgs):
# no way out, its own profile, the sandbox as asked. Says why when it does not.
browser_tried() {
  local profile out status=0 sandbox=()
  [ "$1" = on ] || sandbox=(--no-sandbox)
  profile=$(mktemp -d)
  out=$(cd / && env -i HOME="$profile" TMPDIR="$profile" LANG=C.UTF-8 PATH=/usr/bin:/bin \
    timeout 30 "$BROWSER" --headless --user-data-dir="$profile" --proxy-server=http://127.0.0.1:9 \
    --proxy-bypass-list='<-loopback>' --host-resolver-rules='MAP * ~NOTFOUND' --no-first-run \
    --disable-extensions --disable-background-networking --disable-component-update --disable-breakpad \
    --disable-dev-shm-usage "${sandbox[@]}" --dump-dom about:blank 2>&1) || status=$?
  rm -rf "$profile"
  [ "$status" = 0 ] && [[ "$out" == *"<html"* ]] && return 0
  echo "$out" | tail -n 3 >&2
  return 1
}

# The AppArmor profile that lets the browser make the user namespace its
# sandbox needs, where Ubuntu (24.04 on) keeps unprivileged ones from programs
# without such a profile (kernel.apparmor_restrict_unprivileged_userns = 1).
# Written as Ubuntu writes the one for Chrome: unconfined, plus userns.
browser_profile() {
  cat <<'EOF'
abi <abi/4.0>,
include <tunables/global>

profile pol-chrome-headless-shell /opt/chrome-headless-shell-linux64/chrome-headless-shell flags=(unconfined) {
  userns,

  include if exists <local/pol-chrome-headless-shell>
}
EOF
}

# browser_userns: where the kernel keeps unprivileged user namespaces from
# programs without an AppArmor profile, puts the browser's profile in place and
# loads it, unless the same profile is there; elsewhere does nothing.
browser_userns() {
  [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ] || return 0
  command -v apparmor_parser >/dev/null || die "the kernel restricts user namespaces through AppArmor, but there is no apparmor_parser to let the browser have one"
  if [ "$(cat /etc/apparmor.d/pol-chrome-headless-shell 2>/dev/null || true)" != "$(browser_profile)" ]; then
    mkdir -p "$TOOLS"
    browser_profile >"$TOOLS/pol-chrome-headless-shell"
    as_root browser-apparmor-copy
    rm -f "$TOOLS/pol-chrome-headless-shell"
    echo "the browser's AppArmor profile (userns) put in place"
  fi
  as_root browser-apparmor-load
}

# The pinned browser at $BROWSER, with what it needs, unless all of it is
# there and it starts; then it is started as the layer has the row start it.
# Run at each install (not at a switch or a rollback). Nothing is downloaded or
# launched when the readiness stamp in $releases/.pol-ready matches.
browser_ready() {
  local stamp="$SHELL_VERSION $SHELL_SHA256" pkg missing="" sandbox restrict apparmor_userns browser_stamp ready_file="$releases/.pol-ready"
  [ "$(uname -m)" = x86_64 ] || die "no chrome-headless-shell build for $(uname -m); the shot row needs one"
  # The row's sandbox as the release's layer has it (on unless it says false).
  sandbox=$(node -e '
    const rows = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).patches.filter((p) => p.op === "config" && p.id === "shot");
    process.stdout.write(rows.at(-1)?.config?.sandbox === false ? "off" : "on");' "$1/$HERE/layer.json")
  restrict=$(grep -E '^RestrictNamespaces=' "$1/$HERE/pol.service" 2>/dev/null | tail -n 1 || true)
  apparmor_userns=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)
  compute_browser_stamp() {
    local bin_stat="" aa_current=""
    [ -x "$BROWSER" ] || return 1
    [ "$(cat "$SHELL_DIR/.pol-version" 2>/dev/null || true)" = "$stamp" ] || return 1
    bin_stat=$(stat -c '%i:%s:%Y' "$BROWSER" 2>/dev/null || true)
    [ -n "$bin_stat" ] || return 1
    if [ "$sandbox" = on ] && [ "$apparmor_userns" = 1 ]; then
      aa_current=$(cat /etc/apparmor.d/pol-chrome-headless-shell 2>/dev/null || true)
      [ "$aa_current" = "$(browser_profile)" ] || return 1
    fi
    printf '%s\n' \
      "version=$SHELL_VERSION:$SHELL_SHA256" \
      "bin=$bin_stat" \
      "boot=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || true)" \
      "user=$(id -un)" \
      "sandbox=$sandbox" \
      "restrict=$restrict" \
      "aa=$apparmor_userns" \
      "pkgs=$SHELL_PACKAGES" | sha256sum | cut -d' ' -f1
  }
  browser_stamp=$(compute_browser_stamp || true)
  if [ -n "$browser_stamp" ] && [ "$(cat "$ready_file" 2>/dev/null || true)" = "$browser_stamp" ]; then
    echo "chrome-headless-shell $SHELL_VERSION ready (${browser_stamp:0:12})"
    return 0
  fi
  rm -f "$ready_file"
  for pkg in $SHELL_PACKAGES; do
    # shellcheck disable=SC2016 # dpkg-query's own field, not the shell's
    dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q 'ok installed' || missing="$missing $pkg"
  done
  if [ -n "$missing" ]; then
    echo "the browser's packages:$missing"
    as_root apt-update
    as_root browser-packages
  fi
  if [ "$(cat "$SHELL_DIR/.pol-version" 2>/dev/null || true)" != "$stamp" ] || ! browser_tried off 2>/dev/null; then
    rm -rf "$TOOLS" && mkdir -p "$TOOLS"
    curl -fsSL "https://storage.googleapis.com/chrome-for-testing-public/$SHELL_VERSION/linux64/chrome-headless-shell-linux64.zip" \
      -o "$TOOLS/shell.zip"
    echo "$SHELL_SHA256  $TOOLS/shell.zip" | sha256sum -c --quiet - || {
      rm -rf "$TOOLS"
      die "chrome-headless-shell $SHELL_VERSION does not match its pinned SHA-256; nothing installed"
    }
    (cd "$TOOLS" && unzip -q shell.zip)
    [ -x "$TOOLS/chrome-headless-shell-linux64/chrome-headless-shell" ] || {
      rm -rf "$TOOLS"
      die "no chrome-headless-shell in the zip"
    }
    echo "$stamp" >"$TOOLS/chrome-headless-shell-linux64/.pol-version"
    as_root browser-clear
    as_root browser-copy
    rm -rf "$TOOLS"
    echo "chrome-headless-shell $SHELL_VERSION installed at $BROWSER"
  fi
  browser_tried off || die "$BROWSER does not start (above: what it said); the shot row cannot run"
  if [ "$sandbox" = on ]; then
    browser_userns
    browser_tried on || die "$BROWSER does not start with its sandbox, which needs unprivileged user namespaces, and $HERE/layer.json has the shot row keep its sandbox on. Allow them on this machine (unshare --user --map-root-user --net --pid --fork true, as $(id -un), shows whether they are), or set \"sandbox\": false on the shot row in $HERE/layer.json; README.md \"Headless Browser for Link Screenshots\""
    echo "the shot row's browser starts with its sandbox"
  else
    echo "the shot row's browser starts; layer.json has it run without its sandbox"
  fi
  browser_stamp=$(compute_browser_stamp || true)
  [ -z "$browser_stamp" ] || printf '%s\n' "$browser_stamp" >"$ready_file"
}

# ---- install ----------------------------------------------------------------

# discard <a directory in .incoming>: removed. One another account left there
# this one may not be able to remove, but it can rename it beside itself to
# the one name the privileged removal is for.
discard() {
  rm -rf -- "$1" 2>/dev/null && return
  as_root release-remove
  mv -- "$1" "$releases/.incoming/.removed"
  as_root release-remove
}

# install <shipped>: sets `release`, the directory the shipped release now is.
cmd_install() {
  local shipped commit other said asked free npm_cache cache_kb
  shipped=$(physical "$1")
  commit=$(basename "$shipped")
  [ -n "$shipped" ] && [ "$(dirname "$shipped")" = "$releases/.incoming" ] && [[ "$commit" =~ ^[0-9a-f]{40}$ ]] ||
    die "$1 is not a shipped release: build.sh's archive is unpacked into $RELEASES/.incoming/<its full commit SHA>"
  [ -f "$shipped/package-lock.json" ] && [ -f "$shipped/site/index.html" ] ||
    die "$shipped is not whole: a release is the commit's tree and the built page (site/)"
  # What an install that stopped midway left behind.
  for other in "$releases"/.incoming/*; do
    [ "$other" = "$shipped" ] || [ ! -e "$other" ] || discard "$other"
  done
  # Asked before anything is installed or switched. How much is needed is ROOM
  # in scripts/preview-releases.ts; what was shipped does not stay on a disk
  # that is short of it, or whose room cannot be told.
  if [ "$(node -v 2>/dev/null || true)" = "$NODE_VERSION" ]; then
    said=$(node "$checkout/scripts/preview-releases.ts" room "$(df -Pk "$releases")") && asked=0 || asked=$?
  else
    free=$(df -Pk "$releases" | awk 'NR == 2 { print $4 }')
    said="${free:-unknown} KiB free, 1048576 KiB needed"
    asked=2
    if [[ "$free" =~ ^[0-9]+$ ]]; then
      [ "$free" -ge 1048576 ] && asked=0 || asked=1
    fi
  fi
  case $asked in
  0) ;;
  1)
    discard "$shipped"
    die "too little room on the disk of $RELEASES ($said); nothing installed, nothing switched"
    ;;
  *)
    discard "$shipped"
    die "how much room the disk of $RELEASES has could not be told; nothing installed, nothing switched"
    ;;
  esac
  echo "room: $said"
  machine_ready
  browser_ready "$shipped"
  release=$releases/$commit
  if [ -d "$release" ]; then
    discard "$shipped"
    echo "installed already, kept as it is: $release"
  else
    if node "$checkout/scripts/preview-deps.ts" restore "$releases" "$shipped"; then
      echo "== reused runtime dependencies of $commit"
    else
      echo "== the runtime dependencies of $commit"
      npm_cache="$releases/.npm-cache"
      cache_kb=$(du -sk "$npm_cache" 2>/dev/null | awk '{ print $1 }' || true)
      if [[ "$cache_kb" =~ ^[0-9]+$ ]] && [ "$cache_kb" -gt 524288 ]; then
        rm -rf "$npm_cache"
      fi
      (cd "$shipped" && npm ci --prefer-offline --omit=dev --no-audit --no-fund --cache "$npm_cache")
      node "$checkout/scripts/preview-deps.ts" store "$releases" "$shipped"
    fi
    # One rename, in one directory tree: from here on it is a release.
    mv "$shipped" "$release"
    echo "installed: $release"
  fi
  # Run from inside the shipped directory (deploy.sh does), this script went where the directory went.
  [ "$checkout" != "$shipped" ] || checkout=$release
}

# ---- activate ---------------------------------------------------------------

# a_release <release>: sets `release`, the directory in /srv/pol-releases that
# is named, by its name or by a path to it (/srv/pol-previous is one).
a_release() {
  local given=$1
  case "$given" in
  */*) ;;
  *) given=$RELEASES/$given ;;
  esac
  release=$(physical "$given")
  [ -n "$release" ] && [ "$(dirname "$release")" = "$releases" ] || die "$1 is not a release in $RELEASES"
  case "$(basename "$release")" in
  .*) die "$1 is not a release in $RELEASES" ;;
  esac
}

# Validate a candidate site config without root privileges before touching /srv/pol.
validate_nginx_conf() {
  local conf=$1 nginx_bin tmp modules="" extra_temps="" err_flag=() status=0 out
  nginx_bin=$(PATH=$SECURE_PATH command -v nginx || true)
  [ -n "$nginx_bin" ] || die "nginx is not installed"
  tmp=$(mktemp -d)
  mkdir -p "$tmp/body" "$tmp/proxy" "$tmp/fastcgi" "$tmp/uwsgi" "$tmp/scgi"
  modules=$("$nginx_bin" -V 2>&1 || true)
  [[ "$modules" == *"--without-http_fastcgi_module"* ]] || extra_temps="${extra_temps}    fastcgi_temp_path $tmp/fastcgi;\n"
  [[ "$modules" == *"--without-http_uwsgi_module"* ]] || extra_temps="${extra_temps}    uwsgi_temp_path $tmp/uwsgi;\n"
  [[ "$modules" == *"--without-http_scgi_module"* ]] || extra_temps="${extra_temps}    scgi_temp_path $tmp/scgi;\n"
  printf 'pid %s/nginx.pid;\nerror_log %s/error.log;\nevents {}\nhttp {\n    client_body_temp_path %s/body;\n    proxy_temp_path %s/proxy;\n%b    access_log off;\n    include "%s";\n}\n' \
    "$tmp" "$tmp" "$tmp" "$tmp" "$extra_temps" "$conf" >"$tmp/nginx.conf"
  if "$nginx_bin" -h 2>&1 | grep -q -- ' -e '; then
    err_flag=(-e "$tmp/error.log")
  fi
  out=$("$nginx_bin" -t -p "$tmp" -c "$tmp/nginx.conf" "${err_flag[@]}" 2>&1) || status=$?
  rm -rf "$tmp"
  if [ "$status" != 0 ]; then
    printf '%s\n' "$out" >&2
    die "nginx config check failed for $conf; live symlink was not switched"
  fi
}

relay_stamp() {
  local target=$1 pid bin_stat toml_sha unit_sha
  pid=$(systemctl show -p MainPID --value pol-iroh-relay 2>/dev/null || echo 0)
  bin_stat=$(stat -c '%i:%s:%Y' /usr/local/bin/iroh-relay 2>/dev/null || true)
  toml_sha=$(sha256sum "$target/$HERE/iroh-relay.toml" 2>/dev/null | cut -d' ' -f1 || true)
  unit_sha=$(sha256sum "$target/$HERE/pol-iroh-relay.service" 2>/dev/null | cut -d' ' -f1 || true)
  [[ "$pid" =~ ^[0-9]+$ ]] && [ "$pid" -gt 0 ] && [ -n "$bin_stat" ] && [ -n "$toml_sha" ] && [ -n "$unit_sha" ] || return 1
  printf 'pid=%s\nbin=%s\ntoml=%s\nunit=%s\n' "$pid" "$bin_stat" "$toml_sha" "$unit_sha"
}

# Wait for the host to become ready: prefer /.well-known/pol-ready (200 = ready,
# 503 = booting), falling back to /.well-known/zu-svc (200) when an older release
# returns 404. Fails fast if pol.service stops running instead of waiting 300 s.
wait_host() {
  local most=${1:-300} start=$SECONDS next_log=$((SECONDS + 15)) elapsed code="" svc_code="" ready_url=""
  while :; do
    code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 2 "$HOST_URL/.well-known/pol-ready" 2>/dev/null || true)
    if [ "$code" = 200 ]; then
      ready_url="$HOST_URL/.well-known/pol-ready"
      break
    fi
    if [ "$code" = 404 ]; then
      svc_code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 2 "$HOST_URL/.well-known/zu-svc" 2>/dev/null || true)
      if [ "$svc_code" = 200 ]; then
        ready_url="$HOST_URL/.well-known/zu-svc"
        break
      fi
      code="404 (zu-svc: ${svc_code:-000})"
    fi
    if ! systemctl is-active --quiet pol; then
      systemctl --no-pager --lines=20 status pol >&2 || true
      die "pol is not running"
    fi
    elapsed=$((SECONDS - start))
    if [ "$elapsed" -ge "$most" ]; then
      systemctl --no-pager --lines=20 status pol >&2 || true
      die "pol did not become ready on $HOST_URL within $most s (last status: ${code:-000})"
    fi
    if [ "$SECONDS" -ge "$next_log" ]; then
      echo "  waiting for pol (${elapsed} s, last status: ${code:-000})"
      next_log=$((SECONDS + 15))
    fi
    sleep 0.25
  done
  echo "pol ready at $ready_url after $((SECONDS - start)) s"
}

# activate <release>: the one operation that makes a release the live one, for
# a new release and for going back alike. Run again on the live release it
# leaves the same release live and the same one before it, puts the same files
# in place and restarts the services once more.
cmd_activate() {
  local live file nobody pass relay_restart=0 current_relay_stamp="" relay_start
  a_release "$1"
  # Checked before the switch: after it, these are copied from the live release.
  for file in nginx.conf pol.service pol-iroh-relay.service iroh-relay.toml; do
    [ -f "$release/$HERE/$file" ] || die "$release has no $HERE/$file"
  done
  machine_ready
  validate_nginx_conf "$release/$HERE/nginx.conf"

  live=$(physical "$LIVE")
  if [ -z "$live" ] || [ "$live" = "$release" ]; then
    relay_restart=1
  elif ! cmp -s "$release/$HERE/pol-iroh-relay.service" /etc/systemd/system/pol-iroh-relay.service 2>/dev/null; then
    relay_restart=1
  elif ! cmp -s "$live/$HERE/iroh-relay.toml" "$release/$HERE/iroh-relay.toml" 2>/dev/null; then
    relay_restart=1
  elif ! systemctl is-active --quiet pol-iroh-relay; then
    relay_restart=1
  else
    current_relay_stamp=$(relay_stamp "$release" || true)
    if [ -z "$current_relay_stamp" ] || [ "$current_relay_stamp" != "$(cat "$releases/.relay-running" 2>/dev/null || true)" ]; then
      relay_restart=1
    fi
  fi

  if [ "$live" = "$release" ]; then
    echo "live already: $release"
  else
    if [ -n "$live" ]; then
      node "$checkout/scripts/preview-assets.ts" "$live/site" "$release/site"
    fi
    # One symlink, made beside the releases and renamed over the live one.
    ln -sfn "$release" "$RELEASES/.live.new"
    as_root live
    echo "live: $release (was ${live:-nothing})"
  fi

  # nginx gets the config of the release that is live now; if full nginx -t
  # fails, restore the previous live symlink and site config before aborting.
  as_root nginx-site
  as_root nginx-enable
  # The image's own welcome site also listens on 8000.
  as_root nginx-default
  if ! as_root nginx-test; then
    if [ -n "$live" ] && [ "$live" != "$release" ]; then
      ln -sfn "$live" "$RELEASES/.live.new"
      as_root live
      as_root nginx-site || true
    fi
    die "nginx -t failed for $release/$HERE/nginx.conf"
  fi
  if [ -n "$live" ] && [ "$live" != "$release" ]; then
    ln -sfn "$live" "$RELEASES/.previous.new"
    as_root previous
  fi
  as_root nginx-start
  as_root nginx-reload
  as_root unit-pol
  as_root unit-relay
  as_root units-reload
  as_root pol-enable
  as_root pol-restart
  # Only restart pol-iroh-relay when its unit, config, or binary changed, or it
  # is not active, keeping live same-network transfer connections uninterrupted.
  as_root relay-enable
  if [ "$relay_restart" = 1 ]; then
    as_root relay-restart
    if current_relay_stamp=$(relay_stamp "$release"); then
      printf '%s\n' "$current_relay_stamp" >"$releases/.relay-running"
    else
      rm -f "$releases/.relay-running"
    fi
  else
    echo "pol-iroh-relay unchanged and active; skipping restart"
  fi
  wait_host 300
  systemctl --no-pager --lines=8 status pol
  relay_start=$SECONDS
  while ! curl -sS -o /dev/null --max-time 2 http://127.0.0.1:3340/ 2>/dev/null; do
    if ! systemctl is-active --quiet pol-iroh-relay; then
      systemctl --no-pager --lines=20 status pol-iroh-relay >&2 || true
      die "pol-iroh-relay is not running"
    fi
    if [ $((SECONDS - relay_start)) -ge 30 ]; then
      systemctl --no-pager --lines=20 status pol-iroh-relay >&2 || true
      die "nothing answers on 127.0.0.1:3340 within 30 s"
    fi
    sleep 0.25
  done
  systemctl --no-pager --lines=4 status pol-iroh-relay
  nobody=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  pass=$(curl -fsS --max-time 5 -X POST -H "X-Iroh-NodeId: $nobody" "$HOST_URL/.well-known/pol-near/_access")
  [ "$pass" = false ] || die "the relay's pass answered '$pass' for an endpoint nobody holds"
  echo "relay pass for nobody: $pass"
}

# ---- switch -----------------------------------------------------------------

# switch <release> [--no-rollback]: activate, the check of what the site
# answers, and back to the release that was live when that fails. Which release
# to go back to, what is checked and which state it ends in are decided in
# scripts/preview-rollback.ts, which runs this script's activate for each
# switch and leaves $RESULT. With --no-rollback nothing is gone back to.
# Unless the release is live and passed, the script exits here with its status.
cmd_switch() {
  a_release "$1"
  machine_ready
  node "$checkout/scripts/preview-rollback.ts" switch "$(basename "$release")" \
    --releases "$releases" --live "$LIVE" --install "$checkout/$HERE/install.sh" \
    --site "$SITE" --directory "$DIRECTORY" --result "$RESULT" ${2:+"$2"} || exit
}

# ---- the releases that are kept -----------------------------------------------

# Removes the releases scripts/preview-releases.ts says are outdated: all but
# five, counted from the one installed most recently, and never the live one or
# the one before it. A release may have been installed by another account than
# the one running this, which cannot remove it but can rename it, having the
# right to write the directory they are all in. So each is renamed to the one
# name the privileged removal is for; from the rename on it is no release.
# Failing here leaves the new release live, and says so.
remove_outdated() {
  local live names name failed
  live=$(physical "$LIVE")
  failed="$live is live, but the old releases could not be removed"
  names=$(node "$checkout/scripts/preview-releases.ts" outdated "$releases" "$live" "$(physical "$PREVIOUS")") || die "$failed"
  # What a removal that stopped midway left.
  as_root release-remove || die "$failed"
  while IFS= read -r name <&3; do
    [ -n "$name" ] || continue
    mv -- "$releases/$name" "$RELEASES/.removed" || die "$failed"
    as_root release-remove || die "$failed"
    echo "removed: $releases/$name"
  done 3<<<"$names"
  node "$checkout/scripts/preview-deps.ts" prune "$releases" || die "$failed"
}

# ---- the command line -------------------------------------------------------

on_machine() {
  releases=$(physical "$RELEASES")
  [ -n "$releases" ] || die "no $RELEASES here; this runs on the preview machine"
  if [ "${POL_PREVIEW_LOCKED:-}" != 1 ]; then
    exec 9>>"$releases/.deploy.lock"
    flock 9
    export POL_PREVIEW_LOCKED=1
  fi
}

case "${1:-}" in
install)
  [ $# -eq 2 ] || usage
  on_machine
  cmd_install "$2"
  ;;
activate)
  [ $# -eq 2 ] || usage
  on_machine
  cmd_activate "$2"
  ;;
switch)
  [ $# -eq 2 ] || usage
  on_machine
  rm -f "$RESULT"
  cmd_switch "$2"
  ;;
deploy)
  [ $# -eq 2 ] || { [ $# -eq 3 ] && [ "$3" = --no-rollback ]; } || usage
  on_machine
  cmd_install "$2"
  # Exits here unless the release is live and passed (cmd_switch): a deploy
  # that rolled back, or could not, removes nothing.
  cmd_switch "$release" "${3:-}"
  remove_outdated
  ;;
privileged)
  [ $# -eq 1 ] || usage
  root_commands | sed 's/^[^ ]* //'
  ;;
allowed)
  [ $# -eq 1 ] || usage
  cmd_allowed
  ;;
*) usage ;;
esac
