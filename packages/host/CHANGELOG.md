# @pol/host

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.2.44 — 2026-11-27

- `SERVICES.md`: documented the `switch` service toggle pattern, operator `offer` configuration, `pol/svc` records, non-destructive disabling, scheduled social posts firing while social publishing is disabled, replicas serving zero service plugins, and the `fixed` failure code (zumind 0182).

## 0.2.43 — 2026-11-27

- Added optional `tagline` field to the city card (zumind 0180): up to 60 characters after trimming leading/trailing whitespace (`CARD_LIMITS.tagline`); an empty string means unset, and passing an empty string in a coordinator's `pol/card` clears it. Validated by `cardChange`, preserved when the city re-signs its card, read by `card()`, and returned by `/.well-known/pol-city` when present. Legacy cards without `tagline` work unchanged; older clients and hosts ignore it (an older host receiving a `pol/card` that only updates `tagline` treats it as a no-op and logs a warning).

## 0.2.42 — 2026-11-26

- `SERVICES.md`: documented configuring social publishing app credentials by coordinators in Embassy (`keys`, `key`), with host environment variables serving as fallback (zumind 0179).

## 0.2.41 — 2026-11-26

- `CitiesService.site()`: returns the city website origin from the configured `endpoint` (the URL published in the city DID document's `pol` service entry). Used by `@pol/city-head` to write absolute URLs in `<head>` tags (zumind 0173); `pol-city` responses are unchanged.

## 0.2.40 — 2026-11-26

- Added `Cache-Control: no-store` to `404` responses from the sign-in relay `GET /.well-known/zu-relay/<room>` when a message has not arrived yet or the room does not exist, preventing browsers or reverse proxies from heuristically caching initial `404` responses and starving the receiving device of its key.

## 0.2.39 — 2026-11-26

- City-signed governance records (admissions, appointments) now compute `at` via `nextAt` so they strictly follow the record they respond to. Previously they used raw host millisecond wall time, which caused the city's own governance record to be rejected as `bad` and never re-signed—leaving listed coordinators permanently unappointed—whenever an admission landed in the same millisecond as the join request or the applicant's clock ran ahead of the host.

## 0.2.38 — 2026-11-25

- Updated `SERVICES.md`: documented social publishing city services (`bsky`, `farcaster`, `x`, `ins`) and updated the `CityServices` / `AppServices` registration path to `packages/contract/src/app.ts`.

## 0.2.37 — 2026-11-24

- `svcCall` now distinguishes service-level `allows` (returning 401 when unauthenticated) from call-level `wards` (consistently returning 403 `deny` when a publicly accessible service rejects a role guard, matching `provider.call()` semantics).

## 0.2.36 — 2026-11-24

- `svcCall` checks `provider.wards?.[call]` uniformly before reading the request body (returning 401 when unauthenticated and 403 `deny` with the denial reason when unauthorized), and re-exports `CallWard`, `CallWards`, and `ward`.

## 0.2.35 — 2026-11-24

- Extracted the 7 host city services (`ai`, `art`, `geo`, `link`, `shot`, `sola`, `stt`) and shared toolkit into standalone `@pol/svc-*` and `@pol/svc-kit` packages; added `madeBlobs()` to `RecordsService` for image-generating city services. Plugin IDs and `ctx.svc` service names are unchanged.

## 0.2.34 — 2026-11-24

- Removed the unused `feed` podcast RSS host service (`src/plugins/feed.ts` and the `./feed` export).

## 0.2.33 — 2026-11-24

- `sola-intake.ts` now breaks same-millisecond record ties via bytewise binary CID comparison (`compareCid`).

## 0.2.32 — 2026-11-24

- Replaced `as never` in `link.ts` with an explicit `LookupFunction` type and removed comma operators in `svc-probe.test.ts`.

## 0.2.31 — 2026-11-24

- Added an `asArray` type guard to `svc-kit` and eliminated all `as unknown` casts across `svc` and host plugins.

## 0.2.30 — 2026-11-24

- Extracted the LAN discovery host plugin `near` into the dual-sided `@pol/near/host` package (decision 0171), and re-exported `TooLarge`/`readLimited` from `@pol/boot/http`; no behavior change.

## 0.2.29 — 2026-11-24

- Re-exported `listen`/`CORS`/`problem` from `@pol/boot/http` in `http.ts` and `respond.ts`; exposed `personDir`/`openBlob`/`deliver`/`putBlob`/`cityKeys`/`solaCredentials` on `RecordsService` for host-side plugins via `ctx.records`. No behavior change.

## 0.2.28 — 2026-11-23

- `Storage.dids()` now skips non-directory entries when scanning `actors/` (`withFileTypes` checking `isDirectory()`), preventing `ENOTDIR` crashes on restart or catalog rebuild if stray files appear inside `actors/`.

## 0.2.27 — 2026-11-22

- Moved the eight city service descriptions (along with `STATE_CALL`, `KEY_CALL`, and shared schema shapes) into `@pol/contract/svc/…`; each plugin imports and re-exports `description` from there with no behavior change.

## 0.2.26 — 2026-11-21

- Added the `art` city service plugin (`@pol/host/art`) for text-to-image generation, initially powering event commemorative badges. `start { prompt, n?, aspect? }` starts a generation batch (up to 4 images) and `get { job }` polls progress; each image is stored as a host blob (`{ ref, mime, size }`, served via `/.well-known/rasl/<CID>`) and pruned after 1 day if unreferenced by any record (tracked via per-image marker files with creation timestamps under `<dataDir>/art/`). Backed by OpenRouter's images endpoint (`POST /images`, default model `google/gemini-2.5-flash-image`) behind `Illustrator`, accepting only PNG, JPEG, and WebP (verified by magic bytes). Uses the city's `openrouter` key with fallback to `OPENROUTER_API_KEY`; `state`, `key`, and key probing match `ai` and `stt`, probing `GET /key` for remaining USD credit. Open to residents with per-image quotas: 12/day per person, 80/day city-wide, 1 concurrent batch per person, and 2 concurrent batches city-wide. Disabled by default.
- Extracted `shot`'s blob storage and expiry cleanup into `blobs.ts` as `madeBlobs(storage, markDir)`, shared by `shot` and `art`; expiry now honors the timestamp written inside each marker file (falling back to file `mtime` if missing or unreadable).
- Added `Allowance.takeMany(n, …)` for atomic multi-unit quota consumption (taking all `n` or none), added `keyName` to `watchKey` (the city key slot name, defaulting to the service name), and downgraded key probe failure logs to `warn`.

## 0.2.25 — 2026-11-21

- Unified `state` and `key` response shapes across key-backed services (`ai`, `stt`) via `STATE_CALL` and `KeyReport` in `svc-kit.ts`: preserves `key`, `at`, `from`, `provider`, and `model`, adds `probed` (last host probe timestamp), `balance` (provider-reported decimal balance string), `currency` (ISO 4217), and `failed { word, status, at }` (last failed call or probe), and adds the `unreachable` status to `key` so transient provider connectivity failures do not mark a valid key `invalid`. Never exposes raw keys, prefixes, or fingerprints.
- Key probing: each service supplies a `Prober` (`ai` calls DeepSeek `GET /user/balance`; `stt` calls Soniox `GET /v1/models`), and `KeyProbe` runs on load, on key change, on coordinator `state { check: true }`, and every `probeMs` (new config option defaulting to 1 hour ±10% jitter; `0` probes only on explicit coordinator checks; values under 1 minute fail config validation). Probes time out after 15 seconds, run at most one at a time without blocking resident calls, cancel their timers on plugin unload, and replace `probeKey`.

## 0.2.24 — 2026-11-20

- Added the `shot` city service (`src/plugins/shot.ts`) to capture webpage screenshots for link-card previews (replacing V0.2's `shot.py`). `shot/start { url, width?, height?, full? } → { job }` and `shot/get { job } → { done, err?, failed?, ref?, mime?, size?, width?, height?, url?, at? }`; screenshots are stored as host blobs keyed by CID (`ref`) and immediately retrievable via `rasl`, with unreferenced blobs expiring after `keepMs` (1 day) via persistent marker files under `<dataDir>/shot/` across restarts. Identical URL and dimensions within `cacheMs` (6 hours) reuse the cached capture without consuming quota. Open to residents by default: 5/minute and 60/day per person, 600/day city-wide, and up to 2 concurrent browsers city-wide (1 per person).
- Runs `chrome-headless-shell` (or Chrome/Chromium) from the configured `browser` binary path, failing fast at plugin load if unset, missing, or non-executable. Spawns an isolated browser process per capture with a disposable profile directory, stripped host environment variables, sandbox enabled (unless `sandbox: false`), downloads and popups blocked, dialogs auto-dismissed, a fixed User-Agent, and whole-process-group termination after `timeoutMs` (30s), driven directly over Chrome DevTools Protocol pipes with zero extra dependencies.
- Routes all browser traffic exclusively through a local loopback HTTP proxy gate (`src/shot-gate.ts` bound to `127.0.0.1`): loopback bypass is disabled, browser-side DNS resolution is disabled, and QUIC plus non-proxied WebRTC UDP are disabled. For every request (top-level navigation, redirect, subresource, iframe, `fetch`, WebSocket), the gate permits only ports 80 and 443, verifies every resolved IP is globally routable on the public internet, connects directly to the verified IP to prevent DNS rebinding, drops rejected connections immediately, and caps total bytes transferred per screenshot at `netBytes` (64 MiB).

## 0.2.23 — 2026-11-20

- Exported `cityKeys(dataDir, city)` (`svc-keys/<city>.json`) and `solaCredentials(dataDir, city)` (`sola/<city>.json`) from the package entry point so the V0.2 upgrade tool can migrate legacy service keys and Social Layer credentials. Emitting the runtime event `svc/key` (carrying only the service name) reloads keys in `ai` and `stt` immediately without restarting the host.

## 0.2.22 — 2026-11-20

- Social Layer intake and publishing no longer treat legacy events preserved by the city on behalf of V0.2 authors as city-authored events (zumind 0165).

## 0.2.21 — 2026-11-20

- Added typed `provider(description, { callName: fn }, allows?)`: maps each call to a handler with input and output types inferred directly from the service description; missing handlers, extra undeclared calls, or mismatched `ret` payloads fail typechecking, and missing handlers also throw immediately at provider construction. Migrated `ai`, `stt`, `link`, `geo`, `feed`, and `sola` descriptions to `service()` and their handlers to `provider()`, removing manual `as string` input casts and typing `setKey` responses explicitly with no behavior change.

## 0.2.20 — 2026-11-20

- Updated `SERVICES.md` examples to use `views` (renamed from Pol's former slot service on device).

## 0.2.19 — 2026-11-20

- Updated Social Layer auto-intake documentation and tests to use `v02-ev/event` for legacy V0.2 events carried over by the city (zumind 0159); no behavior change.

## 0.2.18 — 2026-11-20

- Added `handle` to the `cities` plugin config for the city's domain handle (e.g. `polis.exe.xyz`). Rejects invalid handles (containing a scheme, missing a dot, raw IP addresses, trailing dot, or empty) at config load and normalizes uppercase to lowercase. Newly created cities include `alsoKnownAs: ["zu://<handle>"]` in their genesis PLC operation (zumind 0157).
- On every startup after loading city keys, the host fetches the city's latest audit operation from the PLC directory (`/<DID>/log/audit`, verifying signatures and chain links) and compares it against the configured `endpoint` (`pol` service URL) and `handle` (`zu://` handle): if different, signs and submits a rotation-key update; if identical, signs nothing. Omitted config fields leave existing directory values untouched. If the directory is unreachable, times out, or returns 5xx, startup proceeds normally while retrying in the background from 0.2s with exponential backoff up to 5m (logging each attempt); if the directory does not recognize the city or rejects the update, logs once and stops retrying for that run. `ctx.cities.documentSettled()` resolves to the startup outcome (`same`, `updated`, `refused`, or `closed`).
- `/.well-known/zu-did` now resolves city handles to their city DID based on the request `Host` header (forwarded verbatim by nginx in deployment). `cities` registers its configured handles in memory during plugin lifetime via `HandleTable.hold` (returning a release disposer), taking precedence over file-backed entries without writing to disk and releasing on unload.

## 0.2.17 — 2026-11-20

- Removed the dedicated public city log (zumind 0158): the host no longer stores duplicate public originals or assigns sequence numbers (`seq`, `got`), removing both the `pol-log` endpoint and the `public` config field on `cities`. A city is stored just like any actor—records signed by the city live in the city's own store and can be queried and diffed with `by` set to the city DID, while `by`-free public queries and diffs are served directly from the city-wide catalog. Existing `cities/<city-did>/log.sqlite` files are ignored and safe to delete; configs still specifying `public` now fail validation at startup until removed.

## 0.2.16 — 2026-11-20

- Added `listed` to the city card: a coordinator `pol/card` with `listed: false` unlists the city from public directories, `listed: true` removes the flag (public by default), and non-boolean values reject the record. `pol-city` returns `{ did, name, about?, listed }` for city directories to honor (zumind 0153).

## 0.2.15 — 2026-11-20

- Social Layer auto-intake now evaluates authorization (`sola/auto`) and subscriptions (`sola/follow`) as of the timestamp each record was signed (zumind 0152): if the signer was an active coordinator or curator when signing, the authorization remains valid and the host continues pulling and updating events after that person steps down. Added `ctx.cities.terms(city)` to query role tenure intervals.

## 0.2.14 — 2026-11-20

- Added `ctx.cities.admission()` returning the city's active admission mode (from the city card, falling back to static config).

## 0.2.13 — 2026-11-20

- Moved city admission mode onto the signed city card (`admit`: `open` for automatic admission on request, `manual` for coordinator approval): the static config `admit` is signed onto the card once at startup only if unset, after which coordinators update it via `pol/card`; switching to `open` immediately admits all pending join requests.

## 0.2.12 — 2026-11-20

- Coordinators can configure city-specific AI (DeepSeek) and transcription (Soniox) API keys from Embassy via new coordinator-only calls `ai/key` and `stt/key`: keys are stored in `svc-keys/<city>.json` under the data directory (`0600`), never written to records or echoed back, override host environment variables when present, and fall back to host keys when cleared with an empty string. Newly saved keys are verified immediately with a zero-cost model-list request. `state` now includes `from` (`city` vs. `host`) and accepts `check: true` to probe live before replying, while the city signs a `pol/keys` audit record (keyed by service name, recording only who changed it and whether a city key is present).

## 0.2.11 — 2026-11-19

- Coordinators can update the city card: an active coordinator signs a `pol/card` record addressed to the city (updating `name`, `about`, or `avatar`, individually or together); after verifying active tenure, the host re-signs `pol/city` as the city, records the applied request timestamp (`asked`) to ignore older requests, and rejects `pol/card` records from non-coordinators at ingest. Added `about` and `avatar` to the city card; static config `name` now only initializes unnamed cities without overwriting existing signed names.

## 0.2.10 — 2026-11-19

- Recorded host receipt timestamps (`got`, in ms) per row in the city log (leaving rows backfilled from the catalog as `null`). `pol-log` responses add `seqs` (city-log sequence numbers) and `got` (receipt timestamps or `null`) alongside `recs` so devices compacting local public data (`pub`) measure offline grace windows against host receipt time. Existing logs add the column in place on open without rebuilding.

## 0.2.9 — 2026-11-19

- Added the city log (`src/city-log.ts`, `cities/<city-did>/log.sqlite` under the data directory, zumind 0148): stores raw headers and bodies of public-class records addressed to the city, sequenced in host receipt order and written atomically alongside actor stores (appending a row on first header receipt, filling pending bodies on arrival, appending tombstones on delete while dropping superseded bodies). Rebuilds in `(at, CID)` order from the catalog when newly created or when format/public classes change (continuing past the previous max sequence number), reconciles missing entries and bodies after unclean shutdowns, and catches up only missed arrivals after clean shutdowns.
- Serves `by`-free queries (with or without `all`) and diffs for public classes of log-enabled cities directly from the city log—including bodies—without opening per-actor SQLite files (verified page-for-page against per-actor queries in tests), opening individual actor stores only when a path crosses a record addressed elsewhere, and stopping early once a page fills when `all` is unset.
- Added `public` to `cities` config listing public record classes (e.g. `ev`, validated at load; defaults to `ev`, `arc`, `plaza`, `pod`, `hack`, `live`, `notice`, `tape`, `city`, `pol`, `app`, `sola`, `v02`, `garden`), opening the log while operating a city and closing it on unload.
- Added `GET /.well-known/pol-log?to=&after=&n=&type=` on `records`, returning `{ recs, blocks, head, classes, next? }` in ascending sequence order for incremental catch-up (`n` capped at 1000, stopping early once headers plus bodies exceed ~8 MiB).

## 0.2.8 — 2026-11-19

- Added the city-wide catalog (`src/catalog.ts`, `catalog.sqlite` under the data directory) indexing a header copy of every record with columns and indexes for target city, type, class, key, and `at`. Serves `by`-free queries (`all`), diffs, single-record CID lookups, delayed body ingest, blob referrer checks, and city governance chains/invitations directly from the catalog—or narrows actor-file reads to the exact matching actors—instead of scanning every actor file in the city per request. Derived state rebuilds automatically from actor files on first boot, schema version bump, or unclean shutdown.
- Cached governance chains, invitations, and resident roles in `ctx.cities`, recomputing only when `city/role` or `city/invite` headers or bodies arrive for that city.
- Local benchmarks (10,000-resident city): first calendar page, full-city initial sync, and single-CID lookup no longer scale with resident count; see the zumind 2026-11-19 per-circle index benchmark note (100 cities / 100k residents).

## 0.2.7 — 2026-11-19

- Opening a relay room directly in a browser (`/.well-known/zu-relay/<room>` with `Sec-Fetch-Mode: navigate`, or `Accept: text/html` without `Sec-Fetch-*`) now returns a `302` redirect to `/link?room=<room>` (preserving the `#<public-key>` fragment in the browser) so scanning a new device's QR code with a native phone camera opens the confirmation page directly; programmatic fetches work unchanged.

## 0.2.6 — 2026-11-19

- Added the host side of nearby local transfer (`near` plugin in `src/plugins/near.ts`, core in `src/near.ts`), modeled on V0.2's `server/near.py` entirely in memory: `POST /.well-known/pol-near` posts a presence card (with passphrase `code` and geohash `cell`) or `bye`; `GET ?me=&v=` long-polls up to `waitMs` (25s), returning immediately on roster changes or incoming mail; `POST …/pol-near/<endpoint>` drops handshake messages for visible peers (up to 64 per endpoint, deleted on read); and `POST …/pol-near/_access` answers access checks from a local `iroh-relay` (accepting only direct loopback requests without `X-Forwarded-For`).
- Visibility rules match V0.2's `net_of` (verified against V0.2 test vectors): peers see each other when sharing the same passphrase on the same network (matching public IPv4 or IPv6 `/64`, with private LAN and loopback grouped together; `X-Forwarded-For` is trusted only from loopback/private peers using its last hop) or when sharing a passphrase in adjacent geohash cells (same cell plus 8 neighbors). Endpoints expire after `ttlMs` (30s) of inactivity unless actively long-polling.
- Unlike V0.2, the host cryptographically verifies presence cards: each card is a `near/card` record header (base64url DRISL) plus body verified for actor signature, DID public key resolution, body CID match, `key` matching endpoint, `to` matching this city, and `at` within 10 minutes (returning 400 on failure or 503 if the PLC directory is unreachable). Verified cards are cached for 60s without persisting as stored records.
- Configurable limits: `ttlMs`, `waitMs`, `maxEndpoints` (5000, returning 503 when full), `mailPerEndpoint` (64), `maxMailTotalBytes` (32 MiB across all mailboxes), `maxPostBytes` (40 KiB), and `maxMailBytes` (16 KiB).
- Exposed the direct socket address (`peer`) on `ctx.http` requests and wired connection close to abort request `signal` so disconnected long-polls do not consume queued mail.

## 0.2.5 — 2026-11-19

- Pushed candidate records into query results iteratively instead of spreading arrays (`...`), preventing stack overflows on large result sets (matching the `@pol/zu` fix).

## 0.2.4 — 2026-11-19

- `sola` auto-intake now honors city-signed `sola/skip` records (created during V0.2 upgrade import for events previously deleted or skipped by V0.2 moderators) alongside active-officer `sola/skip` records, skips future recurrences when `series` is set, and ignores upstream events whose `external_url` points back to a city-held V0.2 event (`/events/<v02-id>`) originally published from V0.2.

## 0.2.3 — 2026-11-19

- Added Social Layer auto-intake to `sola` (`src/plugins/sola-intake.ts`, modeled on V0.2's `solaauto.py`): when `auto: true`, polls every `pullMs` (default 10m) for groups delegated to this city by an active coordinator/curator (`sola/auto` enabled with `key` equal to this city's DID and an active subscription), signing up to `maxNew` (60) new public events per cycle as city-signed `ev/event` records (`sola-<id>`) when unimported, unskipped, not originated by this city, not in a skipped series, uncancelled, and on or after the start date; propagates upstream edits, cancellations, and restorations without clobbering locally edited events whose upstream copy has not changed; records each run in `sola/host` and snapshots upstream state in `sola/<city>.intake.json` without needing Social Layer credentials, stopping if authorization lapses.
- Added `cities.put(type, key, body)` to sign non-governance city records addressed to the city (replacing prior city records at that path, while governance records continue to chain).

## 0.2.2 — 2026-11-19

- `feed`: populated podcast episode `<enclosure>` byte length and MIME type from `file.size` and `file.mime` on the episode record (falling back to `0` and URL-inferred MIME type when absent).

## 0.2.1 — 2026-11-19

- Added six city service plugins under `src/plugins/`, listed and invoked via `zu-svc` (see `ARCHITECTURE.md` "City Services" and `SERVICES.md` for app integration):
  - `ai`: DeepSeek chat completions (default `deepseek-flash`, matching V0.2) for residents; 30/day per person, 200/day city-wide.
  - `stt`: Soniox async speech-to-text (`stt-async-v5`) over stored host blobs or inline bytes via `start` / `get`, returning full text and millisecond-timed segments; 40/day per person, 200/day city-wide.
  - `link`: link preview cards (title, description, site name, image URL) restricted to public internet hosts validated across every redirect; 30/minute per person.
  - `geo`: place search by name (Photon), open to everyone; 60/minute per person.
  - `feed`: live-computed podcast RSS feeds at `/.well-known/pol-feed/<did>~<slug>.xml` from `pod/show` and `pod/episode` records, with `feed/url` returning the feed URL.
  - `sola`: city Social Layer integration allowing coordinators to connect, coordinators and curators to publish/cancel events, and residents to read group events (`auto` fixed to `false` initially).
- Provider API keys load exclusively from environment variables (`keyEnv` per plugin) and never enter config files, records, logs, or responses; unconfigured services appear only to coordinators with `state` reporting `missing`.
- Shared service infrastructure in `src/plugins/svc-kit.ts`: role guards, windowed rate/quota allowances, key status reporting, and standardized upstream failure codes.

## 0.2.0 — 2026-11-18

- Stored city names as signed records: when configured `name` differs from the city's last signed card, the city signs `pol/city` (key `card`, body `{ name }`), preserving naming history on-chain while leaving existing signed names untouched if `name` is omitted from config.
- `pol-city` reads `name` from this signed record.
- Added `ctx.cities.cityName()` and `settled()`.

## 0.1.2 — 2026-11-18

- Extended `rasl` to serve stored records as well as files: returns record headers by record CID and bodies by body CID (satisfying `specs/sync.md` "After Comparing" so devices can fetch missing records by CID instead of receiving `404` for DRISL blocks).
- Broadcast city-signed records (admissions, appointments) over `zu-live` alongside user-delivered records so connected devices receive them immediately.
- Removed the empty `ctx.sync` declaration from the host type tree, reserving the service name for the device sync service.

## 0.1.1 — 2026-11-18

- Added `name` (city display name) and `appoint` (DIDs to appoint as coordinators) to `cities` config (zumind 0141): listed applicants are automatically admitted and appointed upon requesting to join—even in manual-admission cities—at most once per DID, respecting subsequent resignations or coordinator votes.
- Changed `pol-city` to return JSON `{ did, name }` instead of plain-text DID.
- Serialized city-signed record writes through a sequential queue.

## 0.1.0 — 2026-11-18

- Initial standalone release. City host: records, bodies, and blobs; multi-city operation (`cities`) and open admission.
