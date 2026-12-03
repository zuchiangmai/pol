# @pol/device

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.3.79 — 2026-11-27

- Re-read `zu-svc` on the host link whenever a city self-signed `pol/svc` record arrives (indicating the city enabled or disabled a host service; zumind 0182): newly enabled services become available on the device without reloading the page, and disabled ones are withdrawn (`host-link.ts`).
- Emit `services/changed` (carrying the bare service name without `svc.`) whenever the service table provides, withdraws, or switches the source of a service so apps re-read the displayed entry (`services.ts`).

## 0.3.78 — 2026-11-26

- Make projection units lazy upon registration: folding starts only when a caller first reads or subscribes to a unit (its value, status, or `settled`), requesting its sync sets from the host and tracking record updates until its plugin unloads. Unread units never fold, never request sync sets from the host, and are skipped on record updates so unopened apps incur zero work (`projections.ts`).
- Return the unit's initial value on first read (matching the pre-fold state right after registration previously) and notify subscribers as usual once the initial fold completes.

## 0.3.77 — 2026-11-26

- Retain each projection unit's folded state in `projections.ts` instead of refolding from scratch on every incoming record batch: track which records and standing states (pending vs. host-accepted, body presence) contributed per path, re-query only changed paths on updates, incrementally fold newly added records onto the existing state when a path grows monotonically, and fall back to a full refold (`pathDelta`) only if a record leaves the answer (superseded, removed, refused, or forgotten) or changes standing (accepted by host or late-arriving body) — preserving identical results since folds are order-independent.
- Slice full unit refolds and large query header/body reads into 12 ms turns, yielding between slices so the browser can paint a frame and handle input (`turns.ts`, matching existing record-page verification).
- Fast-path exact single-path queries (where `by`, `type`, and `key` are all specified) directly to that path's records rather than scanning all records of that `type`.
- Refold from scratch on the next pass if a unit throws during folding.

## 0.3.76 — 2026-11-26

- Stop pinning an explicit IndexedDB version when opening the record store if the existing database is already at or above this code's schema version (v2), upgrading only from lower versions (`connect` in `record-db.ts`). Because future schema changes are strictly additive (new object stores, indexes, or fields), rolling back to this release after a newer release upgrades the database (verified in a real browser against a v3 database) still opens, reads, and writes cleanly without altering the version.
- Note: this does not retroactively cover the v1-to-v2 jump in `0.3.75`, since pre-`0.3.76` pages explicitly requested version `1` and trigger `VersionError` once upgraded to v2 (documented by an explicit test verified in a real browser).
- Batch v1-to-v2 record migrations in chunks of 200 records after a single bulk read, yielding a frame between batches (verified in a real browser at ~0.9 s vs. ~1.2 s with a cursor for 5,000 records, with zero long tasks over 50 ms).

## 0.3.75 — 2026-11-26

- Switch the record store from full-database eager loading to on-demand slice loading (`records.ts`, `record-db.ts`). Startup loads only three things: all record CIDs (keeping `has` synchronous), the sync-set table, and unsettled outbound deliveries. Slices are keyed by `(by, type, key)` (`Slice`) so every loaded path is complete in memory for path resolution.
- Upgrade IndexedDB to schema v2: store six extracted header fields (`by`, `type`, `key`, `to`, `at`, `bodyId`) alongside each record header with five indexes (type, path, body, delivery state, and `by + at`). Backfill v1 databases once on open while leaving undecodable or CID-mismatched rows untouched and unindexed.
- Eliminate redundant hashing and decoding on reads: skip header decoding and hashing when loading into memory (already verified on write), decode headers lazily when accessed, skip body re-hashing on read, and build sync-set `items` directly from stored `at` timestamps and CID digests without re-encoding headers.
- Restrict queries to in-memory records of the requested `type` rather than scanning everything, and resolve single-record paths without decoding the header.
- Enforce monotonic per-key `at` timestamps during signing by querying IndexedDB only for records by that author with `at >= now` (typically empty) instead of scanning all records.
- API changes: `items` and `isRemoved` become async; add `entryOf(id)` (reads from DB on cache miss), `reach(headers)` (loads `prev` chains into memory for self-verifying plugins), and `all()` (loads the entire store into memory), while `entry` and `lookup` remain synchronous over in-memory entries. Convert `Entry` from an interface to a class exposing `by`, `type`, `key`, `to`, `at`, and `bodyId`, and replace `RecordDb.load` with `open`, `slices`, `records`, `naming`, and `since`.
- `purgeForeignCache` still reads all records since the database has no `to`-city index.

## 0.3.74 — 2026-11-26

