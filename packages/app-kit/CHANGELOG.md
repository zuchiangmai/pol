# @pol/app-kit

## 0.1.122 — 2026-11-27

- Added `pol/svc` to `POL_TYPES`: coordinator toggles for host services, signed by the city, keyed by row ID with body `{ on, by }` (zumind 0182).
- `testing.ts`: added `on("services/changed")` to the test device `ctx`; `serve(name, ...)` now notifies apps when granting or revoking a service, matching real-device service table behavior.

## 0.1.121 — 2026-11-26

- Removed `defineApp`; added serialization-free reference-preservation helpers `sameData`, `keepSame`, `keepFields`, and `dayBounds` (`src/keep.ts`), plus compartment-safe local fold readiness helper `localReady`; aligned `hangHost` in `testing.ts` with real-device hung `initialSync` (`status.syncing: true`) and added `cityLoaded: false` support.

## 0.1.120 — 2026-11-26

- Added declarative projection app helper `defineApp` (pure synchronous `derive` with automatic top-level structural-sharing reference stabilization `keepUnchanged`); consolidated `definePage` in `@pol/app-kit/tree` onto the unified pure projection-driven path (removing imperative `load` loops and full-store wildcard listeners); added `hangHost` dead-host simulation, `activeUnits()`, and `dispose()` fiber teardown assertions to test device `start`.

## 0.1.119 — 2026-11-26

- `v02.with` in `kinds/v02` now automatically inherits associated references from the city's V0.2 reading and follows `here` pointers when an author upgrades before an event host and the re-signed record omits unmigrated target references via `v02.cut` (e.g. `cut: ["event"]`); updated `archiveFilesFromHeld` with `v02.with(FileMaterials)` and `event` reference tracking.

## 0.1.118 — 2026-11-25

- Added optional boolean field `live` to `ev/event` in `kinds/events` to explicitly enable live interaction features for an event (disabled by default).

## 0.1.117 — 2026-11-25

- Enabled curators in `kinds/events` to delete and restore legacy migrated events (`archived`) via `ev/trash`; `calendarFromHeld` and `readCalendar` now follow `ev/trash` across `v02.with` to the author's upgraded record.

## 0.1.116 — 2026-11-25

- Added backward-compatible optional fields `link` (standalone meeting URL), `allDay` (all-day event flag), and `series` (recurring series identifier) to `ev/event` in `kinds/events`.

## 0.1.115 — 2026-11-25

- Added `SpacePlaces` and `placeSpaceKey` to `kinds/spaces`; `foldSpaces` automatically incorporates existing city `ev/places` common venues (when not overridden or deactivated by `space/item`), taking over seamlessly under the same key on edit or deletion.

## 0.1.114 — 2026-11-25

- Added shared space records (`space/item`, `space/hold`, `space/review`) and order-independent fold helpers `foldSpaces` and `spaceConflict` to `kinds`; `ev/event` now accepts an optional `space` key.

## 0.1.113 — 2026-11-25

- Registered the `app/desk` city home-screen display record type in `types.ts`.

## 0.1.112 — 2026-11-24

- Added `prev` support to test device `seed` and write helpers so governance-chain tests can attach predecessor CIDs directly in record headers.

## 0.1.112 — 2026-11-24

- Removed `store.watch` from `testing.ts` to match `AppStore`.

## 0.1.111 — 2026-11-24

- Removed references to the deleted host `feed` service from `pod/show` and `pod/episode` doc comments.

## 0.1.110 — 2026-11-24

- Switched `kinds/events.ts` and `kinds/v02.ts` to break `at` ties byte-by-byte on binary CIDs via `compareCid`, matching `zu/specs/record.md`.

## 0.1.109 — 2026-11-24

- Added `./kinds`, `./projection`, and `./tree` subpath exports to establish clear boundaries between shared domain record schemas, projection units, and data-tree pages.

## 0.1.108 — 2026-11-24

- Added pure synchronous fold helpers `parseHeld`, `v02FromHeld`, `calendarFromHeld`, `archiveFromHeld`, and `archiveFilesFromHeld` for direct use inside app projection units.

## 0.1.107 — 2026-11-24

- Updated `definePage` to observe record changes via `ctx.projections.register` (removing direct `store.watch` calls); updated `testing.ts` to implement `settled()` and remove legacy projection stubs.

## 0.1.106 — 2026-11-24

- Removed unused imports and test helpers from test files to resolve Biome warnings.

## 0.1.105 — 2026-11-24

- Switched `TestDevice` to monotonically ordered base-26 synthetic CIDs and a test map normalizer to keep `reading()` record ordering and reference resolution deterministic.

## 0.1.104 — 2026-11-24

- Removed remaining `as unknown` type casts across `local`, `record`, and `testing`, adding DRISL map validation and complete test context types.

## 0.1.103 — 2026-11-24

- Allowed duplicate `register` calls for the same key in `testing.ts` to support reopening apps in tests, and triggered a re-fold on `online(true)`.

