# Cutover Day: Replacing V0.2 with V0.3

Single-cutover runbook for replacing V0.2 with `pol` V0.3 on https://zuchiangmai.com (machine layout and file reference in [README.md](README.md)). Every step ends with a **Check**: if any check fails, stop immediately and follow [Rollback](#rollback) rather than improvising on the live server.

**Prerequisite to start: explicit owner order to cut over** (zumind 0154). Before that order, run only the read-only preparation steps in "Days Before Cutover" and "Before Cutover: Dry Run on Public Records"; everything from "Go / No-Go" onward waits for explicit authorization.

## Roles and Responsibilities

| Role | Responsibilities |
|---|---|
| Owner | Authorizes cutover; picks the window; resolves open policy decisions; signs off at every Go/No-Go checkpoint; posts resident announcements |
| Operator | Executes all production SSH, `sudo`, DNS, TLS, and release-controller steps; maintains the values file; runs `deploy.sh` and `rollback.sh` from their own laptop |
| Developer (or agent) | Merges, pushes, runs local rehearsals, and verifies on preview; never touches the production machine or holds production credentials |
| First Coordinator | Upgrades their identity on their original V0.2 device after cutover and sends their `did:zu` DID to the operator |

Bracketed tags (`[Operator]`, `[Owner]`, etc.) mark who sits at the keyboard for each step.

## Days Before Cutover

1. [Developer] Merge and push the target commit to `main`; run that exact commit on preview https://polis.exe.xyz for at least 24 hours with zero unresolved regressions.
   - **Check**: `git log -1 origin/main` matches the target commit; preview `/` and `/.well-known/zu-svc` both return `200`.
2. [Developer] Run `scripts/rehearse-release.sh` from a clean checkout.
   - **Check**: Final output line reads `rehearsal passed; nothing left behind`.