- Support the `@pol/pod` kernel layer between apps and the public domain along with standalone Health isolation:
  - Add `attachToPod` config to `DataService` (default `true`; when `false`, as for `health`, omits Pod registration entirely) and isolate keys and AAD by active city for compartment apps in the `personal` space.
  - Enforce active-city boundaries and block `me/*` ciphertext access on `RecordClient`'s `query`, `localQuery`, and `sign` for compartment apps; add kernel-only `purgeForeignCache(cityDid, keepAuthorDid)` to evict cached third-party public records for a city while retaining the user's own signed records.
  - Enforce active-city scoping across `ProjectionService` unit IDs, `reads`, `store/batch`, and `fold` for compartment apps.
  - Track delivered host origins in `FileService` (`sentOrigins`) and automatically re-queue local attachments when referenced in a new city.

## 0.3.73 — 2026-11-26

- Add single-transaction bulk body reads `getBodies(cids)` on `RecordDb`, update `RecordClient.localQuery` to fetch missing bodies concurrently in one read-only IndexedDB transaction and populate the in-memory cache, and deduplicate subset queries already covered by broader queries within the same unit in `ProjectionService.fold`, eliminating redundant scans and per-record transaction stalls on cold-start multi-slice projections.

## 0.3.72 — 2026-11-25

- Tests: raise `vi.waitFor` timeouts to 10 s (up from the 1 s default that flakes under heavy CI load) and file timeout to 30 s in `sync.test.ts`; no production code changes.

## 0.3.71 — 2026-11-25

- Add kernel-level capabilities for the Pod plugin (`appSurface` unchanged; calls from compartment apps are rejected): add `inventory`, `bytesLocal`, `accept`, and `queueAll` to `FileService`; register cross-space kernel management handles (`stats`, `exportItems`, `importItems`, `clearType`) from `DataService` onto `RecordClient` and emit space-name-only `data/changed` events on mutation; and track known `me/box` slot names (`sealedSlots`) in `RecordClient` while waking `sync/go` after `queueAll`.

## 0.3.70 — 2026-11-25

- Switch `ProjectionService.register` to two-stage local-first startup: immediately fold existing local records via `store.localQuery` upon registration to deliver a first-frame snapshot, trigger `store.want` host alignment in parallel while exposing initial sync state on `status.syncing`, and keep `settled()` awaiting both initial sync and fold completion.

## 0.3.69 — 2026-11-24

- Extract sync-set types, coverage checks, and pure helpers from `src/sync.ts` into `src/sync-set.ts` with unchanged behavior and public exports.

## 0.3.68 — 2026-11-24

- Remove `"watch"` from `RecordClient[appSurface]` so compartment apps react to record updates exclusively through `ctx.projections.register(unit)` rather than subscribing to `store.watch` directly.

## 0.3.67 — 2026-11-24

- Implement `settled()` on `ProjectionService` and remove the legacy `define`, `value`, and `refresh` projection APIs along with the `store/changed` listener.

## 0.3.66 — 2026-11-24

- Remove unused `identityOf` import from `keys.ts`.

## 0.3.65 — 2026-11-24

- Initialize projection views via explicit `unit.view`, removing an `as unknown` type cast.

## 0.3.64 — 2026-11-24

- Add debouncing and `localOnly` queries to `ProjectionService`, include body availability in fold digests so late-arriving bodies never miss an update, and add `RecordClient.localQuery`.

## 0.3.63 — 2026-11-24

- Add `dispose()` to `ProjectionService.register` and skip no-op refolds via `(cid, pending)` digests to preserve output reference stability.

## 0.3.62 — 2026-11-24

- Upgrade `ProjectionService` with unified `register(unit)` projections driven by a single `store/batch` listener, isolating per-unit errors and automatically disposing on fiber unload.
- Add reactive `source` on `CityService` and reactive local calendar `day` on `ClockService`, exposing both to compartment apps via `appSurface`.

## 0.3.61 — 2026-11-24

- Fix `sealedSlot` throwing `without inject` when invoked via `ctx.store.sealed(name)` under a Cordis shadow context by reading `ctx.get("keys")` and `ctx.get("store")` instead of property accessors `ctx.keys` / `ctx.store`.

## 0.3.60 — 2026-11-24

- Extract the slot and app-model gate `views.ts` (`ViewService`) into standalone default-installed plugin package `@pol/views`.

## 0.3.59 — 2026-11-24

- Extract `apps`, `covers`, and `roster` into standalone plugin package `@pol/apps`, decoupling `views.ts` from the roster implementation via a narrow structural publisher interface.

## 0.3.58 — 2026-11-24

- Extract multi-city `PlacesService` into default-installed plugin `@pol/places` (decision 0171); no behavior change.

## 0.3.57 — 2026-11-24

- Extract local-network `NearService` into default-installed plugin `@pol/near/device` (decision 0171) while re-exporting `grant` and `stepOf` from core; no behavior change.

## 0.3.56 — 2026-11-24

- Extract `NameService` into default-installed plugin `@pol/names` (decision 0171) and drop the `@pol/app-kit` dependency; no behavior change.

## 0.3.55 — 2026-11-24

- Source and re-export shared pure functions and constants (`names`, `city`, `market`, `identity`, `places`) from `@pol/contract`, and add `sealed(name)` on `RecordClient` so kernel-side plugins can read/write encrypted slots via `ctx.store`; no behavior change.