## 0.1.102 — 2026-11-24

- Added `dispose()` and unchanged-digest deduplication support to `projections.register` in `testing.ts`.

## 0.1.101 — 2026-11-24

- Changed `projections.register` in `testing.ts` to perform its initial fold asynchronously on a microtask and record read slices into `device.queries`, matching real `ProjectionService` semantics.

## 0.1.100 — 2026-11-24

- Added `ctx.projections.register`, `ctx.city.source`, and `ctx.clock.day` to `testing.ts`.

## 0.1.99 — 2026-11-24

- Re-exported `@pol/contract/projection` (`Unit`, `latest`, `entriesOf`, `EMPTY_PATHS`, `checkUnit`) along with `derive` so Workshop apps can author models on the unified projection path.

## 0.1.98 — 2026-11-24

- Switched imports of `NameService` types to `@pol/names` and device module tables to `@pol/bundle-device/modules`; behavior unchanged.

## 0.1.97 — 2026-11-24

- Extracted `health-account` and `health-backend` for the Health protocol into the new `@pol/health-kit` package and dropped `@noble/curves` and `@noble/hashes` dependencies; behavior unchanged.

## 0.1.96 — 2026-11-24

- Removed deprecated `@pol/app-kit/pub` (unused after zumind 0158 retired the city log).

## 0.1.95 — 2026-11-24

- Changed the Health device-link code prefix (backend protocol 3.5) from `SBHL1:` to `ZUHL1:` (decided 2026-11-24); `readLinkCode` no longer accepts the legacy prefix. Link codes are ephemeral between two devices and expire within minutes, so no stored state needs migration; both sides must upgrade together, as old and new versions cannot pair.

## 0.1.94 — 2026-11-22

- Moved app service context types (`context.ts`) into `@pol/contract` while re-exporting them from `@pol/app-kit` so apps require no changes; broke the circular dependency between `@pol/app-kit` and the device kernel.

## 0.1.93 — 2026-11-22

- Sourced `CityServices` type declarations from `@pol/contract` instead of `@pol/host`, and removed `@pol/host` from `package.json`.

## 0.1.92 — 2026-11-22

- Moved `Source`, `Model`, and refusal helpers into `@pol/contract`; `@pol/app-kit` and `@pol/app-kit/source` continue re-exporting them without breaking app imports.

## 0.1.91 — 2026-11-22

- Sourced data-tree types from `@pol/contract/view` instead of the device kernel; behavior unchanged.

## 0.1.90 — 2026-11-22

- Added optional `pause` method to `Ctx.clock` (optional so test clocks can omit it).

## 0.1.89 — 2026-11-21

- Removed `views/` (legacy Health contract `views/health.ts` and re-export `views/health-backend.ts`) and `./views/*` exports: Health model types now live in `market/health/src/model.ts`, and backend URLs are imported from `@pol/app-kit/health-backend`.

## 0.1.88 — 2026-11-21

- Removed `envelope` (`src/envelope.ts`, `views/envelope.ts`, and `./envelope` export): unused once Health and Health Desk switched to JWS signing under the Health backend protocol (Rule 26 in `docs/frontend-standards.md`).

## 0.1.87 — 2026-11-21

- Added `@pol/app-kit/health-account`: Health account primitives (Health backend protocol sections 0.1, 0.2, 3.5). Derives account ID, Ed25519 signing key, and X25519 encryption key from AMK; provides JWS signing, backend attestation signature verification (pinned to built-in public keys), and device-linking codes and verification digits. Implemented as pure functions with caller-supplied randomness and time, shared across Health views and the Health Desk compartment. Added `@noble/curves` and `@noble/hashes` dependencies (pinned to the same versions as `@pol/zu`).
- `health-backend`: pointed all origins to the development backend `https://api-dev-health.4seas.xyz` (until production switches to the account protocol), with a pinned attestation public key per backend (`HEALTH_ATT_KEYS`).
- `views/health`: removed `detach` and `openResult` from the Health view contract, as signing and result verification now happen inside the Health view under the updated backend protocol.

## 0.1.86 — 2026-11-21

- Consolidated one recording into one signed record plus blob files (decided 2026-11-21): `kinds/tape.ts` now defines only `tape/take`, storing segments (`parts`), markers (`marks`), speakers (`speakers`), and slide turns (`turns`) inline while keeping transcripts (`text`) and per-language translations (`translations`) as JSON files referenced by CID and `blob`. Removed `tape/part`, `tape/text`, `tape/mark`, and their helpers (`Parts`, `Texts`, `TapeMarks`). Added deterministic transcript and translation encoders/decoders (`transcriptBytes`, `readTranscript`, `translationBytes`, `readTranslation`) and compartment-safe UTF-8 helpers (`utf8`, `fromUtf8`).

## 0.1.85 — 2026-11-21

- Renamed the "Plot" app to "Garden" (decided 2026-11-21): updated UI labels, documentation, and comments.