3. [Operator] Answer the pre-cutover questions in [README.md](README.md) with the owner and fill `~/.config/pol/zuchiangmai.com.env` from `values.example.env`. Leave `FIRST_COORDINATOR_DID` empty initially; leave `V02_IMPORT_KEEP`, `V02_CITY`, `V02_ROSTER`, `V02_CITY_KEYS`, and `V02_SOLA_CRED` empty initially (`upgrade` stays off until after switch; see [Importing V0.2 Data](#importing-v02-data)); leave `SOLA_INTAKE` empty initially (enabled after import; see [Social Layer Automatic Intake](#social-layer-automatic-intake)). Set `IROH_RELAY_BIN` to V0.2's binary (typically `/home/<SERVICE_USER>/bin/iroh-relay`) and ensure `V02_UNITS` includes `iroh-relay.service` (see README "Operator Values"). Prepare a local `sibian-os` checkout checked out at the live V0.2 commit (`git -C <v02-checkout> checkout <commit>`) for roster export.
   - **Check**: `node scripts/render-layer.ts deploy/zuchiangmai.com/layer.json ~/.config/pol/zuchiangmai.com.env` prints the rendered layer with no errors.
4. [Operator] Verify machine readiness: SSH access, passwordless `sudo -n true`, `SERVICE_USER` exists, free space on `/srv` exceeds 2x `<V02_DATA_DIR>`, and port `80` is free (distro nginx starts its default site on `80` when first installed).
   - **Check**: `ssh <PROD_SSH_HOST> 'sudo -n true && df -h /srv && sudo du -sh <V02_DATA_DIR>'`.
5. [Operator] Run `deploy/zuchiangmai.com/deploy.sh --dry-run --first --create-city` locally and review the printed remote commands with the owner.
   - **Check**: Passes gates and `npm run verify`, ending with `dry run: nothing was sent to the machine`.
6. [Owner] Pick a low-traffic window and post the advance resident notice a day ahead.

## Before Cutover: Dry Run on Public Records

Because V0.2 serves public city records to any visitor, the operator can rehearse the full import locally days ahead without touching the production machine or holding any credentials:

1. [Operator] Fetch public V0.2 records into a fresh empty directory `<dry-dir>` (`GET` only, 0.3s pacing, automatic retry):

   ```sh
   node packages/upgrade/scripts/fetch-public.mjs --origin https://zuchiangmai.com --out <dry-dir>/KEEP
   ```

   - **Check**: Printed JSON has non-zero `lines` and `distinct`, `byType` includes `ev/event` and `polis/sola`, and `heldBack` counts non-public records.
   Next, fetch public garden and card files (`/sites/<id-prefix-16>/<hash>`, hash-verified before writing):

   ```sh
   node packages/upgrade/scripts/fetch-sites.mjs --origin https://zuchiangmai.com --keep <dry-dir>/KEEP
   ```

   - **Check**: Printed JSON shows `failed: 0` and `mismatched: 0` (`missing` reflects files already absent in V0.2).
2. [Operator] Export the roster using the **current** `export-roster.mjs` from this `pol` checkout:

   ```sh
   node packages/upgrade/scripts/export-roster.mjs --v02 <v02-checkout> --keep <dry-dir>/KEEP --out <dry-dir>/roster.json
   ```

   - **Check**: Final JSON line includes `listed`, `defaults`, `trashed`, and `sola` (if any are missing, update the `pol` checkout).
3. [Operator] Write `<dry-dir>/dry.json` (using absolute paths for `<dry-dir>`, `<city-id>` from step 2's `city`, and free local ports):

   ```json
   { "source": "public-dry-run", "patches": [
     { "op": "config", "id": "devdir", "config": { "port": 4191, "hostname": "127.0.0.1", "file": "<dry-dir>/directory.jsonl" } },
     { "op": "config", "id": "http", "config": { "port": 4190, "hostname": "127.0.0.1", "origins": [] } },
     { "op": "config", "id": "did", "config": { "data": "<dry-dir>/data", "directory": "http://127.0.0.1:4191", "dev": true } },
     { "op": "config", "id": "records", "config": { "data": "<dry-dir>/data" } },
     { "op": "config", "id": "cities", "config": { "keyFile": "<dry-dir>/city.json", "create": true, "endpoint": "http://127.0.0.1:4190", "admit": "manual" } },
     { "op": "config", "id": "upgrade", "config": { "from": "<dry-dir>/KEEP", "city": "<city-id>", "roster": "<dry-dir>/roster.json", "keyFile": "<dry-dir>/city.json" } },
     { "op": "disabled", "id": "upgrade", "disabled": false }
   ] }
   ```

   Boot a disposable local host (`dev` profile) from the checkout:

   ```sh
   npm run pol -- --profile dev --patch <dry-dir>/dry.json
   ```

   Once `[upgrade] V0.2: ...` appears in the log, fetch the report from another terminal and stop the host with Ctrl-C:

   ```sh
   curl -s http://127.0.0.1:4190/.well-known/pol-upgrade/report > <dry-dir>/report.json
   ```

4. [Owner, Operator] Review `report.json` against the table in step 5 of [Importing V0.2 Data](#importing-v02-data): `as.listedKnown`, `defaultsKnown`, and `skips.known` must be `true`; `as.listed` must match V0.2's live calendar count; `as.failed`, `archived.failed`, and `skips.failed` must be `0`; `refused` must be empty (`withheld` is smaller and `files.stored` is `0` because private records and `/files/` blobs are not public).
5. [Operator] Delete `<dry-dir>` afterward (it is not a backup and is not used on cutover day).

## Go / No-Go (One Hour Before Cutover)

Proceed only if every item is **Yes**; otherwise postpone:

- Explicit owner order to cut over has been given.
- Target commit is green on preview with zero open blockers, and local rehearsal passed.
- Owner reviewed and approved the `--dry-run` output.
- Production directory `<DID_DIRECTORY>` is reachable (`curl -fsS <DID_DIRECTORY>/` succeeds).
- Operator holds working SSH, `sudo`, and proxy/DNS console access required for rollback.
- V0.2 release controller (`sibian-release.timer` and path trigger) is stopped—or no merges to V0.2's `main` will occur around cutover.
- Advance resident announcement has been sent.

## Cutover Day

1. [Operator, or release-controller VM owner] Stop V0.2's release controller (`sibian-release.timer` and path unit per `sibian-os` `docs/agents/release.md`).
   - **Check**: `systemctl list-timers | grep sibian-release` shows nothing active and no rollout is in progress.
2. [Operator] Pull a pre-cutover off-machine safety copy of `<V02_DATA_DIR>` while V0.2 is still running (separate from step 4's authoritative stopped backup): `rsync -a --rsync-path="sudo rsync" <PROD_SSH_HOST>:<V02_DATA_DIR>/ <local-pre-backup>/`.
   - **Check**: `<local-pre-backup>` contains `did/witness.key` and `did/city.key`.
3. [Operator] Cut over:

   ```sh
   deploy/zuchiangmai.com/deploy.sh --first --create-city
   ```

   V0.2 stays live until `stop V0.2 and back up its data`; the site is briefly unreachable for the few minutes between stopping V0.2 and completing the switch.
   - **Check** (printed step-by-step by `deploy.sh`):
     - `make the city` prints `the city: did:zu:...` — record the city DID and share with the owner.
     - `smoke check ... on the side port` finishes with `the new release passed on the side port`.
     - `stop V0.2 and back up its data` prints `V0.2's data is backed up in /srv/pol-backups/v02-...` — record that backup path.
     - `Node, nginx, iroh-relay...` prints `iroh-relay 1.3.0 is at ...`, `copied from ...`, or `installed at /usr/local/bin/iroh-relay`.
     - `smoke check on the live port` prints `ok` on every line, including `ok   the page's head is the city's card: "<city>", indexed; ...` (or `noindex`) and `ok   pol-iroh-relay is running; the pass says false for an endpoint nobody holds`, ending with `page 200`, `zu-svc 200`, and `... is live at https://zuchiangmai.com`.
   - If `deploy.sh` stops after `make the city` but before switching (e.g. side-port smoke failure), V0.2 is still live and `/srv/pol-data/city.json` already exists: after fixing, re-run with `deploy.sh --first` **without `--create-city`**.
3a. [Operator] Manually double-check the `iroh` relay:
   `ssh <PROD_SSH_HOST> 'systemctl --no-pager status pol-iroh-relay; curl -sS -X POST -H "X-Iroh-NodeId: $(od -An -N32 -tx1 /dev/urandom | tr -d " \n")" http://127.0.0.1:4100/.well-known/pol-near/_access; echo'`
   - **Check**: `pol-iroh-relay` is `active (running)`, V0.2's `iroh-relay.service` is `inactive` and `disabled`, `_access` returns `false` locally, and `https://zuchiangmai.com/.well-known/pol-near/_access` returns `404` externally.
4. [Operator] Verify the stopped V0.2 backup and copy it off-machine:
   `ssh <PROD_SSH_HOST> sudo bash /srv/pol/deploy/zuchiangmai.com/backup.sh --verify /srv/pol-backups/v02-<time> <V02_DATA_DIR>`
   `rsync -a --rsync-path="sudo rsync" <PROD_SSH_HOST>:/srv/pol-backups/v02-<time>/ <local-backup>/` (V0.2 data sits under `<local-backup>/data/`).
   - **Check**: Prints `matches its manifest` and `is unchanged since the backup`.
4a. [Operator, Owner] Complete [Importing V0.2 Data](#importing-v02-data) before posting the completion notice so the city recognizes returning residents' V0.2 identities and offices.
5. [Owner] Open https://zuchiangmai.com on a device that previously used V0.2, and again in a fresh incognito window.
   - **Check**: V0.2 tab reloads automatically into V0.3, prompts to upgrade, preserves identity, and opens `/@<name>`; incognito loads V0.3 directly.
6. [Owner] Disconnect from the network and reload (local-first check, zumind 0143).
   - **Check**: App still boots and renders previously synced state offline.
7. [First Coordinator] Upgrade (or create) their identity on their original device and send their `did:zu` DID to the operator.
8. [Operator] Set `FIRST_COORDINATOR_DID` in the values file and apply:

   ```sh
   deploy/zuchiangmai.com/deploy.sh --layer-only
   ```

   - **Check**: Smoke check passes; once the coordinator applies to join the city, the host auto-admits and appoints them within seconds.
8a. [First Coordinator] Verify default city apps (`app/default` signed during import):
   - **Check**: Workshop -> Installed lists the city defaults matching `report.defaults`; opening `https://zuchiangmai.com/events/<id>` in incognito renders the event within seconds; Garden is installed by default (`/@<name>` works); if `bulletin` was not in `defaults`, mark it as default in Workshop if desired.
9. [Operator] Monitor logs for one hour: `ssh <PROD_SSH_HOST> 'journalctl -u pol -u pol-iroh-relay -f'` and nginx `error.log`.
   - **Check**: `systemctl show pol pol-iroh-relay -p NRestarts` stays `0`, and there are no sustained `5xx` responses.
10. [Owner] Post the completion announcement.

## Importing V0.2 Data

Archives V0.2 records into V0.3, signs the roster, and restores returning residents' membership and offices (`packages/upgrade/README.md`). Only appends city-signed records to `/srv/pol-data` (`v02/record`, `v02/roster`, `v02-<ns>/<kind>` such as `v02-ev/event` per zumind 0159, `pol/city`, `app/default`, `sola/skip`, and upon resident migration `v02/link` and `city/role`), plus optionally copying city provider keys (`svc-keys/<city-did>.json`) and Social Layer credentials (`sola/<city-did>.json`) when V0.3 does not have them yet. V0.2's data directory and backups are read-only and never modified.

Imported calendar events, notices, archive items, cards, and RSVPs appear immediately marked as legacy/read-only until their original author upgrades on their own device and re-signs them under their `did:zu` key.

1. [Operator] Confirm step 4's verified backup at `/srv/pol-backups/v02-<time>` and local copy `<local-backup>`.
2. [Operator] Export `roster.json` locally from `<local-backup>/data` using the **current** `export-roster.mjs`:

   ```sh
   node packages/upgrade/scripts/export-roster.mjs --v02 <v02-checkout> --keep <local-backup>/data --out roster.json
   ```

   (Pass `<local-backup>/data`, not `<local-backup>` itself; add `--city <city-id>` if multiple cities exist.)
   - **Check**: Output JSON shows the expected city `name`, `members` count, `roles` counts, `items`, `listed` matching V0.2's calendar, plus `defaults`, `trashed`, and `sola`. Record `city` as `V02_CITY`.
3. [Operator] Stage the read-only import copy (records, blobs, sites, and `did:webvh` witness/log files—excluding V0.2 private keys) and `roster.json` on the server for `SERVICE_USER`:

   ```sh
   ssh <PROD_SSH_HOST> 'sudo mkdir -p /srv/pol-upgrade/v02 && sudo rsync -a --include="*.jsonl" --include="files/***" --include="sites/***" --include="did/" --include="did/*.witness.json" --include="did/*.log.jsonl" --exclude="*" /srv/pol-backups/v02-<time>/data/ /srv/pol-upgrade/v02/'
   scp roster.json <PROD_SSH_HOST>:/tmp/roster.json
   ssh <PROD_SSH_HOST> 'sudo mv /tmp/roster.json /srv/pol-upgrade/roster.json && sudo chown -R <SERVICE_USER>: /srv/pol-upgrade && sudo chmod -R go-rwx /srv/pol-upgrade'
   ```

   Set `V02_IMPORT_KEEP=/srv/pol-upgrade/v02`, `V02_CITY=<city-id>`, and `V02_ROSTER=/srv/pol-upgrade/roster.json` in the values file.

   Stage city API keys and Social Layer credentials separately (`0600`, owned by `SERVICE_USER`, omitting either file if absent in V0.2):

   ```sh
   ssh <PROD_SSH_HOST> 'sudo install -d -m 0700 /srv/pol-upgrade/secrets && sudo install -m 0600 /srv/pol-backups/v02-<time>/data/cities/<city-id>.json /srv/pol-upgrade/secrets/city-keys.json && sudo install -m 0600 /srv/pol-backups/v02-<time>/data/sola/<city-id>.cred.json /srv/pol-upgrade/secrets/sola.cred.json && sudo chown -R <SERVICE_USER>: /srv/pol-upgrade/secrets'
   ```

   Set `V02_CITY_KEYS=/srv/pol-upgrade/secrets/city-keys.json` and `V02_SOLA_CRED=/srv/pol-upgrade/secrets/sola.cred.json` (leave empty if omitted).

   Stage V0.2 operator-prepared gardens (`SIBIAN_PREPARED_GARDENS` from `site.service`):

   ```sh
   ssh <PROD_SSH_HOST> 'systemctl show site.service -p Environment | tr " " "\n" | grep SIBIAN_PREPARED_GARDENS'
   ssh <PROD_SSH_HOST> 'sudo install -d -m 0700 /srv/pol-upgrade/prepared && sudo cp -p <prepared-manifests-dir>/*.json /srv/pol-upgrade/prepared/ && sudo chown -R <SERVICE_USER>: /srv/pol-upgrade/prepared'
   ```

   Set `V02_PREPARED=/srv/pol-upgrade/prepared`.
   - **Check**: `/srv/pol-upgrade/v02/did` has `*.witness.json` and `*.log.jsonl` but **no** `witness.key` or `city.key`; `/srv/pol-upgrade/secrets` files are `-rw-------` owned by `SERVICE_USER`; `node scripts/render-layer.ts deploy/zuchiangmai.com/layer.json ~/.config/pol/zuchiangmai.com.env | grep -A8 '"upgrade"'` shows all configured paths.
4. [Operator] Dry-run the import on a copy of `/srv/pol-data` on the side port:

   ```sh
   deploy/zuchiangmai.com/deploy.sh --import-dry-run
   ```

   Saves `upgrade-report.<time>.json` beside the values file (`~/.config/pol/`) and removes `/srv/pol-smoke` without touching live `/srv/pol-data`.
5. [Owner, Operator] Review every field of the dry-run report together:

   | Report Field | Go | Hold & Investigate |
   |---|---|---|
   | `refused` | Empty (or every line explained, e.g. truncated line) | Unexplained entries |
   | `archived.failed`, `files.failed` | Both `0` | Non-zero |
   | `archived.signed` | Equals `records` minus sum of `withheld` | Mismatch |
   | `withheld` (`self`, `held`, `private`, `dropped`) | Matches expected V0.2 non-public/dropped counts | Unexpected spike |
   | `withheld.undecided`, `leftOut.undecided` | `0` | Non-zero (stale roster export; redo step 2) |
   | `itemVerdicts` | `true` | `false` (stale roster export; redo step 2) |
   | `leftOut`, `left` (`hidden`, `private`, `dropped`) | Only items genuinely hidden/private/deleted in V0.2 | Any item that was publicly visible in V0.2 |
   | `roster` | `"signed"` | `"failed"` |
   | `name` | `"signed"` or `"kept"` | `"none"` |
   | `people` | Matches roster members + public authors; `roles` match V0.2 | Missing members or wrong roles |
   | `as.listedKnown`, `defaultsKnown`, `skips.known` | All `true` | Any `false` (re-export with current `export-roster.mjs`) |
   | `as.listed` | Equals V0.2 calendar count (`listed` from step 2) | Mismatch |
   | `as.failed` | `0` | Non-zero |
   | `as.byType` | Sensible per-type counts (`ev/event`, `site/card`, etc.) | `0` for a populated V0.2 type |
   | `defaults`, `defaultsNone` | `defaults` includes `events`; `defaultsNone` contains shell-built-in features | Empty `defaults` |
   | `cityNotCarried` (`about`, `logo`, `home`, `open`) | Owner acknowledges (re-entered via Embassy card) | Needs manual transfer plan first |
   | `skips` (`deleted`, `skipped`, `series`, `failed`) | `failed: 0`; `deleted` matches curated Social Layer removals | `failed` non-zero |
   | `serviceKeys` (`ai`, `stt`, `openrouter`, `justoneapi`) | Configured V0.2 keys show `"carried"` or `"kept"` | `null` or unexpected `"none"` |
   | `solaLogin` | `"carried"` or `"kept"` | `null` when V0.2 was logged in |

   - **Check**: Owner explicitly approves proceeding.
6. [Operator] Run the live import:

   ```sh
   deploy/zuchiangmai.com/deploy.sh --layer-only
   ```

   - **Check**: `curl -s https://zuchiangmai.com/.well-known/pol-upgrade/report` matches the dry-run counts (`archived.same` is `0` on first run and equals `signed` on subsequent restarts); incognito calendar matches V0.2's event count; Embassy API keys (`ai`, `stt`), `art` logs (`journalctl -u pol`), and Curate -> Social Layer login all verify healthy.
7. [Owner] Instruct residents to open `zuchiangmai.com` on their original V0.2 device/browser, run Upgrade, and apply in Passport for automatic admission and office restoration.
   - **Check**: `curl -s https://zuchiangmai.com/.well-known/pol-upgrade/link/<v02-id>` returns `{"state":"linked",...}` (or `refused` with a diagnostic `code` such as `key-not-current`).
8. [Operator] If `roster.json` is later updated, replace `/srv/pol-upgrade/roster.json` per step 3 and re-run `deploy/zuchiangmai.com/deploy.sh --layer-only` (`archived.signed` stays `0`, `as.signed` updates changed entries in place).

**Import rollback**: Because V0.2 data is never modified, `rollback.sh --to-v02` works unchanged. To stop admitting further V0.2 migrations while staying on V0.3, clear the five `V02_*` values and run `deploy.sh --layer-only`. Once `serviceKeys` and `solaLogin` report `carried` or `kept`, `/srv/pol-upgrade/secrets` can be deleted after clearing `V02_CITY_KEYS` and `V02_SOLA_CRED` and running `deploy.sh --layer-only`.

## Social Layer Automatic Intake

V0.3's host (`packages/host` `sola-intake.ts`, zumind 0152) polls subscribed Social Layer groups every 10 minutes and signs events as the city, but only honors `sola/auto` and `sola/follow` records signed by a coordinator or curator **in office at signing time** (legacy V0.2 archive copies do not trigger intake).

1. [Operator] After V0.2 data import completes, set `SOLA_INTAKE=on` in the values file and run `deploy/zuchiangmai.com/deploy.sh --layer-only` (`--data` copies keep intake off automatically).
   - **Check**: `ssh <PROD_SSH_HOST> 'journalctl -u pol --since -5min'` has no `[sola]` errors, and `"id": "sola"` has `"auto": true` in `layer.rendered.json`.
2. [Owner] Wait for the reviewer(s) who enabled auto-intake and followed the group in V0.2 to upgrade, join the city, and regain their office—their device automatically re-signs `sola/auto` and `sola/follow` once their office is restored (`packages/upgrade/README.md`). Within one 10-minute cycle, intake resumes and re-signs previously imported Social Layer events under the city's key (up to 60 per round, seamlessly replacing the legacy read-only entries while preserving RSVPs and archive links). **Do not toggle auto-intake off "just to test"**, as disabling it unlists city-ingested events pending manual review.
   - **Check**: In `/.well-known/pol-upgrade/report`, those reviewers have non-null `did` and `office: 0`, and Curate -> Social Layer shows the group synced.
3. [Any Coordinator or Curator] If the original V0.2 reviewer never upgrades or no longer holds office, subscribe to the group and enable auto-intake directly in Curate -> Social Layer using V0.2's start date, recurrence setting, and tags.
4. Outbound publishing to Social Layer uses the carried `solaLogin` (or a fresh coordinator login in Curate) plus the re-signed `sola/bind` group link. Events originating from V0.2 are **never** auto-republished to Social Layer to prevent duplicates (use manual resend in Curate only for an event confirmed never sent).

## Subsequent Releases

[Operator] Run `deploy/zuchiangmai.com/deploy.sh` (without `--first` or `--create-city`), always checking `--dry-run` first. Use `deploy.sh --layer-only` when only operator values changed.

Verify dynamic `<head>` metadata from outside after deploying: `node scripts/release-smoke.ts head https://zuchiangmai.com` (if the home title falls back to `"Polis"`, inspect `journalctl -u pol` for `head` warnings and nginx `error.log` for `pol-head/page` timeouts).

Daily snapshots run automatically at 21:00 UTC into `/srv/pol-snapshots` (see README "Backups"). If a release upgrades `catalog.sqlite`'s schema version, the first boot rebuilds the catalog from per-author stores (progress logged every 5s in `journalctl -u pol`; smoke checks wait up to 15 minutes).

## Rollback

Trigger an immediate rollback (never debug live on production) if any of the following happens:

- `deploy.sh` fails post-switch live smoke or public URL checks;
- Within 15 minutes of switching, `/` or `/.well-known/zu-svc` is not `200`, `pol` crash-loops, or sustained `5xx` errors appear;
- Upgraded V0.2 devices lose identities or fail to read V0.2 records (roll back immediately before more residents open the site);
- The owner calls a rollback.

| Scenario | [Operator] Command | Effect |
|---|---|---|
| New V0.3 release has a regression; previous V0.3 release was healthy | `deploy/zuchiangmai.com/rollback.sh` | Repoints `/srv/pol` to `/srv/pol-previous`, restarts `pol` and `pol-iroh-relay`, reloads nginx, and runs live smoke checks while leaving `/srv/pol-data` untouched |
| Initial cutover fails and must return to V0.2 | `deploy/zuchiangmai.com/rollback.sh --to-v02` | Stops and disables `pol`, `pol-iroh-relay`, and nginx `pol`, then re-enables and starts `V02_UNITS` (including `iroh-relay.service`) on port `8000` over V0.2's untouched data directory |

Run `--dry-run` first to inspect commands. Rolling back across a `catalog.sqlite` schema bump triggers an automatic catalog rebuild from per-author stores without data loss. After `--to-v02`, re-enable V0.2's release controller if desired; records written to V0.3 remain safely in `/srv/pol-data`, and V0.2 IndexedDB state on resident devices remains intact. If `<V02_DATA_DIR>` itself were ever damaged, stop V0.2 and run `backup.sh --restore-to /srv/pol-backups/v02-<time> <empty-dir>` before swapping it back in.

After rolling back: [Owner] notifies residents; [Developer] reproduces and fixes on preview before restarting from "Days Before Cutover".

## Resident Announcement

> The city will upgrade to V0.3 on `<date>` at `<time>` (`<timezone>`), during which `zuchiangmai.com` will be unavailable for about `<minutes>` minutes. After the upgrade, open `zuchiangmai.com` on the same device and browser you used in V0.2, choose **Upgrade** to bring your identity forward, and apply to join in **Passport**—the city will recognize you automatically and restore your existing roles. Notices, events, and archive items you authored in V0.2 will be re-signed by your own device; your identity and records stay on your device and are never deleted by the upgrade. If you previously rotated keys, use your latest active device. Old V0.2 invitation and legacy links will no longer work—please request a fresh link if needed. Contact `<channel/person>` if you run into any issues.