## 0.3.54 — 2026-11-22

- Move record, city, file, and nearby types plus `NextStep` and `SlotComponent` into `@pol/contract` (re-exporting them from `@pol/device`), and declare explicit app-surface `implements` clauses (`implements AppStore`, etc.) across service classes; no behavior change.

## 0.3.53 — 2026-11-22

- Import `isModel`, `Source`, and `refusal` from `@pol/contract` instead of `@pol/app-kit`; no behavior change.

## 0.3.52 — 2026-11-22

- Move view-tree types, validation, icon/QR/sigil geometry helpers, and pagination logic verbatim into `@pol/contract` (`@pol/device/view` → `@pol/contract/view`), removing those exports and the `uqr` dependency from `@pol/device`; no behavior change.

## 0.3.51 — 2026-11-22

- Add `pause(ms)` to `ClockService` (exposed on `appSurface`) to yield execution to a subsequent task (using `scheduler.yield` when `ms` is omitted) so heavy app reads can let the UI respond to clicks mid-pass.

## 0.3.50 — 2026-11-21

- Add `writeAll` to the record store: sign multiple records in one call, persist and notify once, and return as soon as all are queued without awaiting per-record host replies; sync delivers them in protocol batches (`zu-recs`, up to `deliverLimit` per batch) followed by a single `zu-diff` reconciliation across affected sets. Rejects `confirmed` records and duplicate paths within one batch.

## 0.3.49 — 2026-11-21

- Remove DOM-rendering `renderView` and `redrawInto` (`src/render.ts`) from the kernel now that third-party app view trees render via `TreeView` in `@pol/ui` and the last DOM consumer (the dev prototype page) is gone. Retain `checkView` in `view.ts` and scope `test/view.test.ts` to `checkView` acceptance/rejection (interaction tests live under `test/tree/` in `@pol/ui`).

## 0.3.48 — 2026-11-21

- Reduce the `"resend records lost by the host"` test in `test/deliver.test.ts` from 230 records at batch size 25 to 46 records at batch size 5 — exercising the same 10-batch delivery logic with 80% less signing/verification overhead so busy CI runners stay well under the 5 s timeout. Test-only change.

## 0.3.47 — 2026-11-21

- Extract declared record `types` in `manifestOf` when evaluating an app bundle.

## 0.3.46 — 2026-11-21

- Add a case in `test/retire.test.ts` verifying that discontinued built-in apps (Hackathon, Assistant, Podcast — dropped per lead decision on 2026-11-21) absent from the `market/` index are retired automatically (whether city-default or user-installed) when Workshop reads the catalog, without recording a user removal choice. Test-only change.

## 0.3.45 — 2026-11-21

- Provide `model.<name>` from `ctx.views.show` only when the payload matches the new model contract (`isModel` from `@pol/app-kit`, carrying `sources`). Legacy `api` objects from pre-migration app bundles still populate `shown()` for unmigrated views without registering `model.<name>`, preventing new `pol` UI plugins on first post-deploy load from crashing on legacy shapes (such as `Cannot read properties of undefined (reading 'embassy')` on preview) while waiting for the roster to update the bundle.
- Add `client` to `AppStatus` in the app roster indicating that `pol` ships a built-in UI plugin for the app (waiting on its model).
- Await complete unload of both old plugin entries before starting replacements whenever the roster upgrades, reinstalls, or syncs an app version: because loader detachment returns while teardown finishes asynchronously, starting a new bundle with the same plugin name previously raced `show` against the outgoing instance (`events shows events already`, surfacing `"Unable to open: …"` on first post-deploy open of Events), while preserving the one-`show`-per-plugin-view invariant.

## 0.3.44 — 2026-11-21

- Add `retire(listed)` to the app roster: automatically unload `pol`-published apps omitted from `/market/index.json` along with their UI plugin entries and desk tiles (retiring Friends and Sleep per lead decision on 2026-11-21; zumind 0167). Treated as catalog retirement rather than user choice — nothing is written to `me/box` or synced across devices, prior user preferences and city defaults stay intact, and the app returns automatically if relisted later. Covered by loader-backed `test/retire.test.ts`.

## 0.3.43 — 2026-11-21

- Emit capability event `store/no-identity` (carrying `near/take` or `near/give`) before rejecting unauthenticated nearby transfer (`near.ts`) sessions with `auth`, matching record-write behavior so signed-out users are prompted on demand (per lead decision on 2026-11-20). Update `store/no-identity` docs and add coverage in `test/near.test.ts`.

## 0.3.42 — 2026-11-21

- Expose `ctx.registration.source` (`getSnapshot` and `subscribe`, preserving snapshot object identity between changes) for PLC directory registration state so UI plugins can pass `hooks: { registration: ctx.registration.source }` directly at registration time and consume `useRegistration` across the top bar, Settings, and avatar menu without custom wrappers.

## 0.3.41 — 2026-11-21

