#!/usr/bin/env bash
# The self-hosted runner on polis.exe.xyz that the preview's deploy job
# (.github/workflows/deploy-preview.yml) runs on, set up by a person
# (README.md 「流水线的 runner」). Until it is set up, that job waits for it
# and the preview does not move. Run this from a checkout of origin/main on a
# laptop that reaches the machine over SSH (as deploy.sh does) and has gh
# logged in as an admin of the repository; without gh it asks for what gh
# would have read.
# Every stage looks first and does only what is not done yet, so running it
# again is how to check the machine, and how to put the runner back on a
# machine that was recreated.
#
#   deploy/polis.exe.xyz/runner-setup.sh            everything, stage by stage
#   deploy/polis.exe.xyz/runner-setup.sh sudoers    only the account's sudo rights,
#                                                   after `install.sh privileged` changed
#
# Never pointed at production: HOST is the preview machine, and nothing here
# reaches zuchiangmai.com.
#
# Each stage clears the screen, says what it does, does what is not done yet
# and checks the result. What a person does in the browser is asked for with a
# prompt; what was left to do by hand is listed at the end.

set -euo pipefail

if [[ -t 1 ]] && command -v tput >/dev/null 2>&1 && [[ "$(tput colors 2>/dev/null || echo 0)" -ge 8 ]]; then
  BOLD=$(tput bold); DIM=$(tput dim); RESET=$(tput sgr0)
  BLUE=$(tput setaf 4); GREEN=$(tput setaf 2); YELLOW=$(tput setaf 3)
else
  BOLD=""; DIM=""; RESET=""; BLUE=""; GREEN=""; YELLOW=""
fi

# How many stages this run has: 12, or 2 for `sudoers` (set in run_wizard).
TOTAL_STAGES=0
_STAGE_INDEX=0
# What could not be done here and is left for the person (finish lists it).
SKIPPED=()

# _clear wipes the terminal so only the current stage is on screen. Nothing
# when the output is not a terminal, so a log of the run stays readable.
_clear() {
  [[ -t 1 ]] || return 0
  if command -v tput >/dev/null 2>&1 && tput clear 2>/dev/null; then return 0; fi
  printf '\033[2J\033[3J\033[H'
}

# banner "Title": the first screen.
banner() {
  _clear
  printf '\n%s%s  %s%s\n' "$BOLD" "$BLUE" "$1" "$RESET"
  printf '%s  %s stages%s\n\n' "$DIM" "$TOTAL_STAGES" "$RESET"
  printf '%s  Some stages need you in the browser; each says what to do there and waits.\n' "$DIM"
  printf '  Stop any time with Ctrl-C: run it again and the stages already done are only checked.%s\n' "$RESET"
  pause "Ready to start?"
}

# stage "Name": clears the screen and says which stage of how many this is.
stage() {
  _clear
  _STAGE_INDEX=$((_STAGE_INDEX + 1))
  printf '\n%s%s▸ Stage %s/%s · %s%s\n' \
    "$BOLD" "$BLUE" "$_STAGE_INDEX" "$TOTAL_STAGES" "$1" "$RESET"
}

# say: a line of the stage. step: something the person does. note: a detail. warn: a caution.
say()  { printf '  %s\n' "$1"; }
step() { printf '  %s•%s %s\n' "$BLUE" "$RESET" "$1"; }
note() { printf '  %s%s%s\n' "$DIM" "$1" "$RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$YELLOW" "$1" "$RESET"; }

# open_url URL: opens it in the laptop's browser (macOS, Linux, WSL), or says to.
open_url() {
  local url="$1"
  printf '  %s↗ opening%s %s\n' "$GREEN" "$RESET" "$url"
  { if   command -v wslview     >/dev/null 2>&1; then wslview "$url"
    elif command -v explorer.exe >/dev/null 2>&1; then explorer.exe "$url"
    elif command -v xdg-open    >/dev/null 2>&1; then xdg-open "$url"
    elif command -v open        >/dev/null 2>&1; then open "$url"
    else false; fi
  } >/dev/null 2>&1 || warn "couldn't open a browser, so visit it manually: $url"
}

