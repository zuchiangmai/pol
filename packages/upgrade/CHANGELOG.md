# @pol/upgrade

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.1.70 — 2026-11-26

- Extracted the device upgrade service's role-change projection into a pure `upgradeRolesUnit` helper (`src/unit.ts`) with `checkUnit` unit tests; switched `unsent`, `did`, and `pub` lookups to optional `ctx.get` calls to avoid throwing on inactive contexts; updated `convert.test.ts` to import record definitions from each app's `./records` subpath.

## 0.1.69 — 2026-11-26

- Stopped the per-second unsent-record poll once the upgrade model stops (on plugin unload): `stop()` now cancels the active timer, and any in-flight re-signing batch finishing after `stop()` no longer starts polling. Previously a trailing tick after unload accessed the disposed `keys` service and threw an uncaught `cannot get required service "keys" in inactive context` error, causing intermittent CI failures.

## 0.1.68 — 2026-11-26

- Fixed a flaky test in the "continue using device and enter city later" flow by awaiting the import report before asserting handle arrival rather than checking mid-import.

## 0.1.67 — 2026-11-25

- Registered the new bundled Workshop apps `"podcast"` (Podcast) and `"podcast-r2"` (Podcast R2 hosting) in `POL_APPS`.

## 0.1.66 — 2026-11-25

- Updated the upgrade wizard (`/upgrade`) so clicking `"Enter desktop"` after all migration steps and outbound sync complete calls `uiIdentity.enter("/")` to reload into persistent IndexedDB, matching the create/recover identity flows (clicking while migration is still running continues navigating in-place without reload).

## 0.1.65 — 2026-11-25

- Registered the new bundled Workshop app `"spaces"` (Spaces) in `POL_APPS`.

## 0.1.64 — 2026-11-25

- Registered the new bundled Workshop app `"post"` (Post) in `POL_APPS`.

## 0.1.63 — 2026-11-24

- Added `"pol-identity"` to `UpgradeWords`, fixing `words["pol-identity"]("Upgrade your identity")` in `guide.tsx` and `index.ts` being misclassified under the `id` locale domain by the glossary scanner.

## 0.1.62 — 2026-11-24

- Split three 1,000+ line core modules without changing behavior or public exports: extracted `model-types.ts` from `model.ts`, `host-read.ts` from `host.ts`, and `device-old.ts` from `device.ts`.

## 0.1.61 — 2026-11-24

- Removed all 20 module-scope `domain()` calls across `src/client/*.tsx`, registering `locale: "pol-upgrade"` instead and injecting the translation domain via `GuideFace.words`; removed the language-switch remount `Fragment key`.

## 0.1.60 — 2026-11-24

- Removed the legacy `.v02` class name from the upgrade guide root element.

## 0.1.59 — 2026-11-24

- Removed references to the deleted host `feed` service from podcast conversion comments and docs (zumind 0167).

## 0.1.58 — 2026-11-24

- Removed unused imports in `host.ts` and simplified optional-chaining checks in `model.ts`.

## 0.1.57 — 2026-11-24

- Replaced remaining `as unknown` casts across `upgrade` modules with type guards and explicit narrowing.

## 0.1.56 — 2026-11-24

- Switched governance role arrival tracking to `ctx.projections.register`, removing direct `store/changed` and `store/batch` event listeners.

## 0.1.55 — 2026-11-24

- Switched imports of `NameService` types to `@pol/names` and device module tables to `@pol/bundle-device/modules`; behavior unchanged.

## 0.1.54 — 2026-11-24

- Switched locale, glossary, and permission copy imports to `@pol/locale`; behavior unchanged.

## 0.1.53 — 2026-11-24

- Switched `Icon` and `Sigil` imports to `@pol/ui-kit/tree`; behavior unchanged.

## 0.1.52 — 2026-11-24

- Removed `test/pub.test.ts`, which only tested `@pol/app-kit/pub`.

## 0.1.51 — 2026-11-24

- Exposed `listOld` and `oldApps` on device-side `UpgradeService` for the identity plugin to call via `ctx.upgrade`; switched host-side code to `@pol/boot/http` and `ctx.records`, dropping direct `@pol/host` runtime imports. Behavior unchanged.

## 0.1.50 — 2026-11-24

- Switched encrypted slot reads and writes to `ctx.store.sealed(name)`, removing direct device kernel imports; behavior unchanged.

## 0.1.49 — 2026-11-23

- Fixed an infinite UI loop when handle claiming is rejected during upgrade (where the screen flashed back to `"Migrating"` and returned to a blank input screen, swallowing the error): submitting a user-entered handle now preserves `why` on the `name` step while `running`, `UpgradeGuide` keeps `NameScreen` mounted during verification, and reloading after a rejection displays the previously rejected handle and reason.
- Added debounced live handle availability checks on `NameScreen` (`UpgradeModel.checkName` / `GuideModel.checkName`), reusing `holderOf` to surface `"Available"`, `"This handle is already taken, please choose another."`, or format hints while still permitting submission when offline.