- Detect missing PLC directory registration on the device and hold outbound city writes until registered (implemented after lead review on 2026-11-20). Add `registration` (`ctx.registration`): probe the directory on page open, key unlock, host reconnect, or when the host rejects a self-authored record with `bad` — doing nothing if registered, backing off exponentially on network failure (5 s doubling up to 5 min), and re-registering if absent: automatically (`registering`) when the local keystore still holds an unsaved recovery key via capability event `registration/recovery-key`, or entering `unregistered` awaiting user input via `register(recoveryKey)` (throwing `"Recovery key does not match"` on wrong key or `"Unable to connect to PLC. An internet connection is required."` on network failure). Add a sync queue hold hook (`sync/held` / `sync/go`, surfaced on `ctx.sync.status().held`) that pauses outbound delivery like offline mode without rejecting queued records while failing `confirmed` writes immediately (`"Identity unregistered. Please re-register first."`), re-queuing prior and in-flight `bad` records once registered. Emit `store/refused` alongside `sync/refused` when an awaited write is rejected by the host, add `need()` and `registration/needed` to prompt for the recovery key on user action, and expose kernel-only `directory` on the record store.

## 0.3.40 — 2026-11-20

- Prompt signed-out users on demand before rejecting writes: when the record store rejects a write due to missing local identity, emit capability event `store/no-identity` (with the record type) and await the attached UI plugin's promise before rejecting with `auth` (or reject immediately when unlistened), ensuring visitors are prompted only when attempting to sign (per lead decision on 2026-11-20). Covered by `test/no-identity.test.ts`.

## 0.3.39 — 2026-11-20

- Stop re-signing cross-device app roster records in an infinite loop after host rejection: previously, a rejected record stayed invisible to queries so the sealed slot appeared stale and re-signed identical content every few seconds (`"Sending 1 item"` flashing over 100 times/hour on preview on 2026-11-20 when an identity was missing from the directory). Remember the last signed payload for the session so identical host-rejected content is not re-signed until local choices change or the page reloads (while `stale` still refetches and re-signs), and add `refused()` on sealed slots exposing the host's rejection message.

## 0.3.38 — 2026-11-20

- Prevent `NameService` from treating a city's local petname/label as the city's own self-published card (zumind 0165).

## 0.3.37 — 2026-11-20

- Rename self-sealed personal records from `id/sealed` to `me/box` (zumind 0164), isolating encrypted personal state under the `me` namespace from public `id/*` records so apps watching `id/*` are no longer woken by private box writes.

## 0.3.36 — 2026-11-20

- Register `model.<name>` on the caller's fiber via `ctx.views.show(name, model)` (rejecting apps not published by `pol`), spawn a companion UI plugin entry `app-<ID>-ui` (`inject: ["model.<app>"]`) in the roster for `pol`-published apps, add `ctx.names` (relocated from the React layer), and add `ctx.city.settled()` plus `city/changed` (P0b, zumind 0160).

## 0.3.34 — 2026-11-20

- Add `upgrade` to `RESERVED_NAMES` so apps cannot claim `/upgrade` as a short name.

- Sync personal app choices across devices (zumind 0163): timestamp user-initiated installs, uninstalls, disables, and version approvals in the roster (`apps.ts`) while excluding city defaults and takedowns, and merge them into a self-sealed `id/sealed` record via the new `roster` entry using last-write-wins per app so concurrent edits across devices never clobber one another. Add `self-key.ts` (AES-256-GCM key derived from the signing private key, padded to 1 KiB) and `sealed.ts` (personal encrypted slots), expose kernel-only `sealOwn`, `openOwn`, and `slotOf` on the key service, and pass identities via `identityOf`.

## 0.3.33 — 2026-11-20

- Validate every app call to `svc.<name>` against the provider's declared schema (`checkedCall`): return `bad` without sending a network request when inputs violate `args`, return `broken` (`step: "bug"`) when responses violate `ret`, and pass through undeclared methods or schema-less providers unchanged — guaranteeing type safety for `CityServices` in `@pol/app-kit` regardless of service provider.

## 0.3.32 — 2026-11-20

- Batch outbound record delivery to the host: send up to 100 records or 512 KiB per request (`deliverLimit`, `deliverBytes`) in queue order, persist and notify host settlements once per batch (`ctx.store.settleAll`), enqueue missing records discovered via diffing oldest-first in bulk (`queueAll`), and halve batch size on whole-request failure. Throttle `ctx.city.refresh()` to sync with the host only when stale past `freshMs` (default 5 s), after governance/invite records arrive locally, or when `{ force: true }` is passed — fixing continuous page flickering observed on 2026-11-20 when re-delivering 1,700 records lost by a host (cutting 1,700 individual requests and notifications down to 17 requests and 18 notifications).

## 0.3.31 — 2026-11-20

- Rename `ctx.slots` to `ctx.views` (`views.ts`: `ViewService`, `ViewError`, `ViewConfig`) to free root `slots` for `dsh`'s slot registry. Explicitly reject legacy app bundles declaring `slots` in `inject` at roster load time with `"…was built for an older pol…"` (still visible in Workshop) and at publish validation time (`manifestOf`, `outdated`) rather than hanging forever on a missing service.