## 0.1.84 — 2026-11-21

- Updated the header comment in `ui.ts` documenting widget styles to reference `src/tree/kit.css` in `@pol/ui`.

## 0.1.83 — 2026-11-21

- Trimmed `views/` down to Health-only modules: moved `views/record.ts` (V0.2 view-shaped records still emitted by the Events model) to `src/os-record.ts` and re-exported it from the `@pol/app-kit` root; merged `SITE_NAME` handle rules into `kinds/site.ts` (deleting `views/garden.ts`); moved Health backend URL selection to `src/health-backend.ts` (new `./health-backend` subpath) with `views/health-backend.ts` kept as a pass-through re-export for Health; kept `views/envelope.ts` so Health can parse envelopes without bundling Zu code.

## 0.1.82 — 2026-11-21

- Removed legacy contract `views/identity` (`IdentityApi`, `RecoveryState`, `RecoveryCheck`), as the Identity section in Settings and its state now live in `@pol/ui-identity`.

## 0.1.81 — 2026-11-21

- Added global record type registry (zumind 0168): `declareTypes`, `typeTable`, and `POL_TYPES` in `types.ts`, with each app declaring its own record types. Updated V0.2 reading follow rules to use the renamed `live/answer` type.

## 0.1.80 — 2026-11-21

- Removed legacy contract `views/hack` (Hackathon view `api`): Hackathon was retired on 2026-11-21 (zumind 0167). Removed Hackathon references from comments in `kinds/events.ts`.
- Removed legacy contract `views/aide` (Aide view `api`): Aide was retired on 2026-11-21 (zumind 0167).
- Removed legacy contract `views/podcast` (Podcast view `api`): Podcast was retired on 2026-11-21 (zumind 0167).

## 0.1.79 — 2026-11-21

- Removed legacy contract `views/hall.ts` (`HallApi`, etc.): following the dsh-style Settings rewrite, the model and its types live in `packages/app-hall/src/model.ts`.

## 0.1.78 — 2026-11-21

- Removed `views/city-apps`: Embassy's "City Apps" section is now powered by the Workshop model (`model.ts` in `@pol/app-workshop`) and its UI plugin.

## 0.1.77 — 2026-11-21

- Removed legacy contract `views/log` (`LogApi` and its types): Log model and types now live in `packages/app-log/src/model.ts` (P3).

## 0.1.76 — 2026-11-20

- Removed legacy contract `views/tape` (`TapeApi`, `TR_LANGS`): Tape model and types now live in `market/tape/src/model.ts` (P4).

## 0.1.75 — 2026-11-20

- Removed `views/live.ts`: following the dsh-style Live rewrite, the model and its types live in `market/live/src/model.ts`.

## 0.1.74 — 2026-11-21

- Removed legacy contract `views/friends` (Friends view `api` and encounter codes): Friends was retired on 2026-11-21 (zumind 0167). Removed Sleep and Friends nickname examples from comments in `local.ts`.

## 0.1.73 — 2026-11-21

- Removed `views/plaza.ts`: following the dsh-style Plaza rewrite, the model and its types live in `market/plaza/src/model.ts`.

## 0.1.72 — 2026-11-21

- Trimmed legacy `views/garden` down to `SITE_NAME` (still imported by the Identity page and `kinds/site.ts`): Plot model and types now live in `market/garden/src/model.ts` (P4).

## 0.1.71 — 2026-11-21

- Updated the test device (`testing.ts`) to reject writes and removals when signed out (`me: ""` or `as("")`), matching the kernel: throws `word: "auth"` with message `"No identity is open on this device."` after incrementing `askedForIdentity`. Allows app tests to verify upfront unauthenticated guards (Rule 12 in `docs/frontend-standards.md`).

## 0.1.70 — 2026-11-21

- Removed legacy contract `views/curate` and the `views/events` stub (`PictureRef`) kept solely for it: Curate model and types now live in `market/curate/src/model.ts` (P4).

## 0.1.69 — 2026-11-21

- Removed `views/embassy.ts`: following the dsh-style Embassy rewrite, the model and its types live in `market/embassy/src/model.ts`.

## 0.1.68 — 2026-11-21

- Removed legacy contract `views/sola`: Social Layer model and types now live in `market/sola/src/model.ts` (P4).

## 0.1.67 — 2026-11-21

- Removed legacy contract `views/sleep`: Sleep model and types now live in `market/sleep/src/model.ts` (P4).

## 0.1.66 — 2026-11-21

- Removed legacy contract `views/passport`: Passport model and types now live in `packages/app-passport/src/model.ts` (P3).

## 0.1.65 — 2026-11-21

- Removed legacy contract `views/echo`: Echo model and types now live in `market/echo/src/model.ts` (P4).

## 0.1.64 — 2026-11-21

- Removed legacy contract `views/health-desk`: Health Desk model and types now live in `market/health-desk/src/model.ts` (P4). Kept `views/health-backend` and `views/envelope` for Health.