## 0.1.48 — 2026-11-22

- Declared `@pol/ui-kit` explicitly in `package.json` to match existing imports; resolved dependency graph unchanged.

## 0.1.47 — 2026-11-21

- Added live progress reporting for record re-signing and delivery (decided 2026-11-21): `carryOver` reports signed vs. total counts incrementally (at start, after each office-gated record, and after each batch, reducing batch size from 200 to 50), updating the step table so the UI counts up (`"Re-signing 60 / 152"`). Once signing finishes, the model polls `RecordClient.pending` (`unsent`) every second and displays `"Sending to city · 120 / 152 received"` (`RecordsDetail.sending`), marking the step complete only when every record is acknowledged.

## 0.1.46 — 2026-11-21

- Consolidated V0.2 recordings into one `tape/take` record plus blob files (decided 2026-11-21): segments, markers, speaker names, and slide turns are stored inline on `tape/take`, while the rendered V0.2 transcript is rebuilt into one JSON file and sentence-level translations into one JSON file per language. Generated file bytes are emitted via `Conversion.files` and stored into blobs during host import (counted in `report.files`); device-side re-signing deterministically produces identical bytes and CIDs. Replaces dozens of split records per recording (e.g. collapsing 30 recordings from 1,069 records to 30). Removed `tape/part`, `tape/text`, `tape/mark`, `tape/speaker`, `tape/translation`, and `tape/turn` from device write grants.

## 0.1.45 — 2026-11-21

- Batched V0.2 record re-signing via `ctx.store.writeAll` (200 records per batch) instead of awaiting per-record host round-trips (which took ~16 minutes across 1,245 records at ~0.4s/round-trip during the 2026-11-21 rehearsal). Office-gated grants/follows, settings, and Garden handles continue writing individually. Deduplicated existing user-signed record checks to one query per record type instead of one query per record.

## 0.1.44 — 2026-11-21

- Registered `/upgrade` and `/upgrade/key` directly from the upgrade UI plugin (`ctx.layout.page`, key `upgrade`, `sub: "key"` for `/upgrade/key`, keeping tab titles `"Upgrade your identity"` and `"Sign in"`), instead of hardcoding those routes in `@pol/ui`'s `pages/index.tsx`. Unloading or disabling the upgrade plugin now cleanly unmounts both routes to `"Page not found"`. Moved route tests from `apps/web` to `test/client/page.test.tsx`.

## 0.1.43 — 2026-11-21

- Renamed the "Plot" app to "Garden" (decided 2026-11-21): updated UI copy, documentation, and comments.

## 0.1.42 — 2026-11-21

- Aligned prepared Garden visibility with V0.2 rules: a user's own root site only counts once all its referenced files are present, and a visible prepared site replaces the user's legacy root site rather than coexisting with it in city readings (preventing unreferenced legacy site blobs from being flagged as missing-reference failures).
- During user upgrade, devices now fetch any prepared site for the user from `/.well-known/pol-upgrade/prepared/<legacy-id>` and re-sign it under the same `v02.id` to supersede the city reading, skipping root-site signing on that pass if the host is unreachable (fixing devices previously signing stale root sites or nothing).
- Persisted all valid prepared site files verbatim into `upgrade/prepared/` under the host data directory and added `ownFirst` and `kept` to `report.prepared`. Extracted directory scanning into `src/prepared-folder.ts` while sharing `src/prepared.ts` with the device side.
- Verified the target city DID via the host (`pol-city`) before signing `v02/from`, refusing with a reload prompt on mismatch so cross-city link records are never signed unrecoverably.

## 0.1.41 — 2026-11-21

- Imported operator-prepared V0.2 personal sites (`prepared` config): sites previously served at `/@<id>/` in V0.2 are imported as the user's Garden unless superseded by a site published directly by the user (zumind 0169).

## 0.1.40 — 2026-11-21

- Styled the upgrade page with shell page and top-bar primitives (`.v2page`, `.v2bar`) via `@pol/ui-kit/page-bar.css` and updated stylesheet header comments.
- Adopted design-system `.btn` styles on the upgrade page via `@pol/ui-kit/kiln.css`.

## 0.1.38 — 2026-11-21

- Updated the locale bundle path in `README.md` to `packages/ui/src/locale/l10n/` (docs only).

## 0.1.37 — 2026-11-21