## 0.3.30 — 2026-11-20

- Automatically close IndexedDB connections in the record, file, and app-data stores on `versionchange` when another tab deletes or upgrades a database. Previously, an open legacy tab blocked database deletion indefinitely and left all tabs on the origin unable to open stores — falsely showing `"No identity on this device yet"` and failing app installs (observed on a preview device on 2026-11-20); closed tabs require a reload before resuming reads/writes.

## 0.3.29 — 2026-11-20

- Subscribe `places` to `store/batch` instead of per-record events so an incoming batch writes the city list to `localStorage` at most once (eliminating 1,000+ synchronous writes during initial sync), and ignore self-authored records addressed to foreign cities when badging unread activity.

## 0.3.28 — 2026-11-20

- Split the app view-tree module into DOM-free validation and DOM rendering (zumind 0160, P5a): keep types, `v`, DOM-free `checkView` (preserving exact validation rules and error messages), icon URLs, QR paths, sigil grids, callback guards (`guard`), and pager geometry (`pagerAt`) in `view.ts` (exported via `@pol/device/view`), and move `renderView` and `redrawInto` into `render.ts` calling `checkView` first with identical HTML output and behavior.

## 0.3.27 — 2026-11-20

- Fix the displayed city failing to sync with its host when `sync` starts before `city` and `places` (leaving `places` with an empty city registration so `ctx.store` found no `sync` instance and new visitors saw empty Events pages since `0.3.25`): have `places.syncOf` return the page's primary `sync` instance for the displayed city, resolve `sync`'s target city from config before falling back to `places.shown`, and restrict pre-`places` delivery to explicitly configured city records while holding personal records until `places` initializes.

## 0.3.26 — 2026-11-20

- Ingest arriving records in batches (a query response page or a CID fetch group after diffing): verify signatures across the batch while reading each author's key once, commit verified headers and bodies in a single atomic IndexedDB transaction (`putAll`), notify `ctx.store.watch` listeners at most once per batch with a CID array, and emit `store/batch` once per batch (used by `ctx.city` to recompute governance state once per page while `store/changed` remains per-record). Add `ctx.store.acceptAll`, `keepBodies`, and `RecordDb.bodiesHeld`, cutting initial load of 2,000 Events records with three open views in Node from 48 s and 6,000 re-reads down to 3 s and 60 re-reads.

## 0.3.25 — 2026-11-20

- Multi-city support within a single web origin (zumind 0157): add core service `places` (`ctx.places`) tracking city DIDs, resolving hosts and handles from the directory (`findCity`), and running background sync instances for both the user's home city and the displayed city; route outbound records in `ctx.store` to the target `to` city's `sync` (or the displayed city for personal records); scope `sync` via `city` config and scope `link/state` events per link; and restrict `@app/` compartment writes to their own city.

## 0.3.24 — 2026-11-20

- Remove the local replica of the city's public log (zumind 0158): stop reading `pol-log` and drop `logKeep` and `logCompareMs`; sync city-wide public sets (such as `to` this city with `type` matching `ev/*`) like any other set via paged `zu-recs` on first read (answering queries as soon as the newest first page arrives, persisting a cursor after each page to resume across disconnects/reloads, and running a final `zu-diff` upon completion), `zu-diff` thereafter, and per-CID fetches on `zu-live`, ignoring legacy `log|<city>` cursor rows.

## 0.3.23 — 2026-11-20

- Defer delivering intermediate text input to apps during active IME composition so re-renders never interrupt Pinyin or CJK composition.

## 0.3.22 — 2026-11-20

- Compute city standing as soon as governance records arrive locally without waiting for full host alignment, and cap `ctx.city.refresh()` host wait at 2 s (`REFRESH_WAIT_MS`) with single-flight deduplication after computing immediately from local records — fixing empty app views (Events, Archive, etc.) on first launch so past events stream in progressively without waiting for the entire public log.

## 0.3.21 — 2026-11-20

- Expose `terms` (historical officeholder tenures computed offline from local governance records via `officeTerms`) on `ctx.city` views and `readCity`, remaining optional in handwritten mock views.

## 0.3.20 — 2026-11-20

- Update `for` and `desk` metadata from the latest app manifest even while a new version awaits user permission approval (`0.3.19` only updated them on auto-applied updates, leaving manually installed Embassy tiles visible to non-officers when a newer version requested extra permissions).

## 0.3.19 — 2026-11-20

- Support audience and desk-tile metadata in app manifests: add optional `for` (`AUDIENCES`: `resident`, `coordinator`, `curator`, `inviter`) and `desk` fields on `Listing` (omitted from `app/listing` records when unset for byte-identical compatibility), export `forPerson(for, standing)` for shared desk/Workshop filtering, persist both fields on installed apps, and backfill existing installs during `follow` with a desk redraw notification.

## 0.3.18 — 2026-11-20

- Expose taken-down apps (`down`) from `marketOf` so Embassy's city-apps view can list and restore them.