## 0.1.63 — 2026-11-21

- Trimmed legacy `views/events` down to `PictureRef` (still referenced by `views/curate` until Curate's rewrite): Events model and extension slot types now live in `market/events/src/model.ts` (P4).

## 0.1.62 — 2026-11-21

- Typed `ctx["svc.art"]` with the host `art` text-to-image service descriptor (`CityServices` and `AppServices`) ahead of wiring event commemorative badges (`medals` in `market/events`).

## 0.1.61 — 2026-11-21

- Updated city V0.2 reading resolution so Live likes, hides, votes, self check-ins, and slide-turn or poll target references follow authors' records after re-signing (zumind 0166).

## 0.1.60 — 2026-11-21

- Removed legacy contract `views/local`: Local Transfer model types now live in `market/local/src/model.ts` (P4).

## 0.1.59 — 2026-11-20

- Removed legacy contract `views/archive`: Archive model types now live in `market/archive/src/model.ts` (P4).

## 0.1.58 — 2026-11-20

- Typed `ctx["svc.shot"]` with the host `shot` link-screenshot service descriptor (`CityServices` and `AppServices`).

## 0.1.57 — 2026-11-20

- Removed legacy contract `views/services`: Services model types now live in `packages/app-services/src/model.ts` (P3).

## 0.1.56 — 2026-11-20

- Changed city-held V0.2 readings to use their native record types instead of `v02-<class>/<kind>` (zumind 0165): e.g. `ev/event` directly with the author's body plus a `v02` field recording original author (`by`), original key (`key`), source (`from`), and calendar listing status (`listed`). Added `isReading` to detect readings; `Kind.list` filters readings out of standard city queries while `readV02().with()` restores them under the author's slot without changing app call sites. Records written by others against a reading (such as RSVPs) follow to the author's new record once re-signed. Bumped the public events method to v4 with classes `ev`, `sola`, and `v02`.

## 0.1.55 — 2026-11-20

- `views/health-backend`: selected the Health backend by page hostname (`healthBackendFor`), routing `zuchiangmai.com` and `www.zuchiangmai.com` to `https://api-health.4seas.xyz` and all other origins (preview, localhost) to `https://api-dev-health.4seas.xyz` (retiring `api-dev-mirobody.4seas.xyz`).

## 0.1.54 — 2026-11-20

- Added `Source`, `cell`, `Model`, `Tile`, `isSource`, and `isModel` (`src/source.ts`, also exported from `@pol/app-kit/source`): compartment-safe reactive state sources with referential stability between updates. Added `ctx.city.settled` (local-only readiness). Extended the test device with `model(name)` and `settle()` to drive models. Removed legacy `views/bulletin` and `views/clock` contracts (P0b, zumind 0160).

## 0.1.53 — 2026-11-20

- Typed `ctx["svc.ai"]`, `svc.stt`, `svc.link`, `svc.geo`, `svc.feed`, and `svc.sola` against their host service descriptors so mistyped call names or payloads fail typechecking and return values are typed, while other services remain untyped `ServiceBridge`. Added `CityServices`, `CallInput<Service, Call>`, `CallOutput<Service, Call>`, and `KeyedService` (`state` and `key` calls shared by `ai` and `stt`), using `import type` only so no host runtime code enters bundles.

## 0.1.52 — 2026-11-20

- Renamed the slot service in `PAGE_SERVICES` and `AppContext` to `views` (`ctx.views.show`, `register`, `refresh`), updating `definePage` and the test device accordingly.

## 0.1.51 — 2026-11-20

- Added `@pol/app-kit/envelope`: detached signed envelopes allowing an app to sign an off-chain statement under the user's identity for external services without storing it in the city (bodyless record header keyed by SHA-256 of the payload so no CID crosses the kernel boundary, avoiding CID version skew with bundled Zu code), plus helpers to open and verify envelopes. Updated `views/health` and `views/health-desk`: Health uses `detach` to sign envelopes and `openResult` to verify results, leaving Health Desk with signing, notes, and recent scans only.
- Removed `former()` (legacy V0.2 identity ID) from `views/health`, as Health does not read legacy V0.2 data. Added `views/health-backend` for the shared Health backend URL.

## 0.1.50 — 2026-11-20

- Partitioned V0.2 city readings by the record type they represent (zumind 0159): a reading's type prefixes `v02-` onto the class (e.g. `v02-ev/event` for `ev/event`), with `asTypeOf` and `standsFor` converting between them; removed `AS_TYPE` (`v02/as`) and rejected readings whose body `type` mismatches the header. `readV02(store, city, read, follow?)` now requires callers to declare exact types or class globs (`ev/*`) to fetch and follow, throwing if queried for undeclared types: Calendar fetches `v02-ev/*`, Archive fetches `v02-arc/item` plus followed `v02-ev/event`, and `readSite` fetches `v02-site/card` and `v02-site/page`. Added `v02-ev` to `classes` in `pub/events.ts` (bumping method version to 3). Added `queries` and `typesAsked` to the test device to inspect store type queries.

## 0.1.49 — 2026-11-20

- `views/passport`: documented in `pages()` ordering that the current origin's city appears first among cities where the user resides.

## 0.1.48 — 2026-11-20

- Added optional `upload` to `GardenReader.open`: returns the hosted URL of an uploaded static site along with the display name from the profile card.

## 0.1.47 — 2026-11-20

- `readSite`: displays the city-held V0.2 profile card and page for placeholder DIDs or DIDs linked via `v02/link` that have not yet re-signed their own site records.

## 0.1.46 — 2026-11-20

- Added `cities`, `quiet`, `forgetCity`, `leave`, and `HallCity` to `HallApi`.

## 0.1.45 — 2026-11-20

- Added view contract `views/passport`: defines the Passport `api` passed to the view (holder, per-city pages, ribbon position, presentation QR code, city join/apply flows, and scanned codes).

## 0.1.44 — 2026-11-20

- Updated `confirm` documentation in `views/identity` to require verifying the full recovery key rather than its trailing characters.

## 0.1.43 — 2026-11-20

- Added optional `fields` to Embassy city chronicle entries, `appName` to Settings signed-record items, and `signer` to the signed-record interface.

## 0.1.42 — 2026-11-20

- Added `refusal`, `notYet`, and `malformed` helpers for translatable user-facing refusals vs. developer errors; added `settled()` to the Live view interface.

## 0.1.41 — 2026-11-20

- Added `takeName` and `templateWords` to the Plot view interface; added `feeds` to Podcast state.

## 0.1.40 — 2026-11-20

- Added `canSay()` to the Live view interface, `tz` to Bulletin Board events, and `SolaBoard` for the Social Layer view interface.

## 0.1.39 — 2026-11-20

- Added `settled()` to the Curate and Settings view interfaces so views wait for initial reads before rendering empty conclusions.

## 0.1.38 — 2026-11-20

- Updated the Embassy contract: `setOpen({ on })` signs public visibility on the city card, city `open` is read from the card, and city chronicle entries support `polis/open` (zumind 0153).

## 0.1.37 — 2026-11-20

- Extended the `@pol/app-kit/pub` events method to fold V0.2 legacy records (`v02/as`, `v02/link`) using the same logic as `readV02`: extracted pure helper `v02ArchiveOf` in `kinds/v02.ts` (called by `readV02` without behavior change) and exported `readEntry`, `V02Entry`, `V02Held`, and `RealRecord`. Covers archived events (`archived`, `listed`), legacy RSVPs, co-host lists, approval decisions, and check-ins; maps placeholder DIDs via city `v02/link`; supersedes archived events when re-signed by the author without requiring re-curation if previously listed in V0.2 (`listedBefore`); supersedes both archived and author-re-signed duplicates when ingested directly by the city, carrying forward legacy-keyed RSVPs, approvals, check-ins, and reviews (`hereOf`, `was` in facts). Evaluates legacy approvals and check-ins at V0.2 timestamps against legacy host lists, preserves legacy timestamps on re-signed records, treats V0.2 `listed` as authoritative over legacy review records, and counts legacy check-ins (ignored by `calendar()`). Bumped method version to 2.

## 0.1.36 — 2026-11-20

- Evaluated Social Layer auto-intake grants (`sola/auto`) by office held at signing time (zumind 0152): a grant counts iff the signer was an active curator or coordinator at signing time and remains valid after stepping down until superseded by a newer grant signed by someone in office at signing time; grants signed without office do not retroactively activate upon later appointment. Updated `takenInNow` accordingly so events ingested after a granter steps down stay on the calendar. Added `reviewerAt` (checks office at a timestamp against `terms`) and `newestByReviewers` (latest record per key signed by an in-office reviewer). Added `terms()` to the test device.

## 0.1.35 — 2026-11-20

- Added view contract `@pol/app-kit/views/city-apps` for Embassy's "City Apps" list, default installs, and delisting.

## 0.1.34 — 2026-11-20

- Added `setAdmit` to the Embassy interface and `admit` (admission mode from the city card) to city state.

## 0.1.33 — 2026-11-20

- Included link `url` on Plaza materials.

## 0.1.32 — 2026-11-20

- Added `keys()` to the Embassy interface, wired `setKey` and `probeKey` to call the host for real, and added optional `what` (key name) to city chronicle entries.

## 0.1.31 — 2026-11-19

- Added `@pol/app-kit/pub`: shared pure folds turning the city's public log into derived facts (zumind 0149). Exports `Method` (`init`, `step`, `clone`, plus name, version, and read classes), `LogRecord`, `CityAt` (authority at a record's position in city order), `effectiveAt` (clamps `at` to host receipt time when known if more than 3 days early or 60 seconds late), and the initial `eventsMethod` producing `eventFacts`, `allEvents`, and `happenings`. Evaluates authority at each record's city-order position, preserves RSVPs and check-ins on withdrawn events, and breaks ties by timestamp then binary CID bytes. Not yet wired into apps.