- Converted the upgrade wizard into a standalone UI plugin following the dsh object-layer service pattern: exposes `guide` as `model.upgrade` (`GuideModel` / `guideModel` in `guide.ts` with reactive `guide` source plus `readKey`, `begin`, `setName`), exports `inject` and `apply` from `src/client/index.ts`, and registers the `upgrade` page under `main` (`GUIDE` moved to `guide.ts` and re-exported from `device.ts`). The page consumes `useGuide`, the three actions, standard `go(path)`, and `sub`, wrapped in `.ui-root.v02` with full re-render on locale change. Removed `ctx.views.show` bridging, `os` injection, custom `use-guide.ts` (`useSyncExternalStore`), and two exemption-table entries; navigation targets (`/`, `/new/key`, `/receive`, `/receive/scan`, `/recover`, `/upgrade`, `/upgrade/key`) now use shell paths directly. Updated `propsOf` in `test/client/fake.ts` and integration tests accordingly.

## 0.1.36 — 2026-11-21

- Restricted V0.2 conversion to record types actively consumed in V0.3 (zumind 0168): legacy governance/identity records, invitations, deleted events, early live widgets, agenda progress, self check-ins, portal site settings, and legacy app bundles remain sealed in `v02/record` without conversion. Renamed converted types `tape/translation`, `tape/speaker`, `tape/turn`, and `arc/question`, split live markers into `live/hide` and `live/answer`, omitted personal indexes, and named `me/box` slots `people` and `own`.

## 0.1.35 — 2026-11-21

- Removed Hackathon (`hack`) from `POL_APPS` following its retirement on 2026-11-21 (zumind 0167): V0.2 default-app entries for `hack` now report `"no V0.3 equivalent"` during upgrade, while V0.2 record reading/conversion and `ADOPT` in `old-apps.ts` remain intact.
- Removed Aide (`aide`) from `POL_APPS` while keeping V0.2 `os/install` and `os/uninstall` parsing.
- Removed Podcast (`podcast`) from `POL_APPS` while keeping V0.2 podcast plot conversion to `pod/show` and `pod/episode` (consumed by the host `feed` service); moved test body schemas from the deleted `@pol-market/podcast` package into `test/pod.ts`, dropped the devDependency, and updated `README.md` to stop referencing `v02-pod/*`.

## 0.1.34 — 2026-11-21

- Removed Sleep from `POL_APPS` following its retirement on 2026-11-21 (zumind 0167), reporting `"no V0.3 equivalent"` rather than signing `app/default` when listed in V0.2 city defaults; V0.2 record parsing/conversion unchanged.
- Removed Friends from `POL_APPS` (zumind 0167).

## 0.1.33 — 2026-11-21

- Updated `README.md` and `device.ts` comments for the post-P1b layout: identity wiring lives in `packages/client/ui-identity/src/wire.ts`, and `/upgrade` plus `/upgrade/key` are registered by `packages/ui/src/pages/index.tsx` rendering the `upgrade` entry in `main`.

## 0.1.32 — 2026-11-21

- Scoped governance city readings strictly to the current city's founding record and governance records whose first link targets this city, excluding records from other V0.2 cities (zumind 0166).

## 0.1.31 — 2026-11-21

- Set `probeMs: 0` on `ai` and `stt` in service-key import tests to avoid live provider network calls; production behavior unchanged.

## 0.1.30 — 2026-11-21

- Added V0.3 conversion schemas for all remaining V0.2 city record types (zumind 0166): live interactions, special topics, recording sentence translations, speaker names, slide turns, illustrated notes, Q&A, agenda progress, self check-ins, invitations, city settings, portal site config, and app releases; carried deleted events off-calendar alongside `ev/trash`, marked non-public events with `scope`, carried hidden illustrated notes alongside `arc/hide`, and preserved governance history and public legacy identity records verbatim as city readings. On user upgrade, the device decrypts `id/sealed` and `id/index` with the legacy key and reseals them alongside other private records into `me/box`, with the host serving both ciphertexts to the user's device.

## 0.1.29 — 2026-11-20

- Added optional `keys` and `sola` import config fields to migrate V0.2 provider API keys (`cities/<city-id>.json`: DeepSeek → `ai`, Soniox → `stt`, plus OpenRouter and justoneapi under their original names) and Social Layer credentials (`sola/<city-id>.cred.json`) only when not yet configured on the host (idempotent on re-runs); `report.serviceKeys` and `report.solaLogin` record boolean import status without ever logging secrets, and missing or unreadable configured files fail fast on startup.

## 0.1.28 — 2026-11-20

- Fixed a race condition where reclaiming a legacy handle right after `v02/from` submission could falsely fail as `"taken"`: because the upgrade endpoint reports linked status immediately upon receiving `v02/from` while the naming service waits for the city's asynchronous `v02/link` signature, an immediate `takeName` rejection (`deny`) previously marked the handle permanently lost (observed on preview on 2026-11-20). On rejection, the device now re-checks the current holder: if held by the legacy placeholder DID, nobody, or the user's own DID, it waits for `v02/link` (`why: "link"`, polling normally) and retries, only marking the handle lost if claimed by another DID.

