# zuchiangmai.com

Production deployment files for `pol` V0.3: a single cutover on https://zuchiangmai.com replacing V0.2 (`sibian-os`), while routine day-to-day previews go to https://polis.exe.xyz (`deploy/polis.exe.xyz/`). Every script here runs from the operator's own machine; nothing changes in production unless an operator runs it. Follow [RUNBOOK.md](RUNBOOK.md) for cutover and release procedures.

## How V0.2 Ran

From the V0.2 repository (`serve.py`, `server/`, `scripts/node/`, `docs/agents/release.md`):

- Backend: Python (`~/serve.py` plus `~/server/`), listening directly on `0.0.0.0:8000` for both static pages and API routes with no nginx in front. Managed by `site.service` (`Type=notify`, running as the home-directory user).
- Static build in `~/site`; persistent state in `~/hub-data`: relay tag logs (`*.jsonl`), DID logs and witness keys (`did/`, where losing `witness.key` or `city.key` prevents updating migrated DIDs), blobs (`files/`), gardens and code sites (`sites/`), transparency log chain, and rosters.
- Same-network `iroh` relay: `iroh-relay.service` on `127.0.0.1:3340`, with `serve.py` proxying `/relay` WebSockets to it.
- TLS termination lives outside the VM: either the platform proxy forwarding HTTPS to `8000`, or Caddy installed via V0.2's `install.sh --caddy` (`reverse_proxy 127.0.0.1:8000`).
- Two full V0.2 nodes ran the same version behind an automated release controller (gates, build, sequential rollout, rollback).

Pre-cutover operator questions:

