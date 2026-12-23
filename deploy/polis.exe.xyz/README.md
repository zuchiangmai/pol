# polis.exe.xyz

Public preview of `pol` at https://polis.exe.xyz (VM: `polis` on `exe.dev`, tagged `zuzalu`/`seas4`), backed by the test directory https://devplc.zuzalu.ink (`deploy/devplc.zuzalu.ink/`). Never uses production `plc.zuzalu.ink` or real resident data.

## Live Version & Automatic Deploys

Inspect https://polis.exe.xyz/version.json (`no-cache`) or run from outside the VM:

```sh
node scripts/release-smoke.ts check https://polis.exe.xyz --directory https://devplc.zuzalu.ink --headers --commit <full-sha>
```

Merging to `main` passes `CI / Verify`, uploads `pol-release-<SHA>`, and triggers `Deploy preview` on the self-hosted runner (`pol-deploy` account, label `polis-preview`). The host runs with `--profile host` and production systemd hardening. Failed health checks roll back automatically and record the commit in `/srv/pol-releases/.failed-releases.json` so later automatic runs never re-activate it. To switch to or retry another `main` SHA manually (clearing its failed marker), run **Actions -> Deploy preview -> Run workflow** with the full SHA, or on the VM:

```sh
owner=$(stat -c %U /srv/pol-releases)
cd / && sudo -u "$owner" -H bash /srv/pol/deploy/polis.exe.xyz/install.sh switch /srv/pol-previous
```

Whenever privileged commands in `install.sh` change (including `shot` browser setup), refresh sudoers from a reviewed `main` checkout: `deploy/polis.exe.xyz/runner-setup.sh sudoers`.

## Resetting to the Rehearsal Baseline

Manual operator command only (`not-under-ci.sh` blocks CI; enforced by `scripts/reset-guard.test.ts`):

```sh
deploy/polis.exe.xyz/reset.sh                  # resets polis.exe.xyz and wipes devplc.zuzalu.ink (also clears polis2.exe.xyz)
deploy/polis.exe.xyz/reset.sh --keep-directory # keeps devplc.zuzalu.ink untouched
```

Moves `/srv/pol-data` aside to `/srv/pol-data.reset-<timestamp>`, runs `deploy.sh --no-rollback`, creates a new city DID, and imports V0.2 data from `/srv/pol-upgrade`. Clear browser site data afterward.

## Test Data

Seed the six synthetic test identities (`test-coordinator`, `test-curator`, `test-host`, `test-attendee`, `test-applicant`, `test-visitor`) and sample events once per city reset (idempotent; coordinator DID must appear in `layer.json` `appoint`):

```sh
mkdir -p ~/.config/pol
node scripts/preview-seed.ts identities ~/.config/pol/preview-test-identities.json
node scripts/preview-seed.ts seed https://polis.exe.xyz --directory https://devplc.zuzalu.ink \
  --identities ~/.config/pol/preview-test-identities.json --doc ~/.config/pol/preview-test-accounts.md
```

Sign in at https://polis.exe.xyz/recover with the handle and recovery key from the generated `--doc` file. Avoid sharing one test identity across simultaneous testers.

For local dev (`npm run dev -- --patch .dev-data/test-city.json` + `npx vite apps/web --port 4102 --strictPort`):
```sh
node scripts/preview-seed.ts identities .dev-data/test-identities.json
node scripts/preview-seed.ts seed http://127.0.0.1:4100 --directory http://127.0.0.1:4101 \
  --identities .dev-data/test-identities.json --doc .dev-data/test-accounts.md --site http://localhost:4102
```

## Backups & Restore

`pol-backup.timer` runs daily at 20:30 UTC as `exedev` into `/srv/pol-backups` (7 snapshots, hardlinked, includes `city.json`). Check `/srv/pol-backups/last.json`.

```sh
tool=/usr/local/lib/pol-preview/data-backup.mts
snapshot=/srv/pol-backups/<utc-timestamp>
node "$tool" verify "$snapshot"
node "$tool" restore "$snapshot" <empty-dir>
```

Re-install `/usr/local/lib/pol-preview/data-backup.mts` from `/srv/pol/scripts/data-backup.ts` whenever `data-backup.ts` changes.

## Rebuilding the Preview VM

1. **Runner account & sudoers**:
   ```sh
   sudo useradd --system --user-group --create-home --home-dir /var/lib/pol-deploy --shell /usr/sbin/nologin pol-deploy
   sudo install -d -o pol-deploy -g pol-deploy -m 0755 /srv/pol-releases
   sudo install -d -o exedev -g exedev -m 0755 /srv/pol-data /srv/pol-backups
   ```
   From a reviewed `main` checkout on a laptop, run `deploy/polis.exe.xyz/runner-setup.sh sudoers`. Register the GitHub Actions runner under `/var/lib/pol-deploy/actions-runner` as `pol-deploy` with `--name polis --labels polis-preview --no-default-labels --replace`, then `sudo ./svc.sh install pol-deploy && sudo ./svc.sh start`.
2. **Backup timer**:
   ```sh
   sudo install -d -o root -g root -m 0755 /usr/local/lib/pol-preview
   sudo install -m 0644 /srv/pol/scripts/data-backup.ts /usr/local/lib/pol-preview/data-backup.mts
   sudo cp /srv/pol/deploy/polis.exe.xyz/pol-backup.{service,timer} /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now pol-backup.timer
   ```

