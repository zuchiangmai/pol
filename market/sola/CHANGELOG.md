# Social Layer

## 0.1.33 — 2026-11-26

- Refactored `layer.ts` from imperative `runOnce` (blocking on `city.refresh`, `sola.call`, and `records.settled`) to synchronous `derive` + `sameData` derivation with non-blocking host queries, and switched `board.ts` to `localReady(slice)`.

## 0.1.32 — 2026-11-26

- Removed legacy `.v02` class dependencies across all portal sheets (connection, group picker, subscriptions, resident account mapping, and auto-intake), adding self-contained `.sl-sheet-*`, segmented control, and tag selector styles.

## 0.1.31 — 2026-11-24

- Resolved all Biome React rule suppressions (completed hook dependency arrays, removed array-index keys, eliminated nested component/hook definitions); UI and behavior unchanged.

## 0.1.30 — 2026-11-24

- Migrated `layer.ts` to the pure projection unit `solaLayerUnit` (`src/units.ts`), removing transitional `sliceUnit` wrappers and duplicate store reads, and added `checkUnit` order-independence tests.

## 0.1.29 — 2026-11-24

- Added a trailing right chevron to the Social Layer row in the mobile "More" list to match other Curate section rows; unified all 8 portal sheets onto `.sl-sheet` gallery-purple palette, input, and secondary button styles while removing inline margin styles; switched venue and event-type selects to page background fills for clearer contrast against cards in dark mode.

## 0.1.28 — 2026-11-24

- Upgraded all toggles across Curate embeds and the standalone page to `@pol/ui-kit/switch` pill switches; wired `city.bar` and `city.line` shell top bars into the standalone page alongside standalone button, input, and error styles decoupled from `.v02`; restored top-right close buttons (`closable={!busy}`) on sheets and added self-contained `.sl-lab` and `.cu-to` styles without cross-package dependencies on Events stylesheets.

## 0.1.27 — 2026-11-24

- Migrated `board.ts` to the pure incremental fold unit `solaBoardUnit` and `derive()`, adding `checkUnit()` order-independence unit tests.

## 0.1.26 — 2026-11-24

- Removed legacy `as unknown` casts in the client and `layer.ts`, and prevented `sendDue()` from re-entrantly awaiting `load()` inside `runOnce()`.

## 0.1.25 — 2026-11-24

- Driven refreshes in `board.ts` and `layer.ts` via `ctx.projections.register(sliceUnit(...))` and `ctx.city.source`, removing wildcard `ctx.store.watch({})`.

## 0.1.24 — 2026-11-24

- Made rows injected into Embassy's "Needs attention" overview carry self-contained alignment and button styles without relying on Curate having been opened first, and tied two-column breakpoints in Curate sections to the `cumain` container width.

## 0.1.23 — 2026-11-24

- Switched to importing the `NameService` type from `@pol/names` or device module tables from `@pol/bundle-device/modules`; behavior unchanged.

## 0.1.22 — 2026-11-24

- Switched language, dictionary, and permission copy imports to `@pol/locale`; behavior unchanged.

## 0.1.21 — 2026-11-24

- Imported `shortName` from `@pol/contract/names`, removing device kernel imports; behavior unchanged.

## 0.1.20 — 2026-11-22

- Switched UI plugin tests to `framed` from the new `@pol/page-testing` package (replacing `@pol/ui-layout/testing`), added to `devDependencies`; test-only change.

## 0.1.19 — 2026-11-22

- Declared previously implicit direct dependencies in `package.json`: `@pol/device`, `@pol/ui`, `@pol/ui-kit`, `cordis`, and `react` (manifest-only cleanup; resolved packages unchanged).
- Temporarily disabled Biome's auto-enabled React rules for this package in `biome.json` (24 pre-existing hook dependency and index-key findings) so they can be fixed and re-enabled incrementally.

## 0.1.18 — 2026-11-22

- Throttled consecutive local re-reads by 200 ms (via clock `pause`) when city records stream in batches during an active read so UI clicks stay responsive.

## 0.1.17 — 2026-11-21