## 0.1.27 — 2026-11-20

- Updated host import to sign V0.2 city readings using each record's native type and body with original author and key metadata under `v02` (zumind 0165). Cities previously imported under `v02-<class>/<kind>` or `v02/as` automatically re-sign into native types and purge legacy reading records on the next run.

## 0.1.26 — 2026-11-20

- Surfaced live PLC directory registration state during upgrade (decided 2026-11-20): the `identity` step sets transient `registering: true` on its detail while submitting the genesis operation to PLC (not persisted across reloads), displaying `"Registering on PLC..."` beneath the `"Upgrade your identity"` card and alongside a spinner on the `"Migrating"` screen's identity row.

## 0.1.25 — 2026-11-20

- Updated the upgrade flow to transition to the new `did:zu` sigil (decided 2026-11-20): once the `identity` step resolves a `did:zu` (newly created or continued), the top-bar sigil renders from `did:zu`—matching the desktop—across the handle prompt, `"Migrating"`, and `"Migration complete"` screens, while `"Upgrade your identity"` cards still show the legacy `did:v02:<legacy-id>` sigil before `did:zu` exists. Under `prefers-reduced-motion: no-preference`, the legacy sigil cross-fades out (`upg-was`) as it animates into the top bar; `"This identity has already been upgraded"` is unchanged.

## 0.1.24 — 2026-11-20

- Updated `test/client/page.test.tsx` (`page` profile integration test) to load `pageModules` from `@pol/bundle-page/modules` (which includes required `ui-layout` and `ui-theme` modules absent from `uiModules`) and register `/upgrade` through `ctx.layout` matching the shell; runtime code unchanged.

## 0.1.23 — 2026-11-20

- Excluded `dropped.jsonl` (digests of deleted V0.2 archive items) from tag-file parsing during V0.2 import so its entries are treated as deleted rather than logged as malformed lines. Deduplicated signature verification for records appearing across multiple tag files and chunked verification across event-loop slices on the host so HTTP requests stay responsive during import (cutting import time on production data from 15.2s to 5.8s with max stall 54ms).

## 0.1.22 — 2026-11-20

- Added the standalone React upgrade UI (`src/client/`, exporting `UpgradeGuide` from `@pol/upgrade/client`; zumind 0134, 0160; design note `notes/2026-11-20-upgrade-plugin-page-design.html`). Mounted at `/upgrade` with legacy recovery-key entry at `/upgrade/key`, hidden from the desktop and Workshop. Screens cover: legacy recovery-key entry (password input with `autocomplete="current-password"` for password-manager autofill), `"Upgrade your identity"` (per-identity cards showing sigil, V0.2 display name, preflight handle, role, and record count), handle selection (when required by the city), `"Migrating"` (step-by-step progress transitioning in-place to `"Migration complete"`), and `"This identity has already been upgraded"` (offering the two sign-in paths). Screen routing is purely derived from URL and snapshot state so reloading resumes where left off; newly created `did:zu` identities hand off to the existing 3-screen recovery-key backup flow before returning.
- Added `src/guide.ts`: reactive source-plus-actions adapter for the UI. Combines the step-table snapshot with `found` (legacy identities from the local keystore plus any key parsed in-session, each enriched with city preflight data) and exposes `readKey`, `begin(id)`, and `setName`. Opening the page reads the keystore and preflight without advancing the step table (already resumed at shell startup). Keys never cross into UI snapshots: `begin` accepts only an identity ID and parsed legacy recovery keys stay in memory, automatically resuming a step table paused on `old-key` once the matching key is supplied.
- Wired the service to publish the guide view via `ctx.views.show("upgrade", guide)` through a small internal `upgrade` plugin (`GUIDE`) so unloading the upgrade row cleanly removes the page.
- Branding: displays the original 256px sRGB Zuzalu emblem (`src/client/zuzalu.png`) on `"Upgrade your identity"` and `"Migration complete"`, using `#0a7c66` (`--upg-brand`) strictly for progress indicators and completion checkmarks while inheriting city design tokens and sign-in page layout/button classes elsewhere.
- Motion (restricted to `transform` and `opacity` with `linear()` springs and `cubic-bezier` fallbacks inside `prefers-reduced-motion: no-preference`): staggered card entrance, subtle status-change pop, sigil flight from card to top bar, rolling re-signed record counter, and gentle shake on invalid key input.
- Added tests: `test/client/guide.test.tsx` (every screen, step state, offline handling, `taken`, and re-prompting for missing legacy key), `words.test.tsx` (verifying zero CJK characters render in English mode), `page.test.tsx` (`page` profile loader test covering view registration, offline rendering without premature identity creation, and clean unload), and `test/guide.test.ts`.