## 0.1.30 — 2026-11-19

- Wired `edit` and `logo` in the Embassy interface to submit real coordinator `pol/card` records instead of unconditionally throwing.

## 0.1.29 — 2026-11-19

- Updated pending record labels from `"Unsent"` / `"Sending..."` to `"Not sent"` / `"Sending"`, and updated the test offline error message to `"Cannot connect to this city. An internet connection is required for this step."`

## 0.1.28 — 2026-11-19

- Added `LogRecord.stands` indicating the target record type represented by a `v02/as` entry.

## 0.1.27 — 2026-11-19

- Added view contracts `views/identity` (`IdentityApi`, `RecoveryState`, `RecoveryCheck`) and `views/services` (`ServicesApi`, `SourceCard`, `SourceKey`).
- Extended `HallApi` in `views/hall` with `city`, `space`, `signed`, `apps`, and types `HallSpace` and `HallSigned`.

## 0.1.26 — 2026-11-19

- Added `AppServices.near`: device local-network discovery (`open` only), declared under `inject.optional`, with permitted topics in `Grants.near.topics`.
- Updated test device `start(app, { near })` to accept an optional fake local-network transport and reject unauthorized topics before reaching the fake, matching kernel enforcement.
- Updated `open` documentation in `views/local` to route over `near` and throw only when local-network transport is unavailable.

