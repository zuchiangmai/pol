# zuchiangmai.com

Production deployment for `pol` on https://zuchiangmai.com (VM: `sibian-os.exe.xyz`, city DID `did:zu:qhg2xyodgman7majdi4moqzt`, directory `https://plc.zuzalu.ink`). Day-to-day previews run on https://polis.exe.xyz (`deploy/polis.exe.xyz/`). Routine deploy and release steps live in [pol-release](../../.agents/skills/pol-release/SKILL.md).

## Machine Layout

| Path | Role |
|---|---|
| `/srv/pol-releases/<sha>/` | Immutable release (`git archive`, built `site/`, production `node_modules`, `layer.rendered.json`, `pol.service`) |
| `/srv/pol`, `/srv/pol-previous` | Atomic symlinks to active and previous releases |
| `/srv/pol-data/` | Persistent host data (`host.sqlite`, `blobs/`, `city.json`, `0700` owned by `SERVICE_USER`) |
| `/srv/pol-snapshots/` | Daily snapshots (7 retained, hardlinked) + `last.json` / `pushed.json`; contains `city.json` (treat as secret) |
| `/etc/systemd/system/pol{,-iroh-relay,-backup}.{service,timer}` | Host (`127.0.0.1:4100`), `iroh-relay` (`127.0.0.1:3340`), and daily 21:00 UTC backup |
| `/etc/nginx/sites-enabled/pol` | Port `8000` nginx behind platform TLS proxy (`locations.inc`, `handles.conf`, `/etc/nginx/conf.d/pol-limits.conf`) |

## Operator Values & Services

- **Values file**: `~/.config/pol/zuchiangmai.com.env` (template: `values.example.env`). Never commit operator env files; verify round-trip parity against live `/srv/pol/deploy/zuchiangmai.com/layer.rendered.json` via `scripts/render-layer.ts` and check `BACKUP_OFFSITE` against `/etc/systemd/system/pol-backup.service` before deploying.
- **Canonical garden host**: nginx serves `zuchiangmai.com` directly and `301`-redirects `/@*` on legacy hostnames (`sibian-os.exe.xyz`, `pol.4seas.xyz`) to `https://zuchiangmai.com$request_uri`, while keeping non-garden paths reachable for in-place V0.2 key upgrades.
- **Handles (`HANDLES=on`)**: Wildcard DNS `*.zuchiangmai.com` + wildcard cert route `<name>.zuchiangmai.com/.well-known/zu-did` to the host and `301`-redirect other paths to `https://zuchiangmai.com/@<name>`. The retired `test.zuchiangmai.com` host answers `410 Gone`.
- **Link screenshots (`shot`)**: Off by default in `switch.offer` until enabled in Embassy. Uses `/opt/chrome-headless-shell-linux64/chrome-headless-shell` (`SHELL_VERSION` / `SHELL_SHA256` pinned in `deploy.sh`; keep in sync with `deploy/polis.exe.xyz/install.sh`) with AppArmor profile `/etc/apparmor.d/pol-chrome-headless-shell` on Ubuntu 24.04+.
- **ZuTalk city service (`zutalk`)**: Enabled in `layer.json`; serves resident monthly quota, coordinator `talk/grant` extra quota, temporary live-caption keys, transcription, and translation directly at `/.well-known/zu-svc/zutalk/*` (legacy `zutalk.exe.xyz/grants` relay is off by default unless `zutalk.config.server` is set).
- **Never delete IndexedDB**: Neither `/sw.js`, nginx (`Clear-Site-Data`), nor deploy scripts may clear browser storage.

## Rehearsal, Release & Rollback

- **Local rehearsal**: `scripts/rehearse-release.sh` (runs entirely on `127.0.0.1` ephemeral ports).
- **Primary (GitHub Actions)** ([deploy-production.yml](../../.github/workflows/deploy-production.yml)): `gh workflow run deploy-production.yml --repo zuchiangmai/pol -f action=deploy`. `plan` verifies `origin/main` + `CI / Verify` + live preview (`scripts/prod-gate.ts`); `deploy` requires owner approval in `environment: production` (`PROD_SSH_KEY`, `PROD_SSH_KNOWN_HOSTS`, `PROD_VALUES_ENV`), restores cached `node_modules`, uploads over datacenter bandwidth, and auto-rolls back on post-switch smoke failure. Check live SHA at `https://zuchiangmai.com/version.json`.
- **Fallback (local deploy / rollback)** (owner order required):
  ```sh
  deploy/zuchiangmai.com/deploy.sh --dry-run
  deploy/zuchiangmai.com/deploy.sh --skip-verify --auto-rollback
  deploy/zuchiangmai.com/rollback.sh
  ```

## Backups & Restore

Inspect status: `sudo cat /srv/pol-snapshots/last.json /srv/pol-snapshots/pushed.json` and `systemctl list-timers pol-backup.timer`.

To enable offsite mirroring: generate an SSH key for `SERVICE_USER` (`sudo -u <SERVICE_USER> ssh-keygen -t ed25519 -N "" -f ~<SERVICE_USER>/.ssh/id_ed25519`), authorize it and populate `known_hosts` (`sudo -u <SERVICE_USER> ssh <user@host> true`), then set `BACKUP_OFFSITE=<user@host>:<path>/` in `~/.config/pol/zuchiangmai.com.env`.

To restore:
```sh
sudo systemctl stop pol
cd /srv/pol
sudo -u <SERVICE_USER> node scripts/data-backup.ts verify /srv/pol-snapshots/<time>
sudo -u <SERVICE_USER> node scripts/data-backup.ts restore /srv/pol-snapshots/<time> <empty-dir>
# swap <empty-dir> into /srv/pol-data (0700 owned by SERVICE_USER), then:
sudo systemctl start pol
```