1. Which VM `zuchiangmai.com` points to, who controls DNS and TLS certificates, and whether HTTPS comes from the platform proxy or Caddy.
2. Whether the front proxy forwards `X-Forwarded-Proto` and preserves `Host`, and whether it imposes limits or timeouts on long-lived SSE streams or 100 MiB uploads.
3. Whether V0.3 installs in-place on the V0.2 VM (as assumed below) or on a separate VM (requiring a DNS switch instead of stopping V0.2's port).
4. SSH user, passwordless `sudo`, service username, actual path and size of V0.2's data directory, and remaining disk space.
5. What happens to the second V0.2 node after cutover (leave on V0.2 or switch too).
6. When and by whom V0.2's release controller is stopped (it runs on a separate shared VM).
7. Whether the production `did:zu` directory (`DID_DIRECTORY`) is online and accepting genesis operations.

### Read-Only Findings from 2026-11-19 (For Operator Review)

Verified strictly via platform VM listings, HTTP response headers, and V0.2 repository unit/release docs without logging into any machine:

- **Target VM**: `zuchiangmai.com`, `www.zuchiangmai.com`, and `pol.4seas.xyz` all point to `sibian-os.exe.xyz` on the platform; the second node `localfirst-city.exe.xyz` has no custom domain attached.
- **Four hostnames**: V0.2 served the full app directly on all three custom domains plus `sibian-os.exe.xyz` without redirecting (`canonical` only controlled outbound links). Residents' V0.2 keys live in IndexedDB on whichever origin they used. V0.3's nginx runs as `default_server` on port `8000`, answering all four hostnames so identities on each origin can upgrade in place without touching domain bindings. Installing V0.3 in-place on `sibian-os.exe.xyz` preserves access for anyone who used `sibian-os.exe.xyz` directly.
- **HTTPS front**: Platform proxy forwarding to port `8000`, matching `polis.exe.xyz` (identical headers; `zu-live` SSE held open 331s across 15s heartbeats without dropping; multi-MB V0.2 audio chunks already flowed through it).
- **Production directory**: `https://plc.zuzalu.ink` is online (`/_health` returns `200`, CORS allows direct browser submissions, `/export` empty prior to launch, resolver classifies unknown DIDs as unregistered). Genesis submission was deferred until owner sign-off because directory entries are permanent.
- **Release controller**: Runs on `multica-4seas.exe.xyz` (shared VM without shell access on the owner's platform account; requires that VM's owner to stop). Per V0.2's `docs/agents/release.md`, it only rolls out when a new V0.2 release exists and both nodes match the prior version; once `sibian-os.exe.xyz` switches to V0.3, it aborts and alerts rather than overwriting V0.3. Still stop it beforehand if possible, and do not merge to V0.2's `main` around cutover.
- **Draft values** (items marked *unverified* required SSH check): `PROD_SSH_HOST=sibian-os.exe.xyz`; `SERVICE_USER=exedev` (*unverified* platform default); `DID_DIRECTORY=https://plc.zuzalu.ink`; `V02_DATA_DIR=/home/exedev/hub-data` (*unverified*); `V02_UNITS=site.service iroh-relay.service`; `IROH_RELAY_BIN=/home/exedev/bin/iroh-relay` (*unverified*; `deploy.sh` downloads `1.3.0` if absent); `FIRST_COORDINATOR_DID` empty. `deploy.sh --dry-run --first --create-city` passed gates, `npm run verify`, build, and all three rendered layers on `67b56b1`.

## 2026-11-22 Cutover Log

Executed on 2026-11-22 upon explicit owner order following [RUNBOOK.md](RUNBOOK.md), immediately after a full rehearsal against a snapshot of production data with matching counts:

- `04:16` Off-machine pre-cutover copy of live V0.2 data (`~/pol-backups/zuchiangmai-v02-pre-...`).
- `04:18-04:20` `deploy.sh --first --create-city` (`4c81a0ed5514`): registered city `did:zu:qhg2xyodgman7majdi4moqzt` in `plc.zuzalu.ink`; side-port smoke passed; stopped V0.2 and backed up `/srv/pol-backups/v02-20261122T042014Z` (2,466 files, manifest verified, V0.2 data untouched); post-switch smoke all `ok`, `iroh-relay` `1.3.0` copied from V0.2, both V0.2 units `inactive` and `disabled`. Total downtime: ~1 minute.
- `04:22` Re-verified backup, mirrored off-machine, and exported roster: 63 members, 4 coordinators, 6 curators, 16 inviters, 361 listed calendar events.
- `04:23-04:24` `--import-dry-run`: 7,775 records, 0 refused; 4,827 archived (records minus non-public), 0 failed; 963 files; 361 listed events; default apps `archive`, `curate`, `embassy`, `events`, `live`, `plaza`; 4 city API keys and Social Layer credentials carried; prepared gardens read 9, carried 7.
- `04:24-04:25` `--layer-only` live import completed with identical counts.
- `04:26` `SOLA_INTAKE=on` via `--layer-only`: Social Layer automatic intake enabled.
- Handles: `HANDLES=on` (`*.zuchiangmai.com` wildcard DNS and `exe.dev` wildcard cert provisioned 2026-11-22), redirecting `logan.zuchiangmai.com` to `/@logan`. City handle (`cities.handle`) bound to `zuchiangmai.com` on 2026-11-29 (`<SITE_HOST>` in `layer.json`, `/.well-known/zu-did` answering city DID, `zu://zuchiangmai.com` in DID document `alsoKnownAs`).

## Machine Layout

| Path | Purpose | Written By |
|---|---|---|
| `/srv/pol-releases/<sha>/` | Immutable per-release directory: `git archive` source, built `site/`, production `node_modules` (`npm ci --omit=dev`), rendered `layer.rendered.json`, and `pol.service` | `deploy.sh` |
| `/srv/pol` | Symlink to the active release; switching releases atomically renames this symlink | `deploy.sh`, `rollback.sh` |
| `/srv/pol-previous` | Symlink to the previous release used by `rollback.sh` | `deploy.sh`, `rollback.sh` |
| `/srv/pol-data/` | Persistent host data across releases: per-author record stores, blobs, garden names, and city key `city.json` (`0700`, owned by `SERVICE_USER`) | `pol` host |
| `/srv/pol-backups/v02-<time>/` | Read-only V0.2 data backup with `MANIFEST.sha256` and `ABOUT` | `backup.sh` |
| `/srv/pol-snapshots/` | Daily snapshots of `/srv/pol-data` (7 retained, unchanged files hardlinked); `last.json` records snapshot status and `pushed.json` records offsite mirror status (`0700`, owned by `SERVICE_USER`; see "Backups") | `pol-backup.service` |
| `/etc/systemd/system/pol-backup.{service,timer}` | Runs `scripts/data-backup.ts run` daily at 21:00 UTC (04:00 Chiang Mai) and `rsync`s offsite when `BACKUP_OFFSITE` is set | `deploy.sh` (at switch) |
| `/etc/systemd/system/pol.service` | Host unit: `node apps/cli/src/main.ts --profile host --patch .../layer.rendered.json` on `127.0.0.1:4100` | `deploy.sh` |
| `/etc/systemd/system/pol-iroh-relay.service` | Same-network `iroh` relay on `127.0.0.1:3340` reading `/srv/pol/.../iroh-relay.toml`, gated by `/.well-known/pol-near/_access`; declares `Conflicts=iroh-relay.service` on the shared port | `deploy.sh`, `rollback.sh` |
| `/usr/local/bin/iroh-relay` | `iroh-relay` `1.3.0`: copied from `IROH_RELAY_BIN` if matching `1.3.0`, else downloaded from GitHub and verified against pinned SHA-256 | `deploy.sh` |
| `/etc/nginx/sites-enabled/pol` | `nginx.conf` on port `8000` (replacing V0.2's port): serves static files, proxies `/.well-known/`, HTML `<head>`, `/robots.txt`, and `/sitemap.xml` to the host, proxies `/relay` and `/ping` to `pol-iroh-relay`, preserves `X-Forwarded-For` on `/.well-known/pol-near`, and blocks external access to `/.well-known/pol-near/_access` (`404`) via release `locations.inc` | `deploy.sh` (at switch) |
| `/etc/nginx/sites-enabled/pol-smoke` | `nginx-smoke.conf` on `127.0.0.1:8090`, present only during pre-switch side-port smoke checks | `deploy.sh` (removed after check) |
| `/etc/nginx/conf.d/pol-limits.conf` | `limits.conf` per-IP rate limits for writes and login relay, shared by live and smoke servers | `deploy.sh` |
| `/etc/nginx/nginx.conf` | Distro config with `worker_connections` raised to at least `8192` and `worker_rlimit_nofile 65536` added | `deploy.sh` |

Putting nginx on port `8000` lets whatever terminates TLS in front (platform proxy or `Caddyfile`) stay unchanged across cutover.

## Comparison with Preview

Shared: single origin for web app and host; immutable `/assets/` caching with `no-cache` on HTML, `/sw.js`, and `/precache.json`; 7-day carried `/assets/` from prior releases; pinned Node version; per-release directory + atomic symlink switch; persistent `/srv/pol-data`.

| Aspect | Preview (`polis.exe.xyz`) | Production (`zuchiangmai.com`) |
|---|---|---|
| Profile | `dev` (with `devdir` and `city-index` disabled) | `host` plus `garden` row |
| `did:zu` directory | Test directory `https://devplc.zuzalu.ink` (plus `/directory/` `308` redirect) | Production `<DID_DIRECTORY>` directly; no `/directory/` redirect |
| DID methods | `did:zu` (`dev: false`) | `did:zu` (`dev: false`, no `did:web:localhost` or `.localhost` handles) |
| Names & handles | `/@name` only | `/@name`, plus `<name>.zuchiangmai.com` when `HANDLES=on` (see "Handles") |
| City creation | Auto-created on first boot (`create: true`) | `create: false`; created once via `--create-city` into `/srv/pol-data/city.json` |
| Admission | `open` | `manual` (coordinator approval) |
| Initial coordinator & city name | Hardcoded in `layer.json` | `<FIRST_COORDINATOR_DID>` and `<CITY_NAME>` filled from operator values file (zumind 0141) |
| Quotas & body limits | 100 MiB blobs, 8 MiB records, default garden quotas | 100 MiB blobs, 8 MiB records, 200 MB residents / 10 MB non-residents in `layer.json`, nginx `110m` |
| Pre-switch gate | Post-switch smoke + auto-rollback | Clean `main` pushed to `origin/main`, `npm run verify`, side-port smoke on data copy before switch |
| Rollback | `install.sh switch` / Actions | `rollback.sh` (previous V0.3 release) or `rollback.sh --to-v02` |
| Backups | Daily `pol-backup.timer` on VM | Pre-cutover `backup.sh` of V0.2 + daily `pol-backup.timer` (`/srv/pol-snapshots`) with optional `BACKUP_OFFSITE` |
| systemd hardening | Standard unit | Strict sandboxing (`ReadWritePaths=/srv/pol-data`, `UMask=0077`, etc.) on `pol` and `pol-iroh-relay` |
| Host services | `ai`, `stt`, `art`, `link`, `geo` off by default | `ai`, `stt`, `art`, `link`, `geo` enabled in `layer.json`; `ai` allows 100 calls a person and 600 for the city a day (default 30 / 200); provider keys stored per-city (imported from V0.2 or set in Embassy) |
| Same-network transfer | `near` + `pol-iroh-relay` downloaded from GitHub | `near` + `pol-iroh-relay` (copies V0.2's `1.3.0` binary via `IROH_RELAY_BIN` when available) |

## Operator Values

Stored outside the repository (default `~/.config/pol/zuchiangmai.com.env`, template `values.example.env`). None of these values are secrets; city signing keys are generated on the server and never leave it.

| Key / Placeholder | Meaning | Used By |
|---|---|---|
| `<PROD_SSH_HOST>` | SSH target for the production VM (`user@host` or `~/.ssh/config` `Host`) | `deploy.sh`, `rollback.sh` |
| `<SERVICE_USER>` | System user running the host and owning `/srv/pol-data` | `pol.service`, `deploy.sh` |
| `<DID_DIRECTORY>` | HTTPS origin of the production `did:zu` directory | `layer.json`, web build |
| `<CITY_NAME>` | Initial city name signed by the host (zumind 0141) | `layer.json` |
| `CITY_DID` (optional) | Permanent `did:zu` of the city once created (`/srv/pol-data/city.json`), passed to `VITE_CITY` for 0 ms cold boot | `deploy.sh` |
| `<FIRST_COORDINATOR_DID>` | Comma-separated `did:zu` DID(s) of initial coordinator(s). Can be left empty on initial cutover and applied later via `deploy.sh --layer-only` once upgraded | `layer.json` |
| `<V02_DATA_DIR>` | Absolute path to V0.2's data directory (e.g. `/home/exedev/hub-data`); leave empty on `--fresh` stand-in VMs | `deploy.sh --first` |
| `<V02_UNITS>` | Space-separated V0.2 systemd units (`site.service iroh-relay.service`). Must include `iroh-relay.service` if active so port `3340` is freed | `deploy.sh --first`, `rollback.sh --to-v02` |
| `IROH_RELAY_BIN` (optional) | Path to V0.2's `iroh-relay` binary; copied if version `1.3.0`, otherwise downloaded from GitHub and SHA-256 verified | `deploy.sh` |
| `<V02_IMPORT_KEEP>` | Read-only copy of V0.2 records/files readable by `SERVICE_USER` (`/srv/pol-upgrade/v02`; see RUNBOOK "Importing V0.2 Data") | `layer.json` (`upgrade`) |
| `<V02_CITY>` | 64-hex V0.2 city ID printed by `export-roster.mjs` | `layer.json` (`upgrade`) |
| `<V02_ROSTER>` | Path on the server to `roster.json` exported by `export-roster.mjs` | `layer.json` (`upgrade`) |
| `<V02_CITY_KEYS>` (optional) | Mode `0600` copy of V0.2's `cities/<id>.json` API keys (`ai`, `stt`, `art`, `justoneapi`), carried only when V0.3 has none yet | `layer.json` (`upgrade.keys`) |
| `<V02_SOLA_CRED>` (optional) | Mode `0600` copy of V0.2's `sola/<id>.cred.json` Social Layer login, carried when V0.3 has none yet (leave empty on rehearsals!) | `layer.json` (`upgrade.sola`) |
| `<V02_PREPARED>` (optional) | Copy of V0.2's `SIBIAN_PREPARED_GARDENS` manifests (`/srv/pol-upgrade/prepared`) carried unless superseded by a resident's own garden (zumind 0169) | `layer.json` (`upgrade.prepared`) |
| `SOLA_INTAKE` | `on` enables `sola` and automatic Social Layer intake; empty or `off` leaves it disabled (always disabled on `--data` copies) | `layer.json` (`sola`) |
| `HANDLES` | `on` enables `<name>.zuchiangmai.com` handles; empty or `off` serves `/@<name>` only (see "Handles") | `layer.json`, `deploy.sh` |
| `NOINDEX` | `on` forces `noindex` regardless of city card (for rehearsal/test VMs); leave empty/`off` in production so Embassy's public listing toggle controls indexing | `layer.json` (`head`) |
| `BACKUP_OFFSITE` (optional) | `rsync` target `[user@]host:path` reached over SSH by `SERVICE_USER` for daily snapshots; empty keeps snapshots local only (see "Backups") | `pol-backup.service` |
| `SITE` (optional) | Site origin; defaults to `https://zuchiangmai.com` in production, overridden on rehearsal VMs (`render-layer.ts --site`) | `layer.json`, `deploy.sh`, `rollback.sh` |

Always export `roster.json` using `packages/upgrade/scripts/export-roster.mjs` from the exact checkout being deployed so `listed`, `defaults`, `trashed`, and `sola` fields are populated. If `V02_IMPORT_KEEP`, `V02_CITY`, and `V02_ROSTER` are all empty, the `upgrade` row stays disabled; partial sets are rejected by `scripts/render-layer.ts` and validated by `parseLayer`.

### Link Screenshots (`shot`, City-Controlled, Off by Default)

The `shot` row (`packages/svc-shot`) uses Chrome for Testing's `chrome-headless-shell` (`SHELL_VERSION` and `SHELL_SHA256` pinned at the top of `deploy.sh`), installed in `/opt/chrome-headless-shell-linux64/` (owned by root, readable/executable by `SERVICE_USER`; `ProtectHome=yes` hides `/home`, not `/opt`) along with `SHELL_PACKAGES` on `x86_64`.

After installation, `deploy.sh` runs `about:blank` as `SERVICE_USER` in a transient unit:

- `layer.json` sets `browser` and `"sandbox": true` with `"shot": false` in `switch.offer` (off by default until enabled by a coordinator in Embassy under Host Services).
- Chromium's namespace sandbox requires `user`, `pid`, and `net` namespaces (`pol.service` sets `RestrictNamespaces=user pid net`).
- On Ubuntu 24.04+ where `kernel.apparmor_restrict_unprivileged_userns = 1`, `deploy.sh` installs and loads `/etc/apparmor.d/pol-chrome-headless-shell` granting `userns` to `/opt/chrome-headless-shell-linux64/chrome-headless-shell`.
- If un-sandboxed startup fails, `deploy.sh` aborts; if sandboxed startup fails, `deploy.sh` logs `ERROR (shot)` without aborting or disabling the sandbox, and Embassy reports that no usable screenshot browser is available if toggled on.
- Screenshots are stored in `/srv/pol-data/blobs/` with metadata in `/srv/pol-data/shot/` and ephemeral browser profiles under `PrivateTmp`. Note that fake-IP DNS resolvers returning reserved ranges like `198.18.0.0/15` are blocked by the public-IP egress guard.
- When bumping `SHELL_VERSION` / `SHELL_SHA256`, update both `deploy/zuchiangmai.com/deploy.sh` and `deploy/polis.exe.xyz/install.sh`.

## Backups

`pol-backup.timer` triggers `pol-backup.service` daily at 21:00 UTC (with `Persistent=true`), running `/srv/pol/scripts/data-backup.ts` as `SERVICE_USER`:

1. `run /srv/pol-data /srv/pol-snapshots`: backs up every SQLite file via SQLite's online backup API (`catalog.sqlite` first so per-author stores are never behind it), hardlinks unchanged files against the prior snapshot, writes `MANIFEST.sha256`, marks files read-only, and retains 7 snapshots.
2. `push /srv/pol-snapshots <BACKUP_OFFSITE>`: when set, mirrors all 7 snapshots via `rsync -aH --delete` preserving hardlinks; when empty, writes `"to": null` in `pushed.json`.

Snapshots contain `city.json` (the city's signing key): treat both `/srv/pol-snapshots` and any offsite target as secret material.

Inspect status via `sudo cat /srv/pol-snapshots/last.json /srv/pol-snapshots/pushed.json` and `systemctl list-timers pol-backup.timer`; trigger immediately with `sudo systemctl start pol-backup.service`.

To enable offsite mirroring (once the owner chooses a target):

1. [Operator] Generate an SSH key for `SERVICE_USER` (`sudo -u <SERVICE_USER> ssh-keygen -t ed25519 -N "" -f ~<SERVICE_USER>/.ssh/id_ed25519`) and authorize its public key on the destination host.
2. [Operator] Populate `known_hosts` once interactively (`sudo -u <SERVICE_USER> ssh <user@host> true`).
3. Set `BACKUP_OFFSITE=<user@host>:<path>/` in the values file (applied on the next full `deploy.sh`, or edit `/etc/systemd/system/pol-backup.service` + `systemctl daemon-reload`).

To restore: stop `pol` (`sudo systemctl stop pol`), run `node scripts/data-backup.ts verify /srv/pol-snapshots/<time>` and `restore /srv/pol-snapshots/<time> <empty-dir>` as `SERVICE_USER` from `/srv/pol`, move `<empty-dir>` into `/srv/pol-data` (`0700`, owned by `SERVICE_USER`), and start `pol`. Side-port smoke copies (`/srv/pol-smoke`) use `data-backup.ts copy` (SQLite online backup + hardlinked `blobs/`).

## Rate Limits and Connection Counts

- `limits.conf` (`/etc/nginx/conf.d/pol-limits.conf`) keys rate limits on the final hop of `X-Forwarded-For` (falling back to `$binary_remote_addr`): writes (`POST zu-recs`, `PUT zu-blob/`, `POST zu-svc/`) allow `20r/s` with `burst=200`, login relay (`zu-relay/`) allows `20r/s` with `burst=100`, and reads / `zu-diff` are unthrottled so mass reconnects after a restart are not blocked. Excess writes receive `503` (treated as `busy` and retried by devices); bursts are sized generously for shared venue Wi-Fi NAT.
- Each `zu-live` SSE stream uses two nginx file descriptors (client + upstream), so `deploy.sh` raises `worker_connections` to `8192` and sets `worker_rlimit_nofile 65536`.
- On the host (`packages/host/src/storage.ts`), open per-author SQLite handles cap at `maxOpenStores` (default `4000`, `LimitNOFILE=65536` in `pol.service`), and new store creation is rate-limited by `newPeopleBurst` (`600`) and `newPeoplePerHour` (`1200`).

## V0.2 Addresses

Legacy V0.2 links are handled in `locations.inc` and the web shell (`packages/client/ui-layout/src/addresses.ts`) in one of three ways:

| V0.2 Path | What It Was | V0.3 Behavior |
|---|---|---|
| `/`, `/passport` | Home, Passport | Served normally by the web app |
| `/@<name>` | Personal garden | Served normally at `/@<name>` |
| `/@<name>/<plot>/...` | Garden plots, podcast show pages, code sites | Opens `/@<name>` (V0.2 sub-plots were not carried over) |
| `/@<name>/<plot>/feed.xml` | Podcast RSS feed | `503` with `Retry-After: 86400` so podcast clients do not auto-unsubscribe (zumind 0167; long-term handling decided by owner) |
| `/events/<id>` and shipped app paths (`archive`, `bulletin`, `clock`, `curate`, `echo`, `embassy`, `events`, `garden`, `health`, `health-desk`, `live`, `local`, `plaza`, `sola`, `tape`) | App routes | Mapped by the web shell to `/app/<id>/...` preserving subpaths, `?`, and `#`; retired V0.2 apps (`friends`, `sleep`, `hack`, `aide`, `podcast`) show page-not-found |
| `/identity`, `/kiln`, `/hall`, `/polis`, `/agora`, `/link` | Legacy shell routes | Mapped to `/me`, `/workshop`, `/settings`, Embassy, `/workshop`, and `/give` (`/kiln/<app>` -> `/workshop/<app>`) |
| `/log` | Legacy log | `302` to `/notes` |
| `/join/<city>#<key>`, `/passport/join/<city>#<key>`, `/visit/<city>`, `/passport/visit/<city>` | Invitations & city links | Mapped to Passport; non-DID V0.2 city identifiers display the old-version notice |
| `/proof`, `/square`, `/saved.html` | Proof page, garden square, saved page | `410` serving `v02-gone.html` |
| `/u/<id>/did.jsonl`, `did-witness.json`, `whois.vp`, `/p/<id>/did.jsonl`, `vc`, `status/1` | Legacy `did:webvh` & VCs | `410` JSON (device upgrade reads local IndexedDB keyring directly; zumind 0134) |
| `/files/<hash>`, `/sites/<id>/<hash>` | Hash-addressed V0.2 files | `410` JSON (not served raw by nginx because V0.2 enforced claim/moderation/draft checks) |
| `/relay`, `/ping` | Same-network `iroh` relay | Proxied to `pol-iroh-relay` (`127.0.0.1:3340`); rest of nearby signaling moved to `/.well-known/pol-near` |
| `/hub/`, `/relay/<room>`, `/near`, `/drop`, `/geo`, `/_node`, `/ns`, `/log/`, `/l10n/`, `/ai/`, `/stt/`, `/watcher/`, `/did/stamp`, `/pod/platform`, `/live/view`, `/city/keys` | V0.2 server APIs | `410` JSON (`{"err":"gone",...}`) |
| `/.well-known/sibian`, `/.well-known/api-catalog` | V0.2 discovery | `410` JSON pointing to `/.well-known/zu-svc` |
| `/manifest.webmanifest`, `/icon-*.png` | PWA manifest & icons | Served by V0.3 at the same URLs so installed home-screen icons keep working |
| `/sw.js` | Service worker | V0.3 worker takes over from V0.2 (see next section) |
| `/assets/...` | Hashed static assets | `404` when absent |

## Service Worker on V0.2 Devices

V0.2 and V0.3 share the same origin and `/sw.js` registration at scope `/`. When a device with V0.2 installed visits after cutover:

1. On initial navigation, V0.2's service worker briefly serves its cached V0.2 shell (which sees `410` from `/hub/`).
2. In parallel, the browser checks `/sw.js` (`no-cache`), sees changed bytes, installs V0.3's worker, prefetches `/precache.json`, calls `skipWaiting()`, and claims open clients via `clients.claim()`.
3. Upon seeing V0.2's release caches (`sibian-*` or `versions-v1`), V0.3's worker deletes those release caches and immediately reloads open tabs (`client.navigate`) into V0.3 (covered by `apps/web/test/sw.test.ts`). Subsequent V0.3-to-V0.3 updates do not force-reload active tabs.
4. V0.3's upgrade plugin reads V0.2's IndexedDB databases (`sibian-os-keys`, `os`, etc.) in place (zumind 0134). **Nothing ever deletes IndexedDB**: neither `sw.js`, nor nginx (never send `Clear-Site-Data: "storage"`), nor deploy scripts. `media-v1` is also preserved unless the owner decides otherwise.

If rolled back to V0.2, the browser detects V0.2's `/sw.js` bytes and reinstalls V0.2's worker while leaving both sides' IndexedDB stores intact.

### ZuTalk Caption Quota Forwarding (`zutalk`, Enabled)

Coordinators grant resident caption quotas in the ZuTalk workshop app by signing `talk/grant` records addressed to the city. Because `zutalk-server` does not accept cross-origin browser requests, the host's `zutalk` row watches city `talk/grant` records signed by coordinators in office at signing time, `POST`s them to `https://zutalk.exe.xyz/grants`, persists delivery cursors in `/srv/pol-data/zutalk/<city>.json`, and retries failures every minute. Keep `ZUTALK_COORDINATORS` in `/etc/zutalk-server/server.env` on `zutalk.exe.xyz` synced when city coordinators change.

### Devices That Used V0.2 on `www`

Browsers that previously opened `www.zuchiangmai.com` retained V0.2's service worker on the `www` origin, and browsers reject redirected `/sw.js` responses (issue #108). When `HANDLES=on`, `handles.conf` defines an exact `server_name www.__DOMAIN__;` block before the wildcard handle block: `/sw.js` directly serves `www-sw.js` (which deletes V0.2's release caches, unregisters itself, and navigates open tabs), while all other paths return `301` to `https://__DOMAIN__$request_uri`. IndexedDB on `www` is left untouched.

## Search Engines and Link Previews

HTML `<head>` metadata for crawlers and link previews is populated dynamically by the host (`packages/city-head`, zumind 0173 / 0180) from the live city card—edits in Embassy take effect immediately without redeployment:

| City Card Field | HTML `<head>` Output |
|---|---|
| `name` | `<title>`, `og:site_name`, `og:title`, plus JSON-LD `WebSite` on `/`; falls back to built `"Polis"` when empty |
| `tagline` | Appended as `"<name> · <tagline>"` on `/` (`<title>` and `og:title`) and emitted as `<meta name="pol:tagline">` |
| `about` | `<meta name="description">` and `og:description` when non-empty |
| `logo` | `og:image` at `/.well-known/pol-head/logo?v=<ver>` (immutable); also `<link rel="icon">` when square PNG/JPEG >= 8px (otherwise `/icon-192.png`) |
| `listed` off or `NOINDEX=on` | `<meta name="robots" content="noindex">`, `X-Robots-Tag: noindex`, empty `/sitemap.xml`, and unblocked `/robots.txt` so crawlers can read `noindex` |

`locations.inc` proxies `location = /index.html` to `/.well-known/pol-head/page` with `X-Original-URI` (1s connect / 3s read timeout), falling back to `@page_as_built` static `/index.html` on any error or non-`200`. `deploy.sh` runs smoke checks with `--head` (`rollback.sh` omits `--head` for compatibility with older releases).

## Rehearsal

```sh
scripts/rehearse-release.sh
```

Runs locally on `127.0.0.1` using free ephemeral ports: builds once, tests `render-layer.ts` validation against missing/invalid placeholders, boots the production `host` profile with `--create-city`, serves the site via `vite preview`, runs smoke checks (HTTP `200`, `zu-svc`, DID resolution, identity creation, record write/read, coordinator auto-appointment, idempotent restart, side-port data copy), exercises `backup.sh` (`--verify` and `--restore-to`) on a synthetic V0.2 directory, and cleans up leaving `git status --ignored` unchanged.

## Files

| File | Purpose |
|---|---|
| `layer.json` | Production config layer with placeholders (`upgrade` and `sola` toggled via values file) |
| `values.example.env` | Operator values file template |
| `pol.service` | Host systemd unit |
| `pol-iroh-relay.service`, `iroh-relay.toml` | Same-network `iroh` relay systemd unit and config |
| `nginx.conf`, `locations.inc`, `handles.conf` | Live nginx server, shared location rules, and handle / `www` server blocks |
| `nginx-smoke.conf` | Pre-switch side-port nginx server |
| `limits.conf` | Shared per-IP nginx `limit_req_zone` definitions (`conf.d`) |
| `pol-backup.service`, `pol-backup.timer` | Daily `/srv/pol-data` snapshot and optional offsite mirror |
| `v02-gone.html` | HTML notice served with `410` on retired V0.2 links |
| `www-sw.js` | Cleanup service worker served on `www.__DOMAIN__/sw.js` |
| `Caddyfile` | Minimal optional TLS front when no platform proxy terminates HTTPS |
| `deploy.sh` | Release script (`--dry-run`, `--first`, `--fresh`, `--create-city`, `--layer-only`, `--import-dry-run`) |
| `rollback.sh` | One-step rollback to `/srv/pol-previous` or `--to-v02` |
| `backup.sh` | Read-only V0.2 backup, manifest verification, and restore |
| `RUNBOOK.md` | Cutover, V0.2 import, Social Layer intake, and rollback runbook |
| `../../scripts/render-layer.ts` | Placeholder substitution and layer validation |
| `../../scripts/release-smoke.ts` | Smoke check runner |
| `../../scripts/rehearse-release.sh` | End-to-end local release rehearsal |

## Handles

Per the Zu protocol (`specs/map.md`), a resident's human-readable identifier in this city is the handle `<name>.zuchiangmai.com`, written `zu://logan.zuchiangmai.com` (`zu://zuchiangmai.com/@logan` is invalid because paths after `/` denote record types).

Handles require four pieces working together:

1. **DNS**: Wildcard `*.zuchiangmai.com` pointing to the production VM (matching `zuchiangmai.com`).
2. **TLS certificate**: Wildcard certificate covering `*.zuchiangmai.com` on the TLS front (`ssh exe.dev domain add --wildcard <vm> zuchiangmai.com` on `exe.dev`, or DNS-01 wildcard block in `Caddyfile`).
3. **Values file `HANDLES=on`**: `render-layer.ts` sets `garden.domain` to the site hostname so the host serves `/.well-known/zu-did` per `Host`, and `deploy.sh` installs `handles.conf` as `pol-handles` so `<name>.zuchiangmai.com` serves `/.well-known/zu-did` and `302`-redirects all other paths to `https://zuchiangmai.com/@<name>`, keeping the web app and keys on a single origin.
4. **Resident's DID document**: When the device holding the resident's recovery key sees the assigned city handle, it signs a directory update placing `zu://<name>.zuchiangmai.com` first in `alsoKnownAs` (`packages/client/ui-identity` `handle.ts`).

Verify steps 1 and 2 (`https://test.zuchiangmai.com/.well-known/zu-did` reaching the VM and returning `404`) before enabling `HANDLES=on`.

## GitHub Actions Approval-Gated Releases and Rollback

In addition to running `deploy.sh` / `rollback.sh` from an operator's laptop, the repository provides the approval-gated [`.github/workflows/deploy-production.yml`](../../.github/workflows/deploy-production.yml) workflow so collaborators can see live `preview` and `production` status in GitHub **Actions** and **Deployments** while ensuring nobody can bypass `main` verification or owner approval:

1. **Security isolation**:
   - The production VM does not host a self-hosted GitHub Actions runner; deploys run on GitHub-hosted `ubuntu-latest` inside `environment: production` over SSH.
   - `.github/CODEOWNERS` protects `/.github/workflows/`, `/deploy/`, and `/.github/CODEOWNERS`, paired with `Protect main` (`Require review from Code Owners` + required `Verify` check) so unreviewed PRs cannot alter deployment workflows or scripts.
   - The `plan` job accesses zero production secrets and runs `scripts/prod-gate.ts` to verify that the target commit (a) is reachable from `origin/main`, (b) passed `CI / Verify`, and (c) is already live on `https://polis.exe.xyz/version.json` unless `skip_preview_check` is explicitly checked for emergencies, then writes a compare summary for reviewers.
   - The `deploy` job binds to GitHub Environment `production` (Required Reviewers restricted to repo owners) and neither starts nor receives secrets until an owner clicks **Approve**.
2. **One-time GitHub Settings setup (repo owner)**:
   - **Settings -> Rules -> Rulesets -> `Protect main`**:
     - Add **`Verify`** under `Require status checks to pass`.
     - Enable **`Require review from Code Owners`** under `Require a pull request before merging`.
   - **Settings -> Environments -> `production`**:
     - Enable **Required reviewers** (repo owners only).
     - Set **Deployment branches and tags** to **Selected branches and tags** and allow only `main` and `v*`.
     - Add three `production`-scoped **Environment secrets** (never Repository secrets):
       - `PROD_SSH_KEY`: dedicated VM-scoped deploy SSH private key;
       - `PROD_SSH_KNOWN_HOSTS`: hashed host key lines from `ssh-keyscan -H <PROD_SSH_HOST>`;
       - `PROD_VALUES_ENV`: complete `zuchiangmai.com.env` contents (matching `values.example.env`, with a real `PROD_SSH_HOST`).
   - **Settings -> Environments -> `preview`** (auto-created on first `Deploy preview` run): no reviewers required; tracks preview deployments in the repository Deployments sidebar.
3. **Day-to-day releases and fast rollback**:
   - **Release**: after verifying `https://polis.exe.xyz`, open **Actions -> Deploy production -> Run workflow** (`action: deploy`, leaving `ref` empty to promote the commit currently live on preview; or publish a non-draft, non-prerelease GitHub Release `v0.3.x`) -> inspect the `plan` summary -> click **Review deployments -> Approve** -> builds, runs side-port smoke checks, switches atomically, and verifies live + public endpoints (including `/version.json`). If post-switch checks fail, `--auto-rollback` restores `/srv/pol-previous` automatically and marks the run failed.
   - **Fast rollback**: run **Deploy production** with `action: rollback` (empty `ref` switches back to `/srv/pol-previous`; a historical `main` SHA or tag switches directly to `/srv/pol-releases/<12-hex>` if among the 5 retained releases, or rebuilds with side-port smoke checks otherwise) -> click **Approve**.
   - **Check live version**: inspect `https://zuchiangmai.com/version.json` (`Cache-Control: no-cache`) or the repository **Deployments** panel.