## 0.1.25 — 2026-11-19

- Deduplicated V0.2 externally ingested events once re-ingested directly by the city (city-signed `ev/event` with matching source): `readV02().with` suppresses the archived duplicate and `here` redirects references targeting it (RSVPs, archive items, recordings) to the city's record. Previously this suppression lived only inside the Events app and `calendar` without reference forwarding (affecting 330 ingested events with 1 RSVP, 3 archive items, and 5 recordings in production data).
- Also superseded duplicates where a user manually imported an external event in V0.2 and re-signed it after upgrading, preventing duplicate calendar entries.
- Added `V02Archive.was(ref)` returning all legacy identifiers superseded by a record (city reading ref, legacy V0.2 ID, and yielded re-signed ref) so legacy URLs resolve to the active event.
- Behavior change: if auto-intake authorization is turned off, the city-ingested event awaits curation like any other record rather than resurfacing the legacy V0.2 reading.

## 0.1.24 — 2026-11-19

- Relaxed `sameSource` to match events sharing the same platform and event ID when neither side specifies a conflicting group ID, fixing duplicate calendar entries for 12 manually imported V0.2 events whose legacy source lacked `gid`.

## 0.1.23 — 2026-11-19

- Moved Tape record definitions (`tape/take`, `tape/part`, `tape/text`, `tape/mark`) into shared `kinds/tape.ts` (`Takes`, `Parts`, `Texts`, `TapeMarks`) for joint use by Tape and Archive; schemas unchanged.
- Extended `readV02` reference forwarding to `tape/take` so `take` fields follow re-signed records alongside `event` and `item`.
- Completed `ArcTape` in the Archive view contract with fields required by the V0.2 player: segment files, markers, timed speaker utterances, subtitle translations, and `archived`.

## 0.1.22 — 2026-11-19

- Added `was` to `Ev` in the Events view contract: carries the legacy V0.2 event ID for both city-held readings and host-re-signed events.

## 0.1.21 — 2026-11-19

- `kinds/events.ts`: city-signed events ingested from a Social Layer group bypass curation and enter the calendar immediately when that group has an active auto-intake grant (`takenInNow`: latest `sola/auto` from a sitting reviewer is enabled for this city, or signed by a V0.2 auto-intake key); otherwise they await review like user-created events. Added `grants` input to `calendar`, with `readCalendar` reading `sola/auto` (`IntakeGrants`) automatically.
- `kinds/source.ts`: added `sameSource(a, b)` checking whether two event `src` objects refer to the exact same platform, group, and event (`from`, `id`, and `gid` non-empty and equal), used to suppress archived V0.2 events once ingested directly by the city.
- `views/sola.ts`: updated `autoOn` and `SolaAutoStatus.key` documentation to match host-managed auto-intake.
- Deduplicated legacy externally sourced events in favor of the city's own ingested copy when `sameSource` matches.
- `kinds/v02.ts`: restricted legacy identity continuity resolution to city-signed `v02/link` records, dropping shape-only trust in user-signed `v02/from` (since sandboxed apps cannot verify legacy key proofs against front-running).

## 0.1.20 — 2026-11-19