# pause "msg": waits for Enter.
pause() {
  printf '  %s%s%s ' "$DIM" "${1:-Press Enter to continue}" "$RESET"
  read -r _ || true
}

# confirm "question": y/N; succeeds on yes.
confirm() {
  local reply=""
  printf '  %s? %s [y/N] ' "$YELLOW" "$1"
  read -r reply || true
  [[ "$reply" =~ ^[Yy] ]]
}

# ask KEY "Prompt": reads a visible line into $KEY. Fails at the end of input with nothing read.
ask() {
  local key="$1" prompt="$2" input s=$'\001' e=$'\002' rc=0
  # Readline needs the colour codes wrapped in \001..\002 to place the cursor.
  read -e -r -p "  $s$BOLD$e$prompt$s$RESET$e " input || rc=1
  if (( rc )) && [[ -z "$input" ]]; then return 1; fi
  printf -v "$key" '%s' "$input"
}

# ask_secret KEY "Prompt": like ask, with the input hidden (a token).
ask_secret() {
  local key="$1" prompt="$2" input rc=0
  printf '  %s%s%s ' "$BOLD" "$prompt" "$RESET"
  read -rs input || rc=1
  printf '\n'
  if (( rc )) && [[ -z "$input" ]]; then return 1; fi
  printf -v "$key" '%s' "$input"
}