## 0.1.21 — 2026-11-20

- Consolidated the upgrade domain/object layer into `@pol/upgrade` (zumind 0134; `notes/2026-11-20-upgrade-plugin-design.md`, sections 3–5; object layer only, UI landed separately).
- Added legacy recovery-key parser (`parseOldKey` in `src/oldKey.ts`): accepts `sibian-key-1:` + base58 (ignoring whitespace, prefix optional) as well as 52-character `PC`-prefixed `person-os` backup codes, deriving legacy identity keys compatible with `keysOf` or returning structured failure reasons (`empty`, `not-old-key`, `checksum`) while keeping seeds strictly in memory.
- Moved legacy keystore discovery (`src/old.ts`) and continuity resolution (`src/continuity.ts`: continue / create / wait) plus `test/continuity.test.ts` from `apps/web/src/identity/`, and extracted pure legacy-key / `did:zu` helpers (`keysOf`, `continueAs`, etc.) into `src/identity.ts` (re-exported from `@pol/upgrade/device`).
- Enforced 1-to-1 binding between a legacy V0.2 identity and `did:zu`: before creating a DID, the device queries `pol-upgrade/link/<legacy-id>` (`find`) and halts with `taken` if the city has already linked that legacy identity to a DID signed by another key (treating the city's link as authoritative over stale local signatures). On the host, once a link is established, subsequent `v02/from` submissions for the same legacy ID from a different DID are rejected at `records/check` (`deny`), while idempotent re-submissions from the same DID succeed; `link` responses now include `key` (the signing public key of the accepted `v02/from`).
- Added automatic city join requests: once the city acknowledges the link, if the legacy identity is on the roster and the user is not yet a resident, the device signs a `city/role` `join` request automatically (matching Passport) unless the user previously left or already has a pending request; governance writes require live host confirmation, deferring offline and retrying once online. Added `city/role` to upgrade write grants.
- Added legacy handle reclamation driven by preflight (`preview.handle`): once `v02/link` is established, the device calls `takeName` automatically, falling back to prompting the user (`setName`) only if someone else claimed the handle in V0.3 or no legacy handle existed; added `names: false` to `carryOver` so handles are signed exclusively by the `name` step.
- Added preflight endpoint `GET /.well-known/pol-upgrade/person/<legacy-id>` and `preview(legacyId)` (accessible to guests), returning V0.2 display name, roster membership and roles, total records to re-sign (including counts awaiting peers or office restoration), legacy handle, and current link status / target DID.
- Added persistent step-table state machine (`src/model.ts`, `@pol/upgrade/model`, exposed via `ctx.upgrade.model(...)`): provides referentially stable `getSnapshot` / `subscribe` plus `begin(old)`, `setName(name)`, and `resume()`. Tracks legacy ID/name, continuity outcome (`new`, `same`, `taken`, `wait`), and ordered steps (`identity`, `name`, `standing`, `records`, plus `intake` when Social Layer grants exist), each with `{ state, detail, at }`. Persisted locally in `ctx.data` under `upgrade/steps` (without any key material) so reloads resume idempotently, marking blocked steps `offline` while disconnected and automatically resuming upon reconnection or arrival of admission/role-restoration records.

## 0.1.20 — 2026-11-20

- Passed `{ force: true }` to `ctx.city.refresh()` before signing office-gated grants and follows so the check reads fresh host governance state rather than cached city state.

## 0.1.19 — 2026-11-20

- Partitioned V0.2 city readings into per-record-type `v02-` classes (zumind 0159): e.g. `ev/event` readings are signed as `v02-ev/event` with unchanged keys and bodies. Re-running import on a city previously imported with `v02/as` migrates entries once—signing under the new type before purging the old `v02/as` record (and carrying over any unresolved legacy `v02/as` entries verbatim so subsequent runs are no-ops)—and reports deleted, previously deleted, copied, and remaining counts in `report.as.old`.

## 0.1.18 — 2026-11-20

- Added V0.2 podcast migration: converts non-root `podcast` site plots into `pod/show` (key `podcast`) and per-episode `pod/episode` records with CID-referenced cover art and audio `blob` descriptors, ingesting bytes from `KEEP/sites/` into host blobs.

## 0.1.17 — 2026-11-20

- Added V0.2 personal site migration: converts each user's currently displayed root plot (`site/tree`) into `site/page` and `site/index` records with CID-referenced `blob` files, ingesting bytes from `KEEP/sites/<first-16-chars-of-id>/` into host blobs and reporting missing files in `files.missing` (skipping unpublished plots and `podcast` plots).
- Migrated profile cards in full—preserving CID-backed custom avatars, directions, and all custom grid tiles without `cut` omissions.
- Migrated handles by replaying `id/handle` records in V0.2 chronological order into `garden/name`, treating `id/handle` as public rather than private.
- Changed device-side `carryOver` to record individual host-rejected writes (such as handle writes before city admission) in `turnedDown` and continue signing remaining records instead of aborting the entire pass.
- Added `scripts/fetch-sites.mjs` to mirror V0.2 personal site and profile-card assets into `KEEP/sites/`.

## 0.1.16 — 2026-11-20

- Deferred device re-signing of Social Layer auto-intake grants (`sola/auto`) and supporting follows (`sola/follow`) until the user's curator or coordinator role is restored in the city (zumind 0152): `carryOver` reports deferred count in `forOffice`, watches `ctx.city`, and signs immediately once roster admission/role-restoration governance records arrive (clamping `at` to no earlier than role activation), or on next page open, while re-signing any premature pre-office attempts. Coordinators upgrading, joining, and regaining office thus resume auto-intake automatically without manual re-enabling in Curate; users who do not regain office leave those records unsigned, tracked under `office` in per-person host reports (`people` recomputes live as links, joins, roles, and grants arrive). Other record types such as `ev/review` continue evaluating current office at read time regardless of re-signing timestamp.

## 0.1.15 — 2026-11-20

- Documented that V0.2 portal visibility (`polis/open` `on`) now maps to `listed` on the V0.3 city card, while keeping upgrade migration of that flag deferred pending product decision since V0.2 defaulted to unlisted whereas Pol defaults to public (zumind 0153).

## 0.1.14 — 2026-11-20

- Added parity tests against a real V0.2-generated fixture city (`fixtures/v02-city`) comparing `readCalendar` against the `pub` events method both before any user upgrades and after re-signing: verified identical calendar events, bodies, hosts, and review states aside from two intentional differences (post-start RSVPs are excluded in `pub`, while V0.2 check-ins are counted).

## 0.1.13 — 2026-11-20

- Updated documentation to note that `sola/auto` grants and follows are evaluated by office held at signing time (zumind 0152), requiring curators/coordinators who re-signed before regaining office to re-enable them in Curate; runtime behavior unchanged.

## 0.1.12 — 2026-11-20

- Included the city admission mode (`admit`) when signing the initial city card during upgrade so Embassy admission controls work immediately without a host restart. Verified end-to-end dry run against production public data: city card carried name, bio, and logo alongside 350 events and 1,693 legacy records with 0 failures.

## 0.1.11 — 2026-11-19

- Carried V0.2 city bio and logo into the V0.3 city card during upgrade (previously only the city name was carried), listing logos under `cityNotCarried` only when they cannot fit in the card.

## 0.1.10 — 2026-11-19

- Optimized legacy-identity successor lookups and default-app checks to open per-person record files only for authors indexed under those record types in `@pol/host`'s city index rather than scanning every user file in the city.

## 0.1.9 — 2026-11-19

- Preserved V0.2 implicit app adoption ("has records → has app" from `adopt` in V0.2 `apps-core.js`) during upgrade: users with legacy records in split-out apps (Bulletin, Friends, Plot, Hackathon, Social Layer, Tape) who never explicitly installed or uninstalled them keep those apps installed on their upgraded desktop.

## 0.1.8 — 2026-11-19

- Documented under city archive readings that V0.2 externally ingested events yield to the city's own `ev/event` once re-ingested directly by V0.3.
- Added V0.2 recording migration following `lib/tape.js`: every visible V0.2 city recording (attached to a migrated city event whose archive item is neither hidden, private, nor deleted) converts for both author re-signing and day-one city `v02/as` readings into `tape/take` (titled after the V0.2 recording list entry), `tape/part` segments (by CID with `blob` when bytes exist in `KEEP/files`), `tape/text` transcripts (from the recorder plus hosts, note-takers, and roster coordinators, applying text edits and omitting blanked lines, 1-to-1 per V0.2 transcript), `tape/mark` markers, and a `tape-<take-key>` archive note (pointing `event` to the host's placeholder ref until upgraded, and recording unmigrated live-caption keys, speaker names, sentence translations, and slide turns in `v02.cut`).
- Added V0.2 Archive image and file migration (`image` and `file` blocks in `arc/block` → `arc/file`), carrying descriptions, sharers, and event links with CID-addressed bytes (`blob` attached when present in `KEEP/files`) and extracting inline data-URI images into host blobs after signing city readings (counted in `report.files`). Q&A and illustrated notes remain archive-only (`v02/record`).
- Added `tape/take`, `tape/part`, `tape/text`, `tape/mark`, and `arc/file` to device `WRITES` grants, backed by an invariant test ensuring every record type emitted by converters is permitted by both device grants and the device bundle.
- Ordered city `v02/as` signing so records needed first by new visitors are signed last (since device sync fetches newest-to-oldest): events and profile cards arrive first while bulky recording segments and transcripts arrive later (previously events arrived last across a ~30s initial sync of 1,693 records).
- Added `kept` (byte sizes of retained V0.2 files) and `coordinators` (roster coordinators, read from the city-signed roster on devices) to the conversion context.

## 0.1.7 — 2026-11-19

- Added V0.2 Social Layer settings conversion (`src/convert-sola.ts`) carried by signing reviewers upon upgrade into `market/sola` records: `polis/sola` → `sola/auto` (rewriting `key` to the V0.3 city DID, keeping start date, weekly recurrence, tags, and group handle while recording legacy `host` in `v02.cut`), `sola/follow`, `sola/rule` (merging the two legacy lookup tables into one venue map), `sola/bind` (omitting `via`), `sola/pick` (keyed by V0.3 event ref once its author upgrades), `sola/skip` (one record per external ID), and `polis/account` → `sola/account` (once the mapped resident upgrades). Active records follow V0.2 semantics via `sola` in the roster snapshot (computed by `export-roster.mjs` using V0.2's `bindOf`, `ruleOf`, `followsOf`, `grants`, `picksOf`, `skipsOf`, and historical office terms, falling back to latest-per-key); excluded from city `v02/as` readings so archived grants never trigger live auto-intake.
- Made settings re-signing idempotent and non-clobbering: devices skip signing a legacy V0.2 setting if that key already has a user-signed V0.3 record or any native V0.3 record (without `v02`).
- Added import pass 5c: the city signs `sola/skip` records for Social Layer events trashed by V0.2 reviewers (`trashed` in roster) or skipped via active `sola/skip` (preserving `series` when "delete subsequent events in series" was checked) so auto-intake never re-imports them; idempotent across re-runs, reported in `skips`, and exposed under `/.well-known/pol-upgrade/items`.
- Added `ev/hosts`, `ev/ok`, and all seven `sola/*` record types to device `WRITES` grants.
- Added `scripts/fetch-public.mjs` to crawl a live V0.2 city's public records via polite read-only GET requests (with pacing, retry on disconnect, and count-only logging) into a V0.2 on-disk directory layout for pre-launch dry runs.

## 0.1.6 — 2026-11-19

- Added `oldApps` in `old-apps.ts` on the device side to reconstruct a user's V0.2 installed and uninstalled apps from their `os/install` and `os/uninstall` history (matching V0.2 `apps-core.js` and mapping renamed app IDs).

## 0.1.5 — 2026-11-19

- Added city-signed `v02/link` (`{ id, did }`, keyed by legacy identity ID) for every verified `v02/from` proof so sandboxed apps—which cannot verify legacy key proofs directly and would otherwise be vulnerable to front-running of legacy profile names or archive hides—trust only city-attested links.

## 0.1.4 — 2026-11-19

- Enabled day-one V0.2 city continuity via `v02/as` city readings: after sealing `v02/record`, the city converts the entire corpus as if every V0.2 author had upgraded and signs a read-only `v02/as` entry per item (using placeholder DIDs `did:v02:<v02-id>` and marking calendar-listed events with `listed`), yielding automatically once the real author upgrades and re-signs (solving empty cities and invisible Social Layer events prior to author upgrades; idempotent across re-runs and reported in `as`).
- Extended the roster snapshot with `listed` (calendar events computed by V0.2's `events()` and `inCity()`) and `defaults` (built-in and city-configured default apps); snapshots lacking `listed` leave all legacy events unlisted with an explicit log and report notice.
- Signed `app/default` records from the city for V0.2 default apps (Events, Archive, Plaza, Live, Curate, Embassy, plus city-configured defaults bundled with Pol) without overwriting existing signatures, allowing fresh users to install them via Workshop's `applyDefaults` (reported in `defaults`, `defaultsSkipped`, `defaultsNone`).
- Preserved `src`, `srcHosts`, `image`, and `stateFrom` on externally ingested events (now supported in `kinds/events.ts`) instead of dropping them into `v02.cut`, while continuing to omit proxy `host` fields.
- Added conversion and author re-signing for `ev/hosts` (co-host lists) and `ev/ok` (RSVP approvals/rejections).
- Added `cityNotCarried` to the import report listing V0.2 city fields without V0.3 equivalents (bio, logo, custom server, portal settings), and documented invitations, images, recordings, and files under archive-only items in `README.md`.

## 0.1.3 — 2026-11-19

- Prevented V0.2 moderator-trashed events (`polis/trash`) from reappearing in V0.3 when their original author upgrades: added `trashed` to the roster snapshot (computed via V0.2 `ev.js` `events()` in `scripts/export-roster.mjs`, served from `/.well-known/pol-upgrade/items`, and falling back to the latest `polis/trash` regardless of signer), skipping trashed events along with their RSVPs and reviews, and replacing `itemsFromHost` with `verdictsFromHost` on devices.
- Added bounded in-pass retries (`whileBusy`) when sealing fails transiently because the city signing key is busy (e.g. directory connection hiccups), logging specific failing record IDs instead of only a summary count awaiting the next restart.

## 0.1.2 — 2026-11-19

- Added support for V0.2 keyring v2 (`did:webvh`) identities: both host and device now validate legacy signing keys `K_j` against the user's `did:webvh` log reconstructed from V0.2 `id/did` records and `KEEP/did/<SCID>.witness.json` / `.log.jsonl`—verifying SCID, `entryHash`, signatures, pre-rotation, and witnesses, selecting the canonical log, and checking `assertionMethod` membership (`src/webvh.ts`, ported from `sibian-os` `lib/webvh.js` and `lib/didwebvh.js`), fixing keyring v2 users previously being unable to link.
- Replaced the third parameter of `readFrom` with `keyCheckOf(didLogs(corpus, files))` and returned structured `LinkRefusal` codes on verification failure (documented in `README.md`).
- Host: added `GET /.well-known/pol-upgrade/link/<legacy-id>`, added `refused` to per-person report entries, and included relevant `id/did` records in device payloads.
- Device: added `linkStatus`, and updated `carryOver` to pre-verify the local `v02/from` proof before signing anything—returning `refused` so stale devices left behind before a key rotation never sign stale records.
- Aligned hidden/deleted Archive item filtering with V0.2 `arc.js` (`markable`): added V0.2-computed `items` verdicts to the roster snapshot (`scripts/export-roster.mjs` using V0.2 `facts-core`, `polis.js`, and `arc.js`), falling back when absent to trusting author-signed hides while marking third-party hides `undecided` rather than silently dropping them; exposed `/.well-known/pol-upgrade/items`, reported skipped items by reason in `left` / `leftOut`, and updated `withheld` to take V0.2 verdicts instead of cutover coordinators.
- Preserved event timezones and full V0.2 metadata: `ev/event` now maps every field supported by V0.3 `kinds/events.ts` (`tz`, `state`, `agenda`, `cover`, `tint`, `motif`, `crew`, `mods`, `guests`, `plan`, `approve`/`approveSince`, `tags`, `medal`/`frame`), recording remaining fields in `v02.cut`; Archive items carry `about`, `desc`, `site`, `sharer`, `event`, and `from` without duplicating first-line note titles in the body; `ev/seen` carries `event` and `how`.
- Wired production upgrade deployment: added the `upgrade` module entry to `deploy/zuchiangmai.com/layer.json` gated by `V02_IMPORT_KEEP`, `V02_CITY`, and `V02_ROSTER` (disabled when all three are empty; partial configuration rejected by `render-layer.ts`), added `deploy.sh --import-dry-run` to rehearse on a data copy and fetch the report, documented the V0.2 import runbook (backup → export roster → dry run + two-person review → live import → resident announcement → rollback), and added `scripts/rehearse-release.sh`.
- Added a V0.2-generated test fixture city (`test/fixtures/v02-city`) covering two `did:webvh` users, including one key rotation.

## 0.1.1 — 2026-11-19

- Allowed `v02City` in `upgrade` service config to be omitted (as in the device bundle), falling back to reading the legacy city ID from the city-signed `v02/roster` (`v02CityOf`) and failing fast in `carryOver` if no roster is present.
- Included the device-side `upgrade` module in `pol-device` and page module tables, and updated `README.md` accordingly.

## 0.1.0 — 2026-11-19

- Initial design and implementation of the V0.2 → V0.3 upgrade pipeline (`README.md`).
- Added V0.2 record parsing and signature verification (JCS, v2, v3) tested against V0.2 test vectors, separating private records from public ones.
- Added three core upgrade record types: `v02/record` (city-attested verbatim archive), `v02/roster` (legacy roster snapshot), and `v02/from` (bidirectional legacy-to-`did:zu` continuity proof).
- Added record converters for notices, events, RSVPs, check-ins, reviews, common venues, Archive links/notes, comments, and profile cards.
- Added host module (`@pol/upgrade/host`): verbatim sealing, blob ingestion, roster signing, city naming, roster-based admission and role restoration, and `/.well-known/pol-upgrade/` endpoints serving reports and per-user raw records (idempotent across re-runs).
- Added device module (`@pol/upgrade/device`): read-only local V0.2 keyring and record inspection, deterministic local `did:zu` derivation (`continueAs`, reclaiming existing DIDs across devices sharing a key), `upgrade.link` continuity signing, and `carryOver` verification, conversion, and user-signed queuing with offline persistence.