- Added `kinds/v02.ts`: reads city-signed `v02/as` records standing in for unupgraded authors (accepting only records signed by the city), validates them against each record type's schema into `Item<T>` with `by: "did:v02:<legacy-id>"` and `archived: true` (plus `listed` on events), and counts invalid entries in `dropped`. Yields to re-signed records from the DID linked via `v02/from` matching type and `v02.id` (or any profile card by that user on the same key), forwarding references via `here` and resolving placeholder DIDs via `links`.
- Updated `readCalendar` to include legacy V0.2 events: events previously `listed` in V0.2 appear read-only on the calendar (not subject to review, edit, or deletion) with V0.2 RSVPs preserved, and re-signed events previously listed in V0.2 skip re-curation. Added `links` and `listedBefore` to `calendar()`, and `archived` to `Happening`.
- Updated `readArchive` to surface legacy materials as read-only (cannot be hidden) while forwarding their `event` links to current event records; updated `readSite` to fall back to the legacy profile card until the user signs a new one.
- Added `RecordType.fits(body)`, `archived` and `listed` on `Item`, and `archived` on `Ev`, `CurateEvent`, `ArcBlock`, `ArcComment`, and `BoardNotice`.

## 0.1.19 — 2026-11-19

- Changed `former()` in `views/health.ts` to return `Promise<string | undefined>` so the app reads the user's `v02/from` on demand rather than racing initial load and returning `undefined`.

## 0.1.18 — 2026-11-19

- Added `keys: Pick<KeyService, "sign">` to `AppServices` for signing detached record headers without storing them (tickets); implemented real per-identity test key signing in the test device's `keys.sign`, enforcing granted record types and self-only signing.
- Updated `ticket`, `readTicket`, and `CheckHow.ticket` documentation in `views/events.ts` for kernel-free ticket signing.

## 0.1.17 — 2026-11-19

- `kinds/events.ts` (additive only): added `FileRef` (shape-checked Zu blob reference) and `fileCid`; added `coverFile` to events (storing the raw `ref` from `ctx.files.put` so the host retains the blob) plus Social Layer intake fields `src`, `srcHosts`, `image`, and `stateFrom`.
- Added shared `ev/trash` (`Trash`, promoted from Curate) and `binnedOf`: when the latest record from a sitting curator or coordinator trashes an event, every app hides it; `calendar()` and `readCalendar` filter trashed events by default while `keepBinned` retains them (marked `binned`) for Curate restoration.
- `views/curate.ts`: added `coverType` and `image` to `CurateEvent`, exposed real `src`, and changed `coverOf` to return `PictureRef`. Updated `SolaScope`, `pull`, `retry`, `autoOn`, and status docs in `views/sola.ts` to match city services.
- `views/events.ts`: changed `coverOf` to return `PictureRef` (blob CID + MIME type or external image URL), added `Ev.coverType`, `waiting()`, and `serves()`, and updated docs for `covers`, `uploadCover`, `linkCard`, `places`, and `importFrom`.

## 0.1.16 — 2026-11-19

- `kinds/archive.ts` (additive only): added `blobSchema` and optional `blob` references (from `ctx.files.put` so the city host retains uploaded bytes) on `arc/item.pic` and `arc/file`'s `file` and `cover`.
- `views/archive.ts`: replaced `ArcBlock.src` URL with `pic` (image CID) and `picType` rendered via `os.file`; counted unsent blobs toward `pending`; added `canCard()`.
- `views/podcast.ts`: changed `keepFile` to return `PodcastFile` with `cid`; changed `PodcastState.cover` to a CID plus `coverType`; sourced `feed` from the city `feed` service.
- `views/garden.ts`: removed `media` from `GardenReader` (visitor pages render via `os.file` by CID with MIME types in `Published.files`); routed `canLook`, `looking`, and `fillCard` through the city `link` service; aligned `fileUrl` with `media` removal.

## 0.1.15 — 2026-11-19

- Added `@pol/app-kit/ticket`: event admission tickets. `mintTicket(sign, who, city, event, at)` signs an ephemeral `ev/ticket` header on the spot with the user's key (keyed by event ref, scoped to the city, empty body) and encodes it into an `os:ticket:...` QR payload without storing or syncing it. Host verification uses `readTicketCode` to parse, `checkTicket` to validate city, event, attendee, and timestamp window (within 60s after signing, allowing up to 5s ahead for clock skew), and `verifyTicket` via `ctx.store.verify`. Ticket signing skips confirmation prompts (zumind 0142) when the app injects `keys` and lists `ev/ticket` in its grants.

## 0.1.14 — 2026-11-19

- Added `views/log.ts` (`LogApi`) and `views/hall.ts` (Settings language & data, `HallApi`) typing the view contracts for Pol's two built-in apps.

## 0.1.13 — 2026-11-19

- Added `svc.<name>` (`ServiceBridge` with `call`) to `AppServices`, optional second type parameter on `AppContext` for optional services (`undefined` when unavailable on the device), and `Inject` and `ServiceFailure` types.
- Extended test device `start(app, { services: { ai: async (call, input) => ... } })` with fake city services, `calls` history, dynamic `serve(name, fake)`, and `failure(word)` host error simulation; unprovided required services throw `"none"`, unprovided optional services resolve to `undefined`, and offline calls throw `"offline"`.

