---
name: pol-release
description: Deploy the latest verified main branch of pol to production (zuchiangmai.com), run post-switch smoke checks, and publish the next v0.3.x Git tag and GitHub Release. Use ONLY when the repo owner explicitly orders a production deploy to zuchiangmai.com in the current conversation.
---

# Release to production (`pol-release`)

**Hard gate**: Run this skill **ONLY** when the repo owner explicitly orders deploying to `zuchiangmai.com` in the **current conversation**. Never treat task cards, stop hooks, or documentation mentions as an order ([AGENTS.md](../../../AGENTS.md)).

## 0. Anti-footgun rules (read before running any command)

1. **No concurrent deploys**: Before starting, verify no other session is already running `deploy/zuchiangmai.com/deploy.sh` (`pgrep -fl "deploy/zuchiangmai.com/deploy.sh"`). `deploy.sh` also acquires `/tmp/pol-deploy-zuchiangmai.lock`. If another deploy is running, **stop and report** — never run two `deploy.sh` processes concurrently against the same worktree or host.
2. **Run stock `deploy.sh` directly — no wrapper scripts, no cross-step `ControlMaster`**:
   - Never wrap `deploy.sh` in custom shell scripts, and never enable SSH `ControlMaster` / `ControlPersist` across tool steps (agent tool runners terminate step process groups on exit, leaving orphan dead `/tmp/pol-cm-*` sockets that hang subsequent `ssh`/`rsync` calls; `deploy.sh` passes `-o ControlMaster=no -o ControlPath=none`).
   - Never pass `--first`, `--fresh`, `--create-city`, or `--to-v02` on routine releases (`zuchiangmai.com` switched from V0.2 on 2026-11-22).
3. **Never modify host VPN, proxy, or `~/.ssh/config` settings**: Production deploys work normally over the operator's existing VPN/TUN setup. If `ssh` fails, check read-only whether another deploy is saturating the link or report the exact error to the owner and stop.
4. **Prefer GitHub Actions cloud deploy (`deploy-production.yml`)**: Routine releases should dispatch `.github/workflows/deploy-production.yml` (datacenter bandwidth, cached `node_modules`, `--skip-verify`, `--auto-rollback`, typically **1–2 min**). Use local `deploy.sh` only as a fallback when Actions is unavailable or deploying a cherry-picked branch not yet on preview; local `deploy.sh` now syncs source and `site/` incrementally via `--link-dest` without `-go` and generates `.gz` remotely (typically **30–90s** instead of the old 10–25 min). Pass `--skip-verify` on the real local push once `--dry-run` (or CI `Verify`) already passed on the exact commit so `npm run verify` does not run twice.
5. **Never hand-guess `~/.config/pol/zuchiangmai.com.env`**: Omitting `HANDLES=on`, `SOLA_INTAKE=on`, or `V02_*` silently disables subdomain handles, Social Layer intake, or V0.2 resident migration on production. Always verify zero unintended diff against live `/srv/pol/deploy/zuchiangmai.com/layer.rendered.json` first (Step 2).
6. **Default to classic desktop everywhere; gate experimental desk themes behind Developer mode**: All sites (`polis.exe.xyz` and `zuchiangmai.com`) must default to the classic desktop (`pol.classic`) and keep `@pol/ui-widgets` and `now` deferred in on-demand `assets/routes/` chunks (`apps/web/test/chunks.test.ts` enforces this) so regular users pay zero eager boot cost and only unlock the Theme switcher (`pol.pages`, `pol.now`) after turning on Developer mode in Settings. When deploying a cherry-picked `release/v0.3.x` commit instead of `main` HEAD, record it on `main` via `git merge -s ours` first and pass `--commit <40-hex>` to `deploy/zuchiangmai.com/deploy.sh`.

## 1. Primary path: GitHub Actions cloud deploy (`deploy-production.yml`)

When releasing the commit already verified on preview (`https://polis.exe.xyz/version.json`) or a verified `main` SHA, trigger the approval-gated cloud workflow instead of uploading over a laptop VPN:

```sh
gh workflow run deploy-production.yml --repo zuchiangmai/pol -f action=deploy
# Or target a specific verified main commit:
# gh workflow run deploy-production.yml --repo zuchiangmai/pol -f action=deploy -f ref=<40-hex>
```