- Imported `@pol/ui-kit/kiln.css` directly on pages rendering Workshop-designed `.btn` and `.field` controls (previously global in `apps/web`'s `kiln.css`).

## 0.1.16 — 2026-11-21

- Declared package record types in `src/types.ts` (zumind 0168).

## 0.1.15 — 2026-11-21

- Rewrote the UI in the dsh style (P4): the app exposes `model.sola` with two sources — `layer` (city events and app records signed by active officeholders, consumed by embeds in Events, Curate, and Embassy) and `board` (consumed by its standalone page) — with unchanged actions, re-reading local storage only on record updates after the initial host query. Deleted the `definePage` data-tree page.
- Shipped `@pol-market/sola/client` (`src/client/`): registered its standalone page in `main` and preserved the seven extension slots (`events.out`, `events.new`, `curate.review`, `curate.row`, `curate.place`, `curate.section`, `embassy.today`) with identical host props; migrated all eight sheets to `@pol/ui-kit` `Sheet`; and moved public Social Layer API fetches (groups, venues, tags, events with short-lived caching) into UI plugin `apply`. Screen layout, copy, and classes remain identical (aside from React-formatted inline styles like `flex: none` on icons).
- Removed unreachable "Deleted · Restore" UI (the city calendar has no trash view) along with unused model readers.

## 0.1.14 — 2026-11-20

- Used declared contract types directly for `account` in `state`/`login` responses and `events` in `pull` responses instead of casting to `Record<string, unknown>`; behavior unchanged.

## 0.1.13 — 2026-11-20

- Typed outgoing Social Layer event payloads (`outgoing`) directly against `svc.sola` `push` input types; behavior unchanged.

## 0.1.12 — 2026-11-20

- Migrated to `ctx.views` following the rename of pol's legacy slot service. Bundles built against older pol versions will no longer run on new pol releases and must upgrade to this version.

## 0.1.11 — 2026-11-20

- Localized user-facing error messages across all supported languages, replacing developer-oriented English strings and raw record type names with product terminology.

## 0.1.10 — 2026-11-20

- Migrated the standalone Social Layer view to React with localized copy, event-timezone timestamps matching Events formatting, a single send toggle per row, and wrapped event titles.

## 0.1.8 — 2026-11-20

- Evaluated auto-intake authorizations (`sola/auto`) and their underlying group subscriptions (`sola/follow`) against the signer's standing at the time of signing (zumind 0152), matching the host: if the officeholder who enabled them later steps down, the group remains subscribed under "Intake", auto-intake stays active, and imported events continue to count as authorized.

- Added `"desk": false` to the manifest so the app embeds inside Events, Curate, and Embassy without showing a desk tile (matching V0.2), removing the hardcoded shell exclusion.

## 0.1.7 — 2026-11-19

- Restored V0.2's original Workshop summary ("Publish approved public events to Social Layer and import events from it") so existing translations apply across Traditional Chinese and English instead of showing Simplified Chinese everywhere.

## 0.1.6 — 2026-11-19

- Prevented devices from auto-pushing events carried over from V0.2 (records carrying `v02`) to Social Layer, since V0.3 lacks V0.2's push receipts and auto-sending would create duplicates; once a curator manually clicks "Resend" to record a `sola/sent`, subsequent edits and cancellations sync normally.

## 0.1.5 — 2026-11-19

- Treated city-signed `sola/skip` records (minted during V0.2 migration for events previously deleted or skipped by V0.2 curators) identically to officeholder-signed skips, and added optional `series` support on `sola/skip` to skip future occurrences in the same recurring series.

## 0.1.4 — 2026-11-19

- Enabled auto-intake: `autoOn` signs a `sola/auto` record (enabled flag, start date, recurring-weekly toggle, tags, and group handle) keyed by the current city's DID so the city host imports and tracks events from that group on the city's behalf (`sola-intake.ts` in `packages/host`), reading status from city-signed `sola/host` records and scoping `autoCovers` strictly to authorizations targeting the current city.
- Aligned calendar folding with shared authorization rules: host-imported events appear on the calendar while an authorization is active and drop off for manual review or re-authorization when turned off or if the enabling officeholder steps down (superseded in 0.1.8).

## 0.1.3 — 2026-11-19

- Wired optional city Social Layer service `svc.sola`: coordinators can request verification codes, sign in, and sign out (`requestCode`, `login`, `logout`), connection state reflects `sola/state` (showing "Disconnected" when signed out or expired), and `pull` fetches group events; when the service is disabled on the city, `served()` returns false and actions report "Social Layer outbox is not enabled on this server" matching V0.2.
- Implemented outbound publishing from active curator/coordinator devices (since the host neither signs records nor runs background cron jobs for outbound pushes), signing `sola/sent` receipts (target event, remote ID/URL, and content hash). Only the last active actor on an event (approving curator, send-selector, deleter, or an officeholder host when unreviewed) auto-pushes creates, updates, and cancellations upon reading records; failures record "Send failed" with the reason so any officeholder can click "Retry" or "Send without venue", while offline reads defer without signing until reconnected. Only `sola/sent` records signed by active officeholders (or the city) are honored.
- Reused shared event folding so co-host edits, `ev/trash` deletions, and standard calendar visibility rules apply consistently.
- Kept `autoOn` explaining that auto-intake is not yet available where the host does not sign on the city's behalf.

## 0.1.2 — 2026-11-19

- Restored the V0.2 Social Layer embedded UI: claims no standalone tile and populates seven extension slots across Events, Curate, and Embassy ("Also published on" sidebar in Events, creation destination hint, send toggle and venue/type controls during Curate review, calendar row badge, saved-place-to-venue mapping, Curate sidebar Social Layer section, and Embassy Today notice), rendered by pol-shipped views (`packages/ui`) fed from `layer.ts` via `ctx.slots.show`.
- Completed V0.2 record parity: outbound scope and venue mapping (`sola/rule`), followed groups (`sola/follow`), skipped events (`sola/skip`), auto-intake toggle (`sola/auto`), host-account-to-resident mapping (`sola/account`), extended `sola/bind` (group name, account, login host) and `sola/pick` (venue and event type, honoring host-specified preferences), and importing events by signing provenance-tagged `ev/event` records.
- Reported "Social Layer outbox is not enabled on this server" without signing records on connect, disconnect credential wipe, retry, and auto-intake until the host service landed, while reading city-signed `sola/sent` and `sola/host` status records.
- Preserved the fallback data page in headless/non-view environments.

## 0.1.1 — 2026-11-19

- Updated the desk tile to use this app's V0.2 icon and background color (declaring the icon name in manifest `icon`).

## 0.1.0

- Initial release: coordinators and curators can configure groups, toggle connection state, and select events for outbound publishing, awaiting host service integration for live sync.
