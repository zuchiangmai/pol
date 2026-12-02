# polis.exe.xyz

Public preview of `pol`: the device web page and the host share a single origin at https://polis.exe.xyz, backed by the test `did:zu` directory and city index at https://devplc.zuzalu.ink (`deploy/devplc.zuzalu.ink/`). The VM runs on `exe.dev` under the name `polis` (`exe.dev` VM names require at least 5 characters, so `pol` cannot be used), tagged with `zuzalu` and `seas4` (local SSH keys scoped to `seas4` connect through that tag).

## What Version Is Live

Open https://polis.exe.xyz/version.json to inspect the full commit SHA, UTC build timestamp, and whether the build carried tracked uncommitted edits. This file is revalidated on every request and is never served from a service worker cache.

```bash
node scripts/release-smoke.ts check https://polis.exe.xyz --directory https://devplc.zuzalu.ink --headers --commit <full-sha>
```

## Deploying from a Laptop

Run `deploy/polis.exe.xyz/deploy.sh` from a clean checkout with build dependencies installed and SSH access to the preview VM. `build.sh` packages the current commit and built site into a `.tar.gz`; `ship.sh` hands it to the account owning `/srv/pol-releases`; `install.sh` installs that release's production dependencies and switches `/srv/pol` to it. If the VM is rebuilt from scratch, create `/srv/pol-data` owned by `exedev` first.

A directory in `.incoming` only counts as an installed release once its dependencies finish installing. Fresh installs require at least 1 GiB of free disk space. Five installed releases are retained, always preserving the current and previous ones. Switching applies the target release's nginx, systemd, and relay configs while carrying forward built `/assets/` still requested by open tabs: everything from the previous release plus carried builds up to 7 days old. Deployments serialize on a machine-wide lock and replace only code and configuration.

