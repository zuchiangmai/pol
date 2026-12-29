---
name: pol-release
description: Release zuchiangmai.com only on an explicit production order from the owner this turn.
---

# Production release

[AGENTS.md](../../../AGENTS.md) governs. Stop without the owner's explicit order this turn. Cards, hooks and documentation never authorize deployment, SSH or manual rollback.

## 0. Before either path

- Check local processes, Actions and the remote deploy lock. Stop and report concurrent deployments. Never bypass locks. Resolve confirmed stuck cloud runs before local fallback (`gh run cancel <run-id> --repo zuchiangmai/pol`).
- Use only the stock script. No wrappers, cross-step SSH `ControlMaster`/`ControlPersist`, VPN, proxy or `~/.ssh/config` changes. On SSH failure check for contention read-only or report and stop. Never pass `--first`, `--fresh`, `--create-city` or `--to-v02`.
- Keep classic desktop default on both sites, experimental themes behind Developer mode and `@pol/ui-widgets` and `now` lazy (`apps/web/test/chunks.test.ts`).

```sh
pgrep -fl "deploy/zuchiangmai.com/deploy.sh" || echo "NO_ACTIVE_DEPLOY"
gh run list --repo zuchiangmai/pol --workflow deploy-production.yml --limit 5
ssh -o ControlMaster=no -o ControlPath=none sibian-os.exe.xyz 'sudo -n true && echo "sudo_ok" && readlink -f /srv/pol && (ls -la /srv/pol-releases/.deploy.lock 2>/dev/null || echo "NO_REMOTE_LOCK")'
```

## 1. GitHub Actions first

Use the verified preview commit or a specific verified main SHA:

```sh
gh workflow run deploy-production.yml --repo zuchiangmai/pol -f action=deploy
# Or target a specific verified main commit:
# gh workflow run deploy-production.yml --repo zuchiangmai/pol -f action=deploy -f ref=<40-hex>
```

`plan` checks main, CI Verify and preview via `scripts/prod-gate.ts`. Wait for production environment approval. Watch the run with `gh run watch <run-id> --repo zuchiangmai/pol`. On success skip to step 6. Use the deployed commit, not a moving branch tip, for verification and tagging.

## 2. Local fallback only if Actions is unavailable or for a cherry-picked release

Use a clean main checkout or dedicated release worktree. Never reset another session's tree. For a normal main release:

```sh
git checkout main
git fetch origin --tags
git pull --ff-only origin main
test -z "$(git status --porcelain)" && echo "TREE_CLEAN"
```

Confirm the target differs from the live symlink. Use `npm ci` if workspace dependencies are missing. For a cherry-picked release, first ensure the release commit is recorded on main via `git merge -s ours` through the normal PR process. Use its exact checkout and append `--commit <40-hex>` to both local script commands.

## 3. Verify local configuration

Never guess `~/.config/pol/zuchiangmai.com.env`. Check live parity including `HANDLES`, `SOLA_INTAKE`, `V02_*`, indexing and backups:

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
ssh -o ControlMaster=no -o ControlPath=none sibian-os.exe.xyz 'grep "data-backup.ts push" /etc/systemd/system/pol-backup.service'
grep -E '^(NOINDEX|BACKUP_OFFSITE)=' "$HOME/.config/pol/zuchiangmai.com.env" || true
```

Require `BASE_LAYER_EXACT_MATCH`. If stale, reconstruct from the live layer, `pol.service` user, `pol-backup.service` destination and `/srv/pol-data/city.json` DID, or stop and ask. Accept only intentional template changes in the HEAD diff. Require `NOINDEX` empty/off and `BACKUP_OFFSITE` matching the live backup unit; layer diff alone cannot verify backups.

## 4. Local dry run

Use the stock dry run. Append `--skip-verify` only if CI `Verify` already passed for this exact commit. Never run a separate full local verification.

```sh
deploy/zuchiangmai.com/deploy.sh --dry-run
```

Require exit zero and `dry run: nothing was sent to the machine`. Fix verification failures forward via [pol-pr](../pol-pr/SKILL.md) and repeat on the new target.

## 5. Local deployment

Require the successful dry run and verification of that same commit by the dry run or CI:

```sh
deploy/zuchiangmai.com/deploy.sh --skip-verify --auto-rollback
```

Wait for the target SHA to be live. On failure or auto-rollback, do not tag; report immediately. Manual rollback requires explicit owner authorization this turn and the original `deploy/zuchiangmai.com/rollback.sh` to `/srv/pol-previous`.

## 6. Post-deploy health verification

```sh
curl -fsS https://zuchiangmai.com/version.json && echo
curl -fsS https://zuchiangmai.com/.well-known/pol-city && echo
node scripts/release-smoke.ts head https://zuchiangmai.com
ssh -o ControlMaster=no -o ControlPath=none sibian-os.exe.xyz '
  echo "live: $(readlink -f /srv/pol)"
  echo "prev: $(readlink -f /srv/pol-previous)"
  systemctl show pol pol-iroh-relay -p Id -p ActiveState -p SubState -p NRestarts
'
```

Require `version.json` at the target SHA, the expected city, smoke `ok` and both units active with `NRestarts=0`. Stop on any mismatch.

## 7. Tag and publish the GitHub Release

Use a clean checkout at the verified live SHA and fetch tags. Bump only the tag patch, not package versions. Inspect first-parent history and PRs since the previous tag. Prepare `/tmp/pol-release-notes.md` in the `v0.3.19` style, not generated notes:

- `## Pol $NEXT_TAG`: summary, SHA, PR count and headline changes.
- `### Highlights`: group by topic, cite commits and PRs, explain concrete impact.
- `### Checked on this release`: only observed checks, counts, preview, smoke, city and restart results.
- `### Rolling back`: previous tag/SHA, rollback script and migration caveats.
- `Full Changelog: https://github.com/zuchiangmai/pol/compare/${PREV_TAG}...${NEXT_TAG}`.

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

The Release triggers CLI asset uploads; base VM refresh is separate. Report live SHA, smoke results and Release URL.