## 0.1.12 — 2026-11-19

- Updated `readArchive` to honor Archive `arc/mark` visibility records: items collapsed, hidden, or marked unlisted by the author—or hidden/collapsed by a sitting coordinator—plus `private` items are excluded from cross-app readers (Plaza, Echo).
- Added initial view contracts `views/health.ts`, `views/health-desk.ts`, `views/garden.ts`, and `views/archive.ts`.

## 0.1.11 — 2026-11-19

- Fixed data-tree pages attempting to re-render after an in-flight read completed past app unmount (which previously produced an unhandled error).
- Added `test/installed.test.ts` running every Workshop app through the real loader, compartment, and manifest grants, and added `allShown()` to the test device to record every emitted view.

## 0.1.10 — 2026-11-19

- Added `views/archive.ts` (`ArchiveApi`) typing the V0.2 Archive domain (channels, materials, connections, comments) and actions.
- `kinds/archive.ts` (additive only): added optional `about`, `desc`, `site`, `pic`, `private`, `sharer`, and `from` fields to `arc/item`, and exported `FileMaterials` (`arc/file` for content-addressed images and files) and `Marks` (`arc/mark`).

## 0.1.9 — 2026-11-19

- `kinds/events.ts` (additive only): added V0.2 optional fields to `EventBody` (timezone, visibility scope, state, agenda, cover, tint, motif, note-takers, moderators, direct guests, capacity plan, approval settings, tags, and commemorative badges); added `Edits` (`ev/edit`), `HostLists` (`ev/hosts`), and `Decisions` (`ev/ok`); added `event`, `how`, and `undo` to `ev/seen`. Exported shared helpers `hostsOf`, `hostAt`, `bodyOf`, `checkedIn`, and `reviewersOf`; updated `readCalendar` to fold co-host edits and check-ins, expose `hosts` on `Happening`, and exclude undone check-ins and deleted events.
- Added `views/events.ts` (`EventsApi`, `Ev`) typing the Events view contract.

## 0.1.8 — 2026-11-19

- Exposed `ctx.data.remove` to apps and implemented it on the test device.
- Decoupled `views/record.ts` from kernel type imports so view packages can import it cleanly.

## 0.1.7 — 2026-11-19

- Added `files` (`put`, `read`, `state`, `watch`) to `AppServices` and `files.write` (allowed MIME types) to `Grants`.
- Implemented in-memory `ctx.files` on the test device: blobs stored while offline start as `pending` and transition to `sent` on `online(true)`, with `device.files` listing stored blobs.

## 0.1.6 — 2026-11-19

- Split view contracts into per-app subpath exports `@pol/app-kit/views/<app>` instead of barrel-exporting them from the package root.
- Added `views/record.ts` with `osRecord(type, item, links)` adapting records into the legacy V0.2 `OsRecord` view shape.

## 0.1.5 — 2026-11-19

- Added `views/bulletin.ts` (`BulletinBoard`) typing the contract between the Bulletin app and Pol's V0.2 bulletin UI (`packages/ui`).
- Exposed `ctx.slots.show` to apps and added `device.shown()` to the test device.

## 0.1.4 — 2026-11-19

- Fixed `definePage` calling `setTimeout` when re-reading after record mutations, which threw `setTimeout is not a function` inside SES compartments and prevented installed apps from refreshing automatically; replaced timer scheduling with an in-flight coalescing loop.
- Updated `npm run check:market` to fire compartment store-change notifications against every app page and validate manifest `icon` entries against available UI icons and assets.

## 0.1.3 — 2026-11-19

- Added `pending` to `Item` and `ui.unsent(item)` rendering `"Unsent"` (offline) or `"Sending"` (online) beside records not yet acknowledged by the city.
- Added `ui.button(..., { net: true })` disabling network-dependent actions while offline with a `"... · Needs connection"` label.
- Added offline simulation to the test device via `start(app, { offline: true })` and `device.online(up)`: offline writes mark records `pending`, `confirmed` writes fail while offline, and reconnecting triggers page re-reads.

## 0.1.2 — 2026-11-18

- Updated app pages to re-read automatically on local store changes without flashing a busy state so records from peers appear without manual refresh.
- Added `watch` to `AppServices.store` and `{ confirmed: true }` to record `put` helpers for writes that require immediate host acknowledgment.
- Surfaced localized human-readable refusal messages from the kernel on pages instead of raw English errors and query URLs.

## 0.1.1 — 2026-11-18

- Added shared site record definitions in `kinds/site.ts` (profile card, page, handle), `garden` service types, and a fake `garden` implementation in the test device.

## 0.1.0

- Initial release: authoring toolkit for Workshop apps, including service context types (`AppContext`), record schema builders (`record`, `s`), stateful routed pages (`definePage`), shared UI primitives (`ui`), and the in-memory test device (`@pol/app-kit/testing`).