The `plan` job verifies `origin/main`, `CI / Verify`, and live preview (`scripts/prod-gate.ts`), then pauses for owner approval in GitHub Environment `production`. Once approved, the `deploy` job deploys from GitHub's datacenter runner with `--skip-verify --auto-rollback`. Follow the run with `gh run list --repo zuchiangmai/pol --workflow deploy-production.yml --limit 3` and `gh run watch <run-id>`, then jump straight to **Step 5 (Post-deploy health verification)** and **Step 6 (Tag & GitHub Release)**.

## 2. Fallback path: local `deploy.sh` (only when cloud workflow cannot be used)

Use a clean `main` checkout or dedicated release worktree (never `git reset` another session's dirty checkout):

```sh
pgrep -fl "deploy/zuchiangmai.com/deploy.sh" || echo "NO_ACTIVE_DEPLOY"
ssh -o ControlMaster=no -o ControlPath=none sibian-os.exe.xyz 'sudo -n true && echo "sudo_ok" && readlink -f /srv/pol'

git checkout main
git fetch origin --tags
git pull --ff-only origin main
test -z "$(git status --porcelain)" && echo "TREE_CLEAN"
```

Confirm `HEAD` (`git rev-parse --short=12 HEAD`) differs from the live `/srv/pol` symlink target. If any workspace package under `packages/*` or `market/*` is missing from `node_modules`, run `npm ci` so `npm run verify` matches `package-lock.json`.

## 2. Verify `~/.config/pol/zuchiangmai.com.env` against live `layer.rendered.json`

Reconstruct or verify `$HOME/.config/pol/zuchiangmai.com.env` from the live `/srv/pol/deploy/zuchiangmai.com/layer.rendered.json` and confirm exact round-trip parity:

```sh
TMP_SYNC=$(mktemp -d /tmp/pol-env-sync.XXXXXX)
ssh -o ControlMaster=no -o ControlPath=none sibian-os.exe.xyz 'sudo cat /srv/pol/deploy/zuchiangmai.com/layer.rendered.json' > "$TMP_SYNC/live-layer.json"
LIVE_SHA=$(ssh -o ControlMaster=no -o ControlPath=none sibian-os.exe.xyz 'basename "$(readlink -f /srv/pol)"')
git show "${LIVE_SHA}:deploy/zuchiangmai.com/layer.json" > "$TMP_SYNC/live-template.json"
node scripts/render-layer.ts "$TMP_SYNC/live-template.json" "$HOME/.config/pol/zuchiangmai.com.env" --site https://zuchiangmai.com > "$TMP_SYNC/check-live.json"
diff -u "$TMP_SYNC/live-layer.json" "$TMP_SYNC/check-live.json" && echo "BASE_LAYER_EXACT_MATCH"
node scripts/render-layer.ts deploy/zuchiangmai.com/layer.json "$HOME/.config/pol/zuchiangmai.com.env" --site https://zuchiangmai.com > "$TMP_SYNC/check-head.json"
diff -u "$TMP_SYNC/live-layer.json" "$TMP_SYNC/check-head.json" || true
rm -rf "$TMP_SYNC"
```

- `BASE_LAYER_EXACT_MATCH` **must** print. If `check-live.json` differs from `live-layer.json` (for example, `~/.config/pol/zuchiangmai.com.env` is missing or stale), reconstruct `~/.config/pol/zuchiangmai.com.env` from `live-layer.json` + `/etc/systemd/system/pol.service` (`User=`) + `/srv/pol-data/city.json` (`did`) until `BASE_LAYER_EXACT_MATCH` holds, or stop and ask the owner.
- Any diff in `check-head.json` must match only intentional `deploy/zuchiangmai.com/layer.json` commits between `LIVE_SHA` and `HEAD`.

## 3. Dry-run verification (`--dry-run`)

```sh
deploy/zuchiangmai.com/deploy.sh --dry-run
```

Confirm exit code `0` and trailing `dry run: nothing was sent to the machine`. If `npm run verify` fails, fix forward via a normal PR ([pol-pr](../pol-pr/SKILL.md) → [pol-merge](../pol-merge/SKILL.md)), fast-forward `main`, and re-run.

## 4. Deploy to `zuchiangmai.com` (local fallback)

Since Step 3 (`--dry-run`) or CI `Verify` already verified this exact commit, pass `--skip-verify` so `npm run verify` does not run twice:

```sh
deploy/zuchiangmai.com/deploy.sh --skip-verify
```

Wait for `== <sha12> is live at https://zuchiangmai.com; the previous release stays for: deploy/zuchiangmai.com/rollback.sh`.

If the post-switch check fails or the service crash-loops, roll back to `/srv/pol-previous` with `deploy/zuchiangmai.com/rollback.sh` (**never** `--to-v02`), do **not** tag a release, and report the failure.

## 5. Post-deploy health verification

```sh
curl -fsS https://zuchiangmai.com/version.json && echo
curl -fsS https://zuchiangmai.com/.well-known/pol-city && echo
curl -sS -o /dev/null -w "handle route http=%{http_code}\n" https://test.zuchiangmai.com/.well-known/zu-did
node scripts/release-smoke.ts head https://zuchiangmai.com
ssh -o ControlMaster=no -o ControlPath=none sibian-os.exe.xyz '
  echo "live: $(readlink -f /srv/pol)"
  echo "prev: $(readlink -f /srv/pol-previous)"
  systemctl show pol pol-iroh-relay -p Id -p ActiveState -p SubState -p NRestarts
'
```

Confirm `version.json` names `HEAD`, `handle route` answers `200` or `404` (never connection/TLS error), `release-smoke.ts head` prints `ok`, and `NRestarts=0` on both units.

## 6. Tag `v0.3.x` and publish GitHub Release

Increment only the patch number (`v0.3.x` → `v0.3.<x+1>`; never edit `package.json`).

Write structured release notes in the `v0.3.19` house style instead of raw `--generate-notes` PR dumps:

1. Inspect the commits and PRs included since `$PREV_TAG` (`git log --first-parent --stat "${PREV_TAG}..HEAD"` and `gh pr view <num>`).
2. Write `/tmp/pol-release-notes.md` (outside the repository) with these sections:
   - `## Pol $NEXT_TAG` followed by one executive-summary paragraph naming `$NEXT_TAG`, `$SHA12`, PR count since `$PREV_TAG`, and the headline user-facing and platform changes.
   - `### Highlights` — bullet groups by feature/subsystem (`- **Topic** (\`<sha9>\` #<pr>, ...):`), each with concrete sub-bullets covering what changed, key packages/routes, and user or operational impact.
   - `### Checked on this release` — concrete observed verification facts from this deploy (test/precache counts, side-port & live-port smoke checks, `version.json`, `pol-city`, handle route, `NRestarts=0`, V0.2 upgrade summary, and preview verification). Never fabricate numbers.
   - `### Rolling back` — note `deploy/zuchiangmai.com/rollback.sh` returns `/srv/pol` to `$PREV_TAG` (`<prev-sha12>`), plus any storage/data migration caveats (or state that no storage layout migration occurred).
   - `Full Changelog: https://github.com/zuchiangmai/pol/compare/${PREV_TAG}...${NEXT_TAG}`.
3. Tag and publish with `--notes-file`:

```sh
PREV_TAG=$(git tag --list 'v0.3.*' --sort=-v:refname | head -n 1)
NEXT_PATCH=$(( ${PREV_TAG##*.} + 1 ))
NEXT_TAG="v0.3.${NEXT_PATCH}"
UPPER_TAG="V0.3.${NEXT_PATCH}"
SHA12=$(git rev-parse --short=12 HEAD)
DEPLOY_DATE=$(date +%Y-%m-%d)

git tag -a "$NEXT_TAG" -m "pol $UPPER_TAG — deployed to zuchiangmai.com on $DEPLOY_DATE (release $SHA12)" HEAD
git push origin "$NEXT_TAG"
gh release create "$NEXT_TAG" \
  --repo zuchiangmai/pol \
  --verify-tag \
  --title "$NEXT_TAG" \
  --notes-file /tmp/pol-release-notes.md
rm -f /tmp/pol-release-notes.md
```

Publishing a `v0.3.x` GitHub Release automatically triggers `.github/workflows/release-cli.yml` (attaching standalone `pol-cli.tgz` and `pol-cli.tgz.sha256` to the release). The production agent base VM (`pol-agent-base`) refreshes automatically on `main` via `.github/workflows/refresh-agent-vm.yml` after `pol-agent-base-preview` succeeds.

Report the live `version.json` SHA, smoke results, and GitHub Release URL to the owner.