After switching, `install.sh` waits for the host and runs version verification plus read-only smoke checks against local nginx (`http://127.0.0.1:8000`, where `exe.dev`'s proxy forwards public traffic). If checks fail, it switches back to the prior release, re-verifies, and exits non-zero. If a switch is interrupted, the next switch recovers using `.pending-switch.json`. `.last-deploy.json` records the final outcome.

On-machine checks do not hit the public hostname because `exe.dev` maps `polis.exe.xyz` in `/etc/hosts` to the VM's local IP without HTTPS. Run the command in the previous section from outside the VM to verify the public endpoint.

### Manually Switching to an Installed Release

Run on the preview VM. Rollback requires compatibility with the current `/srv/pol-data` state (data is not rolled back; if an older release cannot read current data, restore from a snapshot per the backup section below).

```bash
owner=$(stat -c %U /srv/pol-releases)
cd / && sudo -u "$owner" -H bash /srv/pol/deploy/polis.exe.xyz/install.sh switch /srv/pol-previous
```

You can also pass a specific release directory path as the final argument. If the currently live release predates the script split, run the same command from the `main` checkout used at the time.

## CI Release Artifacts

Hosted `Verify` runs independently on every push to `main` (PR runs still cancel superseded runs). Only passing `main` runs upload a release artifact `pol-release-<SHA>` containing the `.tar.gz` for that SHA, retained for one day.

## Automatic Deploys and Actions Rollback

Once CI passes on `main`, `Deploy preview` runs on the self-hosted preview runner. It resolves the newest CI-verified commit on `main` and checks ancestry against the live release; even if queued workflow runs supersede each other out of CI completion order, the surviving run selects its target by commit ancestry so an older commit never overwrites a newer descendant. Consumed artifacts are deleted after installation or skip; unconsumed ones expire after one day.

To deploy or roll back to a specific commit, go to Actions -> Deploy preview -> Run workflow, select `main`, and enter the full SHA (commits outside `main` are rejected). Retained releases on the VM switch directly; evicted commits are rebuilt on a hosted runner from that commit's tree (subject to historical dependencies and build tooling still resolving). Both Actions paths share a workflow-level concurrency group and acquire the same machine lock as laptop deploys. If a concurrent laptop deploy evicts a retained release right as a manual workflow selects it, re-run the workflow to trigger a historical rebuild.

The workflow summary records the selected, deployed, replaced, and live SHAs, smoke check status, rollback status, and latest backup timestamp. Rolled-back runs still exit red so failures notify the actor. Jobs queue while the preview runner is briefly offline (rebuilds are required if queued past the 1-day artifact retention). Disabling the workflow turns off both automatic and manual Actions deploys while leaving laptop deploys available. Initial rollout and acceptance steps are in [RUNBOOK.md](RUNBOOK.md).

## Registering the Runner on the Preview Machine

Performed by the repository owner or operator. Production runs on a separate machine and never uses this runner. The preview runner requires Node 22, GNU `tar`, `flock`, and `unzip` to unpack and serialize installations.

1. Create the dedicated system account on the preview VM: `sudo useradd --system --user-group --create-home --home-dir /var/lib/pol-deploy --shell /usr/sbin/nologin pol-deploy`. Verify its password is locked and interactive login is disabled.
2. From a reviewed `main` checkout on a laptop, run `deploy/polis.exe.xyz/runner-setup.sh sudoers`. It validates with `visudo` and installs an exact command allowlist. Re-run this step whenever the privileged command list in `install.sh` changes. Because the runner installs systemd and nginx configs from releases it unpacks, anyone able to dispatch jobs to this runner shares the preview VM's root trust boundary.
3. With no deploy running, transfer ownership of files and subdirectories inside `/srv/pol-releases` to `pol-deploy`, changing `/srv/pol-releases` itself last. Keep read access for `exedev` and leave `/srv/pol-data` owned by `exedev`. On a fresh VM: `sudo install -d -o pol-deploy -g pol-deploy -m 0755 /srv/pol-releases`.
4. Under repository Settings -> Actions -> Runners -> New self-hosted runner, select Linux and the VM's architecture. Download and verify the SHA-256 checksum, then register under `/var/lib/pol-deploy/actions-runner` as `pol-deploy` using the one-time token with `--name polis --labels polis-preview --no-default-labels --replace`.
5. In the runner directory, run `sudo ./svc.sh install pol-deploy` and `sudo ./svc.sh start`. Configure `needrestart` per GitHub's Ubuntu runner guide so unattended upgrades do not restart the runner mid-job. Reboot to verify the service comes back enabled as `pol-deploy` and appears `Idle` on GitHub with only the `polis-preview` label.
6. Verify fork PR workflows require approval / are restricted, confirm production does not share this machine, and record repository runner access settings. Repeat these steps if the VM is recreated; to re-register in place, stop and uninstall the service, remove the old registration token, and register again under the same name.

## Resetting to the Rehearsal Baseline

```bash
deploy/polis.exe.xyz/reset.sh
```

Resets the preview environment to the upgrade rehearsal starting point using the latest `main` code: a freshly created city with V0.2 data imported and zero resident migrations yet. It verifies `HEAD` matches `origin/main`, stops the host, renames `/srv/pol-data` to `/srv/pol-data.reset-<timestamp>` (retaining only the newest reset backup; if `/srv/pol-data` has no `city.json`, an earlier reset failed before city creation, so the previous `.reset-*` backup is preserved untouched), and runs `deploy.sh --no-rollback`. The host boots on an empty directory, creates a new city, imports V0.2 data from `/srv/pol-upgrade`, prints the import report, and exits non-zero on any failure.

Reset deploys run with **no rollback** (`--no-rollback`): the previously live release ran against the data directory that was just moved aside, so rolling back to it on an empty directory would create an unintended city. If the new release fails health checks, it stays up, `reset.sh` exits non-zero before printing the import report with `preview: unhealthy, and not rolled back, as this run was told (--no-rollback): ...`, and `.last-deploy.json` records `state: "no-way-back"` and `noRollback: true` (or `live already before this run` if `HEAD` was already the live release). Inspect `journalctl -u pol`, fix the problem, and run `reset.sh` again. Restoring the pre-reset state requires manually moving the `.reset-*` data directory back and switching releases.

`/srv/pol-upgrade` (V0.2 data and roster) and the rehearsal override (`pol.service.d/rehearsal.conf`) are left untouched. Every reset creates a new `did:zu` city DID.

The shared test directory `devplc.zuzalu.ink` is wiped at the same time (after backing up to `/srv/plc-backups` on that VM), leaving only the new city in the directory. Because the test directory is shared across test deployments, wiping it also removes the city and identities of `polis2.exe.xyz`, which must be reset separately. Pass `--keep-directory` to leave the directory untouched (previous rehearsal cities will remain visible in the city index).

Browser storage from earlier rounds is outside the script's reach: clear site data for `polis.exe.xyz` or open an incognito window after resetting.

This script is strictly for manual operator execution. If `CI` or `GITHUB_ACTIONS` is set in the environment (including on self-hosted runners), `not-under-ci.sh` aborts immediately before anything runs, and no workflow references `reset.sh` (enforced by `scripts/reset-guard.test.ts`).

## Test Data

Real resident data is never placed on preview. `scripts/preview-seed.ts` creates six test identities, names the city, and writes four sample events for manual post-merge smoke testing. Everything written consists of normal signed records in `/srv/pol-data` that persist across deploys. Run the script manually from a laptop once; neither deploys nor workflows invoke it.

| Handle (for sign-in) | Card Display Name | Standing in City | Purpose |
|---|---|---|---|
| `test-coordinator` | Test Coordinator | Resident, Coordinator | Approve join requests, appoint curators, edit city card and admission policy |
| `test-curator` | Test Curator | Resident, Curator | Review submitted events |
| `test-host` | Test Event Host | Resident | Create events and approve RSVPs; hosts the four sample events |
| `test-attendee` | Test Attendee | Resident | Register for events |
| `test-applicant` | Test Applicant | Pending applicant | Leaves an open join application for coordinators to review |
| `test-visitor` | Test Visitor | Visitor | Verify what non-residents can see and do |

Four sample events are seeded: approved (with one attendee), pending review, rejected (with reason), and approval-required registration (one approved, one pending). City admission is set to `manual`, so newly created identities require coordinator approval to join.

To sign in: open https://polis.exe.xyz/recover, enter one of the handles above, and paste its recovery key from the file written by `--doc` (kept outside the repository and shared directly with testers). Avoid sharing one test identity across simultaneous testers: signing in via recovery key appends a new device signing key in the directory (evicting the oldest once 10 keys are reached), and concurrent sessions on the same identity share and mutate private synced state.

```bash
mkdir -p ~/.config/pol
node scripts/preview-seed.ts identities ~/.config/pol/preview-test-identities.json
node scripts/preview-seed.ts seed https://polis.exe.xyz --directory https://devplc.zuzalu.ink \
  --identities ~/.config/pol/preview-test-identities.json --doc ~/.config/pol/preview-test-accounts.md
```

The first command generates the identity file (or reads it unchanged if already present) and prints the coordinator's DID. Because the city only auto-appoints DIDs listed in `appoint`, that DID must be present in `layer.json`'s `appoint` array and deployed (`did:zu:4bw5f7yb3hbtp3azciwgym62` is currently configured); otherwise the second command stops with instructions. When the rehearsal drop-in (`pol.service.d/rehearsal.conf`) is active, city config comes from `/srv/pol-upgrade/simulate.json`, so list the DID in `appoint` there instead.

Re-running `seed` is idempotent and fills in only missing items without re-signing existing records or reverting manual test edits. After a city reset or `/srv/pol-data` replacement, run `seed` again to populate the new city with the same identities and recovery keys. If the identity file is lost, generate a new batch, update `appoint`, and rebuild the city if the old handles were already claimed there.

### Running Locally

The same script can seed a local development city using your own local identity file (`.dev-data/` is gitignored):

```bash
mkdir -p .dev-data
node scripts/preview-seed.ts identities .dev-data/test-identities.json
```

Put the printed coordinator DID into `.dev-data/test-city.json` (config patches replace the whole `config` object on `cities`, so include the standard dev fields too):

```json
{
  "source": "test-data",
  "patches": [
    {
      "op": "config",
      "id": "cities",
      "config": { "keyFile": ".dev-data/city.json", "create": true, "endpoint": "http://localhost:4102", "admit": "open", "appoint": ["<printed-did>"] }
    }
  ]
}
```

```bash
npm run dev -- --patch .dev-data/test-city.json
npx vite apps/web --port 4102 --strictPort
node scripts/preview-seed.ts seed http://127.0.0.1:4100 --directory http://127.0.0.1:4101 \
  --identities .dev-data/test-identities.json --doc .dev-data/test-accounts.md --site http://localhost:4102
```

Run the first two commands in separate terminals, then sign in at http://localhost:4102/recover using the handles and recovery keys in `.dev-data/test-accounts.md`.

## Data Backups

`pol-backup.timer` runs daily at 20:30 UTC on the preview VM (catching up after boot if missed). It uses SQLite's online backup API, hardlinks unchanged regular files across snapshots, and retains seven snapshots. Snapshots include the city's key file (`city.json`) and are readable only by the data user (`exedev`). Shared test directory state, browser keys, and other VMs are not part of this backup.

### Installing or Updating Backups

On the preview VM, install the backup script from a reviewed release into a fixed root-owned path (repeat when updating `data-backup.ts`):

```bash
sudo install -d -o root -g root -m 0755 /usr/local/lib/pol-preview
sudo install -m 0644 /srv/pol/scripts/data-backup.ts /usr/local/lib/pol-preview/data-backup.mts
sudo install -d -o exedev -g exedev -m 0755 /srv/pol-backups
sudo cp /srv/pol/deploy/polis.exe.xyz/pol-backup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pol-backup.timer
sudo systemctl start pol-backup.service
cat /srv/pol-backups/last.json
```

`last.json` records the latest run status, any error, and the latest snapshot timestamp. Check timer schedule with `systemctl list-timers pol-backup.timer` and failure details with `systemctl status pol-backup.service` and `journalctl`.

### Restoring

Restore as `exedev` into an empty directory first, boot an isolated host instance to verify the city and records, and only then stop `pol`, move the old `/srv/pol-data` aside, move the verified restore into `/srv/pol-data`, and start `pol`.

```bash
tool=/usr/local/lib/pol-preview/data-backup.mts
snapshot=/srv/pol-backups/<utc-timestamp>
node "$tool" verify "$snapshot"
node "$tool" restore "$snapshot" <empty-dir>
```

Locally, `scripts/rehearse-release.sh` snapshots a running host, boots a second host from the restored directory, and verifies it. CI unit tests cover retention pruning, disk-space checks, switch/rollback decisions, and online SQLite backup/restore.

## How Files Are Served

| Path | When Missing | Caching |
|---|---|---|
| `/assets/` | `404` (never falls back to `index.html`) | 1 year, `immutable` (content-hashed filenames) |
| `/market/` | `404` | Revalidate every time (`no-cache`) |
| `/sw.js`, `/precache.json` | | Revalidate every time (`no-cache`) |
| `/version.json` | `404` (never falls back to `index.html`) | Revalidate every time (`no-cache`) |
| App routes (`/`, `/@name`, etc.) | Proxies to the host (`/.well-known/pol-head/page`, zumind 0173) so `<head>` is filled from the city's card; falls back to static built `index.html` if connection takes >1s, response takes >3s, or status is not `200` | Revalidate every time (`no-cache`) |
| `/robots.txt`, `/sitemap.xml` | Served by the host; `404` if the host does not answer (never falls back to `index.html`) | Revalidate every time |

Scripts, stylesheets, JSON, CBOR query responses (`application/cbor` on `zu-recs`), and WebAssembly (`application/wasm`, e.g. the 34 MB podcast noise-suppression model, ~13.5 MB gzipped) are compressed with gzip; content-addressed blobs and `zu-diff` payloads (`application/octet-stream`) are not compressed. All three deployment nginx configs keep identical `gzip_types` (enforced by `scripts/nginx-gzip.test.ts`).

## What Runs on the Machine

| Path | Answered By |
|---|---|
| `/` | nginx serves the built web app (`apps/web` -> `site/`); HTML navigations ask the host first per the table above |
| `/robots.txt`, `/sitemap.xml`, HTML `<head>` | Host `head` row (`packages/city-head`): fills title, description, and `og:` tags from the city card; `layer.json` sets `noindex: true` so preview stays out of search engines and `/sitemap.xml` lists no URLs |
| `/.well-known/` | Host: `pol --profile dev --patch deploy/polis.exe.xyz/layer.json` (systemd unit `pol`) |
| `/.well-known/pol-near` | Host same-network transfer (`near` row). nginx forwards `exe.dev`'s `X-Forwarded-For` unchanged so the host groups devices by its last hop. `/.well-known/pol-near/_access` returns `404` externally and is queried only by the local relay on `127.0.0.1` |
| `/relay`, `/ping` | Same-network `iroh` relay: systemd unit `pol-iroh-relay` listening on `127.0.0.1:3340`, reading the active release's `iroh-relay.toml` and checking every endpoint against the host's `_access` |
| `/directory/...` | `308` redirect to `https://devplc.zuzalu.ink/...` so older cached builds predating 2026-11-20 still reach the test directory |

## iroh Relay

On every install, `install.sh` checks `/usr/local/bin/iroh-relay` and, if it is not version `1.3.0` (matching the device's `iroh` build), downloads `n0-computer/iroh` `v1.3.0` from GitHub and verifies its pinned SHA-256 before installing. On every switch (`activate`), it installs, enables, and restarts `pol-iroh-relay.service`, then verifies that `_access` rejects an unknown random endpoint.

## Headless Browser for Link Screenshots

The `shot` row (`packages/svc-shot`) uses a headless browser; `layer.json` points `browser` at `/opt/chrome-headless-shell-linux64/chrome-headless-shell` with `"sandbox": true` and leaves the service off by default (`"shot": false` in `switch.offer`) until a coordinator enables it in Embassy under Host Services.

On every new release install (skipped on switch/rollback), `install.sh` installs any missing system libraries and CJK/emoji fonts (`SHELL_PACKAGES`) via `apt-get`, downloads Chrome for Testing's `chrome-headless-shell` zip at `SHELL_VERSION` if `.pol-version` does not match `SHELL_VERSION` + `SHELL_SHA256` or the binary fails to start, verifies `SHELL_SHA256`, and copies it into `/opt/chrome-headless-shell-linux64` as root. It then runs `about:blank` through `--dump-dom` just as `packages/svc-shot` does on startup: first without sandbox (aborting on failure), and when `sandbox` is `true` in `layer.json`, again with sandbox enabled. Because Chromium's sandbox requires unprivileged user namespaces and Ubuntu 24.04+ restricts them via AppArmor (`kernel.apparmor_restrict_unprivileged_userns = 1`), `install.sh` installs and loads `/etc/apparmor.d/pol-chrome-headless-shell` (granting `userns` only to that binary) when that sysctl is `1`. If the sandboxed check still fails, `install.sh` aborts with instructions for the owner either to allow unprivileged user namespaces on the VM (`unshare --user --map-root-user --net --pid --fork true`) or explicitly set `"sandbox": false` on `shot` in `layer.json` (which would expose files readable by `exedev`, including the preview city key, if the browser were compromised).

Because browser setup adds five `sudo` subcommands (`browser-clear`, `browser-copy`, `browser-packages`, `browser-apparmor-copy`, `browser-apparmor-load`), refresh the runner's sudoers policy from a reviewed `main` checkout (`deploy/polis.exe.xyz/runner-setup.sh sudoers`) whenever those commands change so automated deploys pass `install.sh allowed`.

## Constraints

- Since 2026-11-20, both host and web page use the test directory https://devplc.zuzalu.ink, with local `devdir` and `city-index` disabled. Operations previously stored in `/srv/pol-data/directory.jsonl` (preserved on disk) were replayed into the test directory on that date so prior preview identities remain valid. Production `plc.zuzalu.ink` is never used here.
- `layer.json` sets `dev: false` on the host: `did:web:localhost` identities and `.localhost` handles are rejected.
- The host operates one city (`cities`) whose key at `/srv/pol-data/city.json` is generated on first boot and preserved across releases. Initial admission is `open` for preview convenience (never in production) and can later be changed by coordinators in Embassy. Initial city name `zutest` and initial `appoint` coordinator DIDs in `layer.json` (zumind 0141) apply lazily without revoking offices when removed; once named, coordinators update the city name, description, and logo via Embassy (`pol/card` -> `pol/city`).