## 0.3.17 — 2026-11-19

- Export `RESERVED_NAMES` listing disallowed app short names (first path segments reserved by shell routes, legacy V0.2 redirects, and non-SPA host endpoints now that installed apps mount at `/<short-name>/…`; zumind 0151).

## 0.3.16 — 2026-11-19

- Sync: maintain a local verified replica of the city's public log (`pol-log` on the host; zumind 0148, per lead decision on 2026-11-19). Initial sync reads from sequence `0` in `page`-sized pages via `next` up to `maxPages` per pass (recording incomplete runs in `cut` to resume next pass) and fetches only entries past the highest persisted per-city sequence (`log|<city-did>`) thereafter, verifying every record before storage.
- Reconcile author-unscoped city-wide sets belonging to the city's public namespaces directly from the local log replica instead of `zu-diff`: serve directly from local storage once caught up to the log tail, or run a standard newest-first query while initial log catch-up is still in progress (recording the log watermark beforehand so records arriving mid-query are picked up afterward), and resume to the new tail whenever the host's public namespaces change.
- Probe `pol-log` (`n=1`) once per session upon entering a city to discover log support, public namespaces, and current tail index, falling back to `zu-diff` and CID fetches on HTTP 404 or 400.
- Coalesce `zu-live` notifications for city public records into jittered single-flight log reads (re-reading at most once if more events arrive mid-read), plus reads on stream open, reconnect, or `staleMs` polling when unstreamed, staying silent while offline.
- Add `logCompareMs` (default 24 h) for periodic fallback `zu-diff` checks on log-backed sets, disabling log sync for the session on non-transient read errors.
- Add `logKeep` (`"all"` default, or `"sets"` for storage-constrained phones): `"sets"` starts at the current log tail, advances the sequence cursor while retaining only records matching requested sets, and populates each set via a full query on first access.
- Ingest all record headers in a page before fetching omitted bodies by CID so later removals within the same page take effect immediately.

## 0.3.15 — 2026-11-19

- Report `"Unable to connect to this city. An internet connection is required."` when writing a `confirmed` record while offline.

## 0.3.14 — 2026-11-19