# finish: the last screen, with what is left to do by hand.
finish() {
  _clear
  printf '\n%s%s  ✓ Setup complete%s\n' "$BOLD" "$GREEN" "$RESET"
  if (( ${#SKIPPED[@]} )); then
    printf '\n'; warn "still to do by hand:"
    for s in "${SKIPPED[@]}"; do note "  - $s"; done
  fi
  printf '\n'
}

# ---- the stages ---------------------------------------------------------------
# All of them are inside run_wizard, called on the last line: bash reads the
# whole file before the first prompt, so editing it while it runs changes
# nothing in that run.

run_wizard() {

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)
# DEPLOY_ACCOUNT, RUNNER_LABEL, RUNNER_NAME, RUNNER_REPOSITORY
# shellcheck source=runner.env
. "$here/runner.env"
HOST=polis.exe.xyz
RELEASES=/srv/pol-releases
RUNNER_HOME=/var/lib/$DEPLOY_ACCOUNT
RUNNER_DIR=$RUNNER_HOME/actions-runner
SUDOERS=/etc/sudoers.d/$DEPLOY_ACCOUNT
GITHUB=https://github.com/$RUNNER_REPOSITORY
OWNER=${RUNNER_REPOSITORY%%/*}
# What can only be found on the day, for README.md 「当天查到的」.
ANSWERS=()

fail() {
  warn "$1"
  exit 1
}
# A script run on the machine by the SSH account (exedev, who has sudo).
on_machine() { ssh "$HOST" "bash -s" <<<"set -euo pipefail; $1"; }
# A script run on the machine as DEPLOY_ACCOUNT. The script travels on stdin,
# so what it holds (a token) is in no process's command line.
as_deploy() { ssh "$HOST" "cd / && sudo -u $DEPLOY_ACCOUNT -H bash -s" <<<"set -euo pipefail; $1"; }
# A script run on the machine as root: the runner's own svc.sh, in a home exedev cannot enter.
as_root() { ssh "$HOST" "cd / && sudo bash -s" <<<"set -euo pipefail; $1"; }
# A sudoers file without its comments: what sudo reads of it.
rules() { grep -v '^#' <<<"$1" || true; }
gh_ready() { command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; }
answer() {
  ANSWERS+=("$1")
  note "recorded: $1"
}

mode=${1:-all}
case "$mode" in
all) TOTAL_STAGES=12 ;;
sudoers) TOTAL_STAGES=2 ;;
*) fail "usage: runner-setup.sh [sudoers]" ;;
esac

banner "The deploy runner on $HOST"

# ── 1 ─────────────────────────────────────────────────────────────────────
stage "Where this runs"
say "The sudoers file is made from this checkout's install.sh, so it should be origin/main."
git -C "$repo" fetch --quiet origin main || warn "could not fetch origin/main; comparing with the one here"
head=$(git -C "$repo" rev-parse HEAD)
main=$(git -C "$repo" rev-parse origin/main)
if [[ "$head" != "$main" ]]; then
  warn "HEAD is $head, origin/main is $main."
  confirm "Go on with this checkout anyway?" || fail "check out origin/main and run it again"
fi
if [[ -n "$(git -C "$repo" status --porcelain --untracked-files=no -- deploy/polis.exe.xyz scripts/preview-sudoers.ts)" ]]; then
  fail "deploy/polis.exe.xyz or scripts/preview-sudoers.ts has uncommitted changes here"
fi
command -v node >/dev/null || fail "node is needed here (it makes the sudoers file)"
step "Reaching $HOST over SSH..."
machine=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$HOST" 'echo "hostname: $(hostname)"; . /etc/os-release && echo "system: $PRETTY_NAME"; echo "arch: $(uname -m)"; echo "ssh account: $(id -un)"; sudo -n true && echo "sudo: yes"') ||
  fail "ssh $HOST did not answer, or that account has no sudo without a password"
printf '%s\n' "$machine" | sed 's/^/    /'
note "The preview is the exe.dev machine 'polis'. Production (zuchiangmai.com) is another machine and is not touched."
confirm "Is this the preview machine, and not production?" || fail "stopped: not the preview machine"
gh_ready && say "gh is logged in: GitHub is read through it." || warn "gh is not ready: you will be asked to read GitHub's pages instead."
pause

if [[ "$mode" == all ]]; then

# ── 2 ─────────────────────────────────────────────────────────────────────
stage "The account $DEPLOY_ACCOUNT"
say "A system account with no login shell and no password: the runner runs as it, and deploy.sh"
say "installs as it once it owns the releases (stage 4). Until then deploy.sh installs as exedev, as before."
if on_machine "id -u $DEPLOY_ACCOUNT >/dev/null 2>&1"; then
  say "It is there already."
else
  confirm "Create $DEPLOY_ACCOUNT (home $RUNNER_HOME, shell /usr/sbin/nologin)?" || fail "stopped before creating the account"
  on_machine "sudo useradd --system --user-group --create-home --home-dir $RUNNER_HOME --shell /usr/sbin/nologin $DEPLOY_ACCOUNT"
fi
on_machine "getent passwd $DEPLOY_ACCOUNT; id $DEPLOY_ACCOUNT; sudo passwd -S $DEPLOY_ACCOUNT" | sed 's/^/    /'
on_machine "[ \"\$(getent passwd $DEPLOY_ACCOUNT | cut -d: -f7)\" = /usr/sbin/nologin ] && [ \"\$(sudo passwd -S $DEPLOY_ACCOUNT | cut -d' ' -f2)\" = L ]" ||
  fail "$DEPLOY_ACCOUNT has a login shell or a usable password"
as_deploy "test -w \"\$HOME\" && [ \"\$HOME\" = $RUNNER_HOME ]" || fail "$DEPLOY_ACCOUNT cannot write its home $RUNNER_HOME"
say "✓ no login shell, password locked, home $RUNNER_HOME"
pause

fi

# ── sudo rights (stage 3, or 2 of `sudoers`) ───────────────────────────────
stage "What $DEPLOY_ACCOUNT may run through sudo"
say "Made from \`install.sh privileged\` of this checkout, run on the machine (its mv is GNU's),"
say "by scripts/preview-sudoers.ts: each line with its absolute path and exactly its arguments."
on_machine "id -u $DEPLOY_ACCOUNT >/dev/null" || fail "no account $DEPLOY_ACCOUNT on $HOST: run runner-setup.sh without arguments"
lines=$(ssh "$HOST" "bash -s privileged" <"$here/install.sh") || fail "install.sh privileged failed on $HOST"
made=$(printf '%s\n' "$lines" | node "$repo/scripts/preview-sudoers.ts" "$DEPLOY_ACCOUNT" "$(git -C "$repo" rev-parse --short=12 HEAD)") ||
  fail "the sudoers file could not be made (see above): scripts/preview-sudoers.ts needs the new command"
printf '%s\n' "$made" | sed 's/^/    /'
installed=$(on_machine "sudo cat $SUDOERS 2>/dev/null || true")
if [[ "$(rules "$installed")" == "$(rules "$made")" ]]; then
  say "$SUDOERS is this already."
else
  [[ -n "$installed" ]] && warn "$SUDOERS differs from this; it is replaced."
  confirm "Install it as $SUDOERS (checked by visudo first)?" || fail "stopped before installing $SUDOERS"
  printf '%s\n' "$made" | ssh "$HOST" "t=\$(mktemp) && cat >\"\$t\" && sudo visudo -cf \"\$t\" && sudo install -o root -g root -m 0440 \"\$t\" $SUDOERS; s=\$?; rm -f \"\$t\"; exit \$s" ||
    fail "visudo refused it; nothing installed"
fi
on_machine "sudo visudo -c >/dev/null" || fail "sudo's whole configuration does not parse"
step "Asking sudo, as $DEPLOY_ACCOUNT, about every line install.sh runs (install.sh allowed)..."
ssh "$HOST" "cd / && sudo -u $DEPLOY_ACCOUNT -H bash -s allowed" <"$here/install.sh" | sed 's/^/    /' ||
  fail "$DEPLOY_ACCOUNT may not run all of it"
for other in "/usr/bin/true" "rm -rf /srv/pol-data" "systemctl stop pol"; do
  if ssh "$HOST" "cd / && sudo -u $DEPLOY_ACCOUNT -H sudo -n -l $other >/dev/null 2>&1"; then
    fail "$DEPLOY_ACCOUNT may run '$other' through sudo: its rights are wider than install.sh's lines"
  fi
done
say "✓ every line allowed, without a password; anything else refused (tried: /usr/bin/true, rm -rf /srv/pol-data, systemctl stop pol)"
pause

if [[ "$mode" == all ]]; then

# ── 4 ─────────────────────────────────────────────────────────────────────
stage "The releases belong to $DEPLOY_ACCOUNT"
say "Every release in $RELEASES, and the directory itself, becomes $DEPLOY_ACCOUNT's. deploy.sh installs"
say "as whoever owns the directory: exedev before this step, $DEPLOY_ACCOUNT after it, so a deploy by hand"
say "works on either side of it. It comes after the sudo rights, so $DEPLOY_ACCOUNT can install from the"
say "moment it owns them. The directory itself changes owner last, after all in it: a release is never"
say "installed by one account and carried into or made live by the other."
say "/srv/pol, /srv/pol-previous (root's links) and /srv/pol-data (exedev's data) are not touched."
on_machine "sudo find $RELEASES -maxdepth 1 -printf '%u:%g %m %p\n' 2>/dev/null || echo 'no $RELEASES yet'" | sed 's/^/    /'
others=$(on_machine "[ -d $RELEASES ] && sudo find $RELEASES ! -user $DEPLOY_ACCOUNT | wc -l || echo missing")
if [[ "$others" == 0 ]]; then
  say "Already so."
else
  warn "No deploy may run while owners change: none in progress on the Actions page, nobody running deploy.sh."
  confirm "Give $RELEASES and all in it to $DEPLOY_ACCOUNT?" || fail "stopped before changing owners"
  on_machine "! pgrep -af 'polis[.]exe[.]xyz/install[.]sh' || { echo 'a deploy is running on the machine: wait for it, then run this again' >&2; exit 1; }" ||
    fail "a deploy is running"
  on_machine "if [ -d $RELEASES ]; then sudo find $RELEASES -mindepth 1 -exec chown -h $DEPLOY_ACCOUNT:$DEPLOY_ACCOUNT {} + && sudo chown $DEPLOY_ACCOUNT:$DEPLOY_ACCOUNT $RELEASES; else sudo install -d -o $DEPLOY_ACCOUNT -g $DEPLOY_ACCOUNT -m 0755 $RELEASES; fi" ||
    fail "owners changed only in part: $RELEASES itself is still exedev's, so deploys stay exedev's; run this again"
fi
[[ "$(on_machine "sudo find $RELEASES ! -user $DEPLOY_ACCOUNT | wc -l")" == 0 ]] || fail "something in $RELEASES is not $DEPLOY_ACCOUNT's: no deploy may run now; run this again"
as_deploy "test -w $RELEASES" || fail "$DEPLOY_ACCOUNT cannot write $RELEASES"
on_machine "[ ! -e /srv/pol ] || test -r /srv/pol/package.json" || fail "the live release is not readable by exedev, who runs the host"
on_machine "stat -c '%U:%G %n' /srv/pol-data 2>/dev/null || true" | sed 's/^/    /'
say "✓ all of $RELEASES is $DEPLOY_ACCOUNT's; the live release is still readable by the host's account"
pause

# ── 5 ─────────────────────────────────────────────────────────────────────
stage "The runner application, downloaded and checked"
case "$(ssh "$HOST" uname -m)" in
x86_64 | amd64) arch=x64 ;;
aarch64 | arm64) arch=arm64 ;;
*) fail "no runner for $(ssh "$HOST" uname -m)" ;;
esac
if as_deploy "test -x $RUNNER_DIR/config.sh"; then
  say "It is in $RUNNER_DIR already (it updates itself from then on): $(as_deploy "cd $RUNNER_DIR && ./config.sh --version")"
else
  say "Latest release of actions/runner, and its SHA-256 from two places GitHub publishes it:"
  if gh_ready; then
    release=$(gh api repos/actions/runner/releases/latest)
  else
    release=$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest) || fail "could not read the runner's latest release"
  fi
  version=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(0, "utf8")).tag_name.replace(/^v/, ""))' <<<"$release")
  file=actions-runner-linux-$arch-$version.tar.gz
  noted=$(node -e '
    const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const m = r.body.match(new RegExp("BEGIN SHA linux-" + process.argv[1] + " -->([0-9a-f]{64})<"));
    console.log(m ? m[1] : "");' "$arch" <<<"$release")
  digest=$(node -e '
    const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const a = r.assets.find((x) => x.name === process.argv[1]);
    console.log(a && a.digest ? a.digest.replace(/^sha256:/, "") : "");' "$file" <<<"$release")
  say "  $file"
  say "  release notes: ${noted:-none}"
  say "  asset digest:  ${digest:-none}"
  [[ "$noted" =~ ^[0-9a-f]{64}$ ]] || fail "the release notes give no SHA-256 for $file"
  [[ -z "$digest" || "$digest" == "$noted" ]] || fail "the release notes and the asset's digest disagree; nothing downloaded"
  open_url "$GITHUB/settings/actions/runners/new?arch=$arch&os=linux"
  step "Under 'Download', the page shows: echo \"<hash>  $file\" | shasum -a 256 -c"
  confirm "Is that hash $noted?" || fail "the hashes differ; nothing downloaded"
  as_deploy "mkdir -p $RUNNER_DIR && cd $RUNNER_DIR
curl -fsSL -o $file https://github.com/actions/runner/releases/download/v$version/$file
echo '$noted  $file' | sha256sum -c -
tar xzf $file && rm $file" || fail "download or check failed; see above"
  say "✓ $file matches $noted, unpacked in $RUNNER_DIR"
  say "The runner needs a few system libraries (ICU and others); its own script installs what is missing."
  if confirm "Run sudo ./bin/installdependencies.sh (apt) now?"; then
    as_root "cd $RUNNER_DIR && ./bin/installdependencies.sh"
  else
    SKIPPED+=("$RUNNER_DIR/bin/installdependencies.sh (as root), if the runner does not start")
  fi
fi
pause

# ── 6 ─────────────────────────────────────────────────────────────────────
stage "Registered to $RUNNER_REPOSITORY, label $RUNNER_LABEL"
say "At repository level (not the organization), named $RUNNER_NAME, with the one label $RUNNER_LABEL"
say "and none of the default ones (self-hosted, Linux, X64): only a job asking for $RUNNER_LABEL lands here."
register=yes
if as_deploy "test -f $RUNNER_DIR/.runner"; then
  as_deploy "cat $RUNNER_DIR/.runner" | sed 's/^/    /'
  if confirm "Registered already. Remove that registration and register again (labels wrong, or GitHub lists it as gone)?"; then
    if gh_ready; then
      remove_token=$(gh api -X POST "repos/$RUNNER_REPOSITORY/actions/runners/remove-token" --jq .token)
    else
      open_url "$GITHUB/settings/actions/runners"
      step "Click $RUNNER_NAME → Remove; copy the token from the command shown (./config.sh remove --token …)."
      ask_secret remove_token "Paste the removal token:"
    fi
    as_root "cd $RUNNER_DIR && if [ -f .service ]; then ./svc.sh stop; ./svc.sh uninstall; fi"
    as_deploy "cd $RUNNER_DIR && ACTIONS_RUNNER_INPUT_TOKEN='$remove_token' ./config.sh remove"
  else
    register=no
  fi
fi
if [[ "$register" == yes ]]; then
  if gh_ready && token=$(gh api -X POST "repos/$RUNNER_REPOSITORY/actions/runners/registration-token" --jq .token 2>/dev/null); then
    say "Registration token from gh (it expires in an hour)."
  else
    open_url "$GITHUB/settings/actions/runners/new?arch=$arch&os=linux"
    step "Under 'Configure', copy the value after --token in the ./config.sh line."
    ask_secret token "Paste the registration token:"
  fi
  # --replace: a machine made again takes over the registration of the same name.
  as_deploy "cd $RUNNER_DIR && ACTIONS_RUNNER_INPUT_TOKEN='$token' ./config.sh --unattended --url $GITHUB --name $RUNNER_NAME --labels $RUNNER_LABEL --no-default-labels --work _work --replace" ||
    fail "config.sh did not register the runner; see above"
fi
as_deploy "test -f $RUNNER_DIR/.runner" || fail "no $RUNNER_DIR/.runner: not registered"
say "✓ registered"
pause

# ── 7 ─────────────────────────────────────────────────────────────────────
stage "A service, as $DEPLOY_ACCOUNT, started with the machine"
if as_root "cd $RUNNER_DIR && [ -f .service ] && systemctl is-enabled --quiet \"\$(cat .service)\""; then
  say "Installed already."
else
  as_root "cd $RUNNER_DIR && ./svc.sh install $DEPLOY_ACCOUNT"
fi
as_root "cd $RUNNER_DIR && { systemctl is-active --quiet \"\$(cat .service)\" || ./svc.sh start; }"
# GitHub's note for Debian and Ubuntu: needrestart must not restart the runner mid-job.
on_machine "[ ! -d /etc/needrestart/conf.d ] || echo '\$nrconf{override_rc}{qr(^actions\.runner\..+\.service\$)} = 0;' | sudo tee /etc/needrestart/conf.d/actions_runner_services.conf >/dev/null"
unit=$(as_root "cat $RUNNER_DIR/.service")
on_machine "systemctl show -p User -p UnitFileState -p ActiveState $unit" | sed 's/^/    /'
[[ "$(on_machine "systemctl show -p User --value $unit")" == "$DEPLOY_ACCOUNT" ]] || fail "$unit does not run as $DEPLOY_ACCOUNT"
on_machine "systemctl is-enabled --quiet $unit && systemctl is-active --quiet $unit" || fail "$unit is not enabled and running"
say "✓ $unit: enabled, running, as $DEPLOY_ACCOUNT"
pause

# ── 8 ─────────────────────────────────────────────────────────────────────
stage "Back after a reboot"
say "Rebooting the machine proves the runner comes back by itself."
warn "The preview is down for a minute or so. No deploy may be running."
if confirm "Reboot $HOST now?"; then
  ssh "$HOST" "sudo systemctl reboot" || true
  step "Waiting for $HOST..."
  sleep 20
  for _ in $(seq 1 60); do
    ssh -o BatchMode=yes -o ConnectTimeout=5 "$HOST" true 2>/dev/null && break
    sleep 5
  done
  for _ in $(seq 1 12); do
    on_machine "systemctl is-active --quiet $unit" 2>/dev/null && break
    sleep 5
  done
  on_machine "systemctl is-active --quiet $unit" || fail "$unit is not running after the reboot"
  say "✓ $unit running again after the reboot ($(on_machine "uptime -p"))"
  answer "reboot: $unit came back by itself, $(date -u +%Y-%m-%d)"
else
  SKIPPED+=("the reboot check (sudo systemctl reboot, then systemctl is-active $unit)")
fi
pause

# ── 9 ─────────────────────────────────────────────────────────────────────
stage "Online and idle in the repository's settings"
seen=""
if gh_ready; then
  for _ in $(seq 1 12); do
    seen=$(gh api "repos/$RUNNER_REPOSITORY/actions/runners" --jq ".runners[] | select(.name == \"$RUNNER_NAME\") | \"\(.status) busy=\(.busy) labels=\([.labels[].name] | join(\",\"))\"")
    [[ "$seen" == "online busy=false labels=$RUNNER_LABEL" ]] && break
    sleep 5
  done
  say "GitHub says: ${seen:-no runner named $RUNNER_NAME}"
  [[ "$seen" == "online busy=false labels=$RUNNER_LABEL" ]] || fail "expected: online busy=false labels=$RUNNER_LABEL"
else
  open_url "$GITHUB/settings/actions/runners"
  step "$RUNNER_NAME should be listed as Idle, with the one label $RUNNER_LABEL."
  confirm "Is it?" || fail "not online and idle"
fi
say "✓ $RUNNER_NAME is online and idle, labelled $RUNNER_LABEL only"
pause

# ── 10 ────────────────────────────────────────────────────────────────────
stage "Workflows from fork pull requests"
open_url "$GITHUB/settings/actions"
private=""
gh_ready && private=$(gh api "repos/$RUNNER_REPOSITORY" --jq .private 2>/dev/null || true)
if [[ -z "$private" ]]; then
  confirm "Is $RUNNER_REPOSITORY private?" && private=true || private=false
fi
if [[ "$private" == true ]]; then
  step "Actions → General → 'Fork pull request workflows': clear 'Run workflows from fork pull requests', Save."
  pause "Done?"
  if gh_ready && fork=$(gh api "repos/$RUNNER_REPOSITORY/actions/permissions/fork-pr-workflows-private-repos" --jq .run_workflows_from_fork_pull_requests 2>/dev/null); then
    say "GitHub says run_workflows_from_fork_pull_requests=$fork"
  else
    confirm "Is the box cleared after saving?" && fork=false || fork=true
  fi
  [[ "$fork" == false ]] || fail "workflows from fork pull requests still run"
  answer "fork pull request workflows: off (private repository, setting cleared), $(date -u +%Y-%m-%d)"
else
  warn "A public repository has no switch that stops workflows from fork pull requests; the closest is approval."
  step "Actions → General → 'Approval for running fork pull request workflows from contributors':"
  step "choose 'Require approval for all external contributors', Save."
  pause "Done?"
  policy=""
  gh_ready && policy=$(gh api "repos/$RUNNER_REPOSITORY/actions/permissions/fork-pr-contributor-approval" --jq .approval_policy 2>/dev/null || true)
  [[ -n "$policy" ]] && say "GitHub says approval_policy=$policy"
  answer "fork pull request workflows: cannot be turned off (public repository); approval: ${policy:-all external contributors, as set by hand}, $(date -u +%Y-%m-%d)"
  warn "Record this: the spec assumed forks' workflows are off. GitHub advises self-hosted runners only for private repositories."
fi
pause

# ── 11 ────────────────────────────────────────────────────────────────────
stage "Can the runner be kept to one workflow?"
say "GitHub limits a runner to chosen workflows only through an organization's runner group"
say "('Workflow access' / 'Selected workflows'), where the plan offers it. A runner registered to a"
say "repository is in no group, so this design assumes it cannot: any workflow in the repository"
say "that asks for $RUNNER_LABEL would run here."
owner_type=""
gh_ready && owner_type=$(gh api "users/$OWNER" --jq .type 2>/dev/null || true)
if [[ "$owner_type" == User ]]; then
  answer "one workflow only: no (the repository belongs to a user; runner groups are an organization's), $(date -u +%Y-%m-%d)"
else
  open_url "https://github.com/organizations/$OWNER/settings/actions/runner-groups"
  plan=""
  gh_ready && plan=$(gh api "orgs/$OWNER" --jq '.plan.name // empty' 2>/dev/null || true)
  [[ -n "$plan" ]] || ask plan "Which plan is $OWNER on (Settings → Billing and plans)?"
  step "Open a runner group (or 'New runner group'): is there a choice of workflows, besides repositories?"
  if confirm "Can a group be limited to selected workflows on this plan?"; then
    answer "one workflow only: offered on the $plan plan, for organization runner groups; not used (the runner is registered to the repository), $(date -u +%Y-%m-%d)"
  else
    answer "one workflow only: not offered on the $plan plan, $(date -u +%Y-%m-%d)"
  fi
fi
pause

# ── 12 ────────────────────────────────────────────────────────────────────
stage "Production shares neither this runner nor this machine"
say "The runner is on $HOST and registered to $RUNNER_REPOSITORY only. Production (zuchiangmai.com) is"
say "another machine, deployed by hand from a laptop (deploy/zuchiangmai.com), with no runner."
if gh_ready; then
  runners=$(gh api "repos/$RUNNER_REPOSITORY/actions/runners" --jq '[.runners[].name] | join(", ")')
  say "Runners of $RUNNER_REPOSITORY: ${runners:-none}"
  [[ "$runners" == "$RUNNER_NAME" ]] || warn "expected only $RUNNER_NAME; check what the others are and where they run"
  if org_runners=$(gh api "orgs/$OWNER/actions/runners" --jq '[.runners[].name] | join(", ")' 2>/dev/null); then
    say "Runners of the organization $OWNER: ${org_runners:-none}"
  fi
fi
users=$(grep -rlF -- "$RUNNER_LABEL" "$repo/.github/workflows" 2>/dev/null || true)
say "Workflows here that name $RUNNER_LABEL: ${users:-none yet}"
confirm "Does production run no runner of this repository, on a machine other than $HOST?" ||
  fail "production must not share this runner or this machine"
answer "production: no runner, other machine (checked $(date -u +%Y-%m-%d))"
pause

fi

finish
if (( ${#ANSWERS[@]} )); then
  say "${BOLD}For README.md 「当天查到的」 (deploy/polis.exe.xyz):${RESET}"
  for line in "${ANSWERS[@]}"; do note "  - $line"; done
  printf '\n'
fi
}

run_wizard "$@"; exit