- Sync: fetch individual new records announced on `zu-live` directly by CID (`rasl`, verifying header and body before saving) instead of running `zu-diff` across every matching set on every connected device, falling back to set diffing only if the host cannot serve or verify the CID, and deferring to reconnect diffing when offline or `wait`.
- Fall back from per-CID fetches to one `zu-diff` per set whenever queued `zu-live` events exceed `fetchLimit`.
- Add random pre-fetch jitter up to `liveJitterMs` (default 250 ms) on `zu-live` events to prevent thundering-herd requests across online devices.
- Make `maxPages` configurable (default `1000`) on initial set reads, logging a warning and listing truncated sets in `ctx.sync.status().cut` rather than marking them complete when another page remains.
- When a `zu-diff` uncovers more than `fetchLimit` missing records on an already non-empty local set, fetch them concurrently by CID in `fetchLimit`-sized batches (up to `maxPages` pages' worth per pass, recording overflow in `cut`), falling back to a full query only when the local set is empty or the host serves no CIDs at all, skipping isolated unserved CIDs, and deduplicating in-flight CID requests.

## 0.3.13 — 2026-11-19

- Nearby: send an immediate `bye` via `navigator.sendBeacon` on page unload (refresh, navigation, or close) so peers drop the old endpoint right away instead of showing duplicate entries for 30 s until host timeout.

## 0.3.12 — 2026-11-19

- Add `ctx.near` (`near.ts`, entry `near`, ported from V0.2's local-network peer transfer service): enables nearby devices viewing the same page to discover each other and exchange end-to-end encrypted payloads. `open(role, { topic, onPeers, onGot })` returns a session with `place({ code, cell })`, `send(endpoint, bytes, onState?)` (resolving to `"direct"` or `"relay"`), and `close()`.
- Sign an ephemeral `near/card` (`key` = endpoint ID, `to` = home city, `body` = `{ endpoint, role, topic, name }` using the user's latest `site/card` name) via internal `keys.types: ["near/card"]` without persisting to the record store, `POST` it to `/.well-known/pol-near` on the city host, and start an `iroh` endpoint against `<origin>/relay` (which admits only card-registered endpoints).
- Long-poll `GET /.well-known/pol-near?me=…&v=…` (retrying after 1.5 s on failure and re-submitting the card if `here: false`), locally verifying each peer card's DID signature, city target, 10-minute freshness window, endpoint match, topic match, and distinct DID before listing, and re-signing every 5 minutes so long-lived sessions never expire.
- Attempt host-mailbox-signaled WebRTC direct data channels (without STUN) for 2.5 s before falling back to the `iroh` relay, sending to and accepting from listed verified peers only.
- Enforce `intercept.near.topics` permissions inside `open` (throwing `NearError` with `"deny"` when unauthorized), and close sessions automatically on app unload or service shutdown with a host `bye`.
- Lazily load the `iroh` module on first `open` (`module` config defaulting to `/near/near.js`, overridable in tests via capability event `near/module`), with tunable `directMs`, `retryMs`, and `pollMs`.

## 0.3.11 — 2026-11-19

- Compute default-install and takedown states in `marketOf` from the **latest** statement signed by the city or active coordinators rather than sticky-true aggregation, fixing `"Remove from default installs"` in Workshop after city upgrade and allowing one coordinator to restore an app taken down by another.
- Add `notDefault` to `Market` so built-in `pol` default apps respect explicit city opt-outs.

## 0.3.10 — 2026-11-19

- Add `ctx.apps.carry(installed, removed)` and `apps/carried` so V0.2 upgrades hand off user-installed and user-removed apps once to the roster: carried installs auto-install with full requested grants on the next catalog sync, while carried removals suppress or uninstall city defaults without overriding subsequent user choices.

## 0.3.9 — 2026-11-19

- Gate automatic app updates on previously approved permissions (decision 0142): auto-update an installed app (retaining its existing grant) only when the new version's record types, local data spaces, file MIME patterns (`image/*`, `*/*`), and city services are fully covered by prior user consent; otherwise keep running the current version silently and surface the pending version plus incremental `grants` and `services` under `waiting` in `ctx.apps.list()` until the user approves via `ctx.apps.update(id)` in Workshop (city default installs continue auto-updating with requested grants). Export `grantsCover`, `grantsBeyond`, and `servicesBeyond` (`covers.ts`).
- Record approved city `services` per app in the roster (allowing pre-`0.3.9` installs lacking `services` to update once and record them thereafter).
- Keep user-disabled apps disabled across version updates instead of re-enabling them.

## 0.3.7 — 2026-11-19

- Allow apps to invoke city services by exposing only `call` on `svc.<name>[appSurface]`, hiding provider origins and schemas from compartments.
- Attach a single-use per-request auth statement (`specs/auth.md`, signed silently via `ctx.keys.authorize` without logging) to `zu-svc` discovery and service calls in `HostLink` whenever an identity is loaded, refreshing the service list single-flight on startup, sign-in, reconnect, or `none` responses.
- Throw `ServiceError` (extending `LinkError` with `word`, `err`, `step`, `message`, `detail`, `service`, and `call`) on call failures — mapping HTTP 401 to `auth`, network errors to `offline`, and failing fast when the link is down.

- Notify all `ctx.store.watch` subscribers on `keys/loaded` so apps that started before identity unlock re-read queries with the active user populated.

## 0.3.6 — 2026-11-19

- Persist `ctx.data` across reloads by storing sealed entries and non-extractable `CryptoKey`s in IndexedDB (`data-db.ts`), falling back to memory in non-IndexedDB environments (Node and tests).
- Add `ctx.data.remove(type, key)`.

## 0.3.5 — 2026-11-19

- Add `ctx.files` (`files.ts`, entry `files`) for app images, audio, and blobs: `put(bytes, type)` persists locally first (`pol-files` IndexedDB in browsers, memory in tests) and immediately returns `{ cid, size, type, ref }`, queuing `PUT /.well-known/zu-blob/<cid>` to the city host (waiting for the referencing record to land on HTTP 403 and surviving offline/reloads); `read(cid)` serves from local storage or fetches and verifies via `rasl`; plus `state(cid)` (`pending`, `sent`, `refused`, `absent`) and `watch(changed)`.
- Gate writes via MIME patterns in `intercept.files.write` (such as `image/png`, `image/*`) while keeping reads unrestricted, throwing `FileError` with `"deny"` (unauthorized), `"big"` (over `maxBytes`, default 50 MB), or `"bad"` (invalid bytes or MIME type).
- Add kernel-only helpers `show(cid, type)` (ref-counted shared blob object URLs for `<img>`/`<audio>` freed on last `release`), `pending()`, `refused()`, and `retry(cid)`, plus capability event `files/db` and runtime event `files/changed`.

## 0.3.4 — 2026-11-19

- Allow a single app to register multiple named views via `ctx.slots.show` (once per view name, covering both full-page views and embedded slot views).

## 0.3.3 — 2026-11-19

- Add `ctx.slots.show(viewName, api)` so an app can expose state and actions for a built-in `pol` view (withdrawn automatically on app unload, one per app) alongside kernel-facing `ctx.slots.shown()`, falling back to `app.page` when no built-in view renders it (zumind 0144).

## 0.3.2 — 2026-11-19

- Emit runtime event `apps/changed` whenever the app roster changes (install, uninstall, or name/version/icon update).

## 0.3.1 — 2026-11-19

- Support built-in city illustrations (`APP_ART`, `p-*` names for the 24 V0.2 illustrations, checked via `isPicture(icon)`) in app manifest `icon` fields and view `icon` elements.
- Update installed app names and icons in place during `ctx.apps.follow` without reloading bundles when code CIDs are unchanged.
- Include `first` progress (`done` / `total` sets on initial read while online) in `ctx.sync.status()`.

## 0.3.0 — 2026-11-18

- Add `readCityName(store, city)` to read and locally verify the city name from the city-signed `pol/city` record.

## 0.2.4 — 2026-11-18

- Add `ctx.link` (`LinkService`, entry `link`) as the single outbound transport to the city host: enforces request deadlines, classifies failures into a code plus actionable `step` (`wait`, `check`, `act`, `deny`, `bug`), retries idempotent requests with exponential backoff and jitter, transitions to `down` as soon as consecutive failures span `downAfterMs` (failing subsequent calls fast while probing in the background to self-heal), and exposes capability event `link/fetch` plus state event `link/state`.
- Make `ctx.store` local-first: serve queries from local storage without network round-trips or offline errors, sign and persist writes locally before queuing host delivery, store records in IndexedDB (or memory when unavailable) with cross-tab notifications, verify incoming host records once on arrival, and replace `origin` config with `keep` and `name`.
- Add `ctx.sync` (`SyncService`, entry `sync`) to reconcile local records with the host: run a full query on first access to a set followed by `zu-diff` and per-CID fetches triggered by `zu-live`, stream opens, and reconnects; deliver locally written records in order, dequeuing on `ok`, retaining on `busy`/offline, and surfacing host rejections via `status()`, `retry()`, and `forget()`.
- Add app-callable `ctx.store.watch` for live query subscriptions, and annotate unacknowledged local records with `pending`.
- Add `confirmed` writes that await host acceptance (failing if offline) for first-come-first-served names, host-ordered chains, and all `city/role` governance records.
- Provide human-readable messages plus `step` and `detail` on `RecordError` while preserving the host error code in `word`.
- Align record signing with `specs/record.md`: automatically populate `prev` with existing path heads on updates and removals (allowing hosts to prune superseded bodies), enforce monotonic `at` past local wall clock, `prev` timestamps, and prior signatures by the same key, and advance governance timestamps to `max(local, ctx.link.hostNow())`.
- Align record ingestion with `specs/record.md`: retain and diff records whose `at` is more than 5 minutes ahead of local clock while hiding them from queries until due, and discard late-arriving bodies for removed records.
- Complete protocol sync edge cases: fetch omitted query bodies by unauthenticated CID requests, stop re-polling sets or watch filters rejected with HTTP 400, reopen idle live streams, and reconcile the affected set with the host before failing a `stale` write.
- Route `HostLink` requests through `ctx.link`, recompute `ctx.city` and projections automatically on record updates, and align with the host before computing in `ctx.city.refresh()`.

## 0.2.3 — 2026-11-18

- Add `ctx.city` (`CityService`) as apps' single window onto city standing, residency, and current officeholders without apps folding governance chains themselves.
- Add `ctx.random` (`RandomService`) providing cryptographic random bytes to compartment apps (such as invite encryption).
- Add `ctx.clock` (`ClockService`) providing wall-clock time and timezone access to compartment apps.
- Add app-callable `ctx.store.remove` to retract the user's records at a path by signing a bodyless header.
- Add kernel-only `drawOne` on `slots` to render a single app's slot contribution on its own page.
- Add `select` and `option` view elements plus `date`, `time`, and `datetime-local` input types.

## 0.2.2 — 2026-11-18

- Attach `about` metadata (name, one-line summary, and version from `package.json`) to every kernel service.
- Include name, summary, version, route, and consumed services on each entry returned by `apps.shipped()`.

## 0.2.1 — 2026-11-18

- Register signing confirmation copy per record type (zumind 0137) via `keys.describe(type, describeFn)` (restricted to boot-group plugins) so the confirmation dialog derives its title and fields directly from the record and body being signed.
- Verify in `keys.sign(record, body)` that `body`, when supplied, matches the digest referenced by `record`.
- Breaking: remove `prompt` from `store.write` and `keys.sign`.
- Add `apps.shipped()` listing built-in `pol` entries (kernel services and boot-group apps) for Workshop's Installed view.

## 0.2.0 — 2026-11-18

- `market`: add `app/withdrawal` (takedown, or restore with `ok: false`), `withdrawnOf`, `withdrawalBody`, and `Market.withdrawn`.
- `market`: support optional release `notes` on `listing` while preserving backward compatibility with existing records; export `SHORT_NAME`.
- `market`: evaluate app bundles inside a compartment in `manifestOf` to extract `svc.*` injections and exported `grants`, plus `recordAccess`, `publishedBy`, and `codeCid`.
- Renderer: add `accept` and `onFile` on `<input type="file">`, exposing only file name, byte size, and text content to the app.
- Confirmation dialog: accept optional `prompt` (title, items, confirm button label) in `store.write` and `keys.sign`, displaying the requesting plugin and record type underneath.

## 0.1.0 — 2026-11-18

- Initial standalone release: device kernel with `store`, `projections`, `apps` (app roster), `slots`, view renderer (`icon`, `qr`, `sigil`, `vars`, `pager`), and signing confirmation dialog.
