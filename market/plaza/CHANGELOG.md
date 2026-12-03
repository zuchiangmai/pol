# Plaza

## 0.1.29 — 2026-11-26

- Switched pre-write readiness checks on display toggle actions from `slice.settled()` to `localReady(slice)` so unresponsive hosts no longer block local writes.

## 0.1.28 — 2026-11-26

- Extracted `plaza/show` record definitions and key constants into `src/records.ts` and tightened the `src/index.ts` plugin entry export allowlist.

## 0.1.27 — 2026-11-26

- Visual and cover quality: excluded portrait A4 transcript document thumbnails from masquerading as event photo covers (photo-less events consistently render dark slide/audio stage cards, eliminating blank white cards and white PDF walls in search); prioritized full stage aspect ratios (`1.12..1.52`) for landscape live photos and raised card crop focal points (`50% 24%`) so speaker heads are not clipped; aligned the hero pin cap with the 3 hero Bento slots.
- Frontstage and studio UX overhaul: added an on-hover inline "Change cover" thumbnail strip on multi-photo frontstage cards for one-click cover switching; reorganized `/plaza/pick` into three tabs ("Event Library / Hero 3 / Topic Order") with inline live-photo thumbnail strips for one-click cover selection, explicit "Enabled / Disabled" pill switches on "Topic Order" counting only displayable sessions, and low-frequency layout toggles tucked under "Layout & Inclusion Settings".

## 0.1.26 — 2026-11-26

- Relationship recovery: added `arc/connect` attachment and `arc/edit` re-attachment folding in `plazaUnit` (`version: 7`), pairing with cross-author upgrade reference recovery in `@pol/app-kit` to restore live photos, slide decks, recordings, and notes under historical events.
- Unified co-occurrence search index: indexed speaker names, recording bookmarks, slide decks, archive notes, and event details per event so searching a speaker or topic (e.g., `Vitalik`, `depa`) in `/plaza/pick` pierces opaque camera filenames to surface all live photos from that session for one-click cover selection and display.
- Curation and merchandising defaults: defaulted admission to "Materials only" so only events with real archived materials appear automatically (filtering out calendar-only promo posters); preferred non-poster landscape live photos when no manual cover is set and ranked multi-photo gallery events first in the hero Bento; defaulted `/plaza/pick` to "With Materials" and added a "Live Photos" visual picker grid.

## 0.1.25 — 2026-11-25

- Prioritized curated speaker and keynote titles from archived recording cards (`arc/item` `tape-<key>`, stripping the `Recording · ` prefix automatically) in `materialsOfEvent` so multi-recording events no longer repeat the generic event title on every audio item.

## 0.1.24 — 2026-11-25

- Added operator-configurable "Topic Order" rules (stored in `plaza/show` `_config.rules`, supporting ordering, toggling, and auto-extracted candidate presets by keyword, host series such as `Questions That Matter`, external group, tag, or resident-initiated events), clustering matching events at the top of the lower feed with topic filter pills.
- Added `tape/take` live recording folding and linked material aggregation (automatically surfacing events with keynote recordings or slide decks such as `ETHChiangmai 2026 Opening`, and listing recordings, documents, links, and notes directly inside the lightbox); ranked the top 3 hero slots by pin priority and archive depth, simplified UI labels to "Events", "Pin", and "Pin to Hero", and extracted the configuration drawer into `pick.tsx`.

## 0.1.23 — 2026-11-25

- Ordered live photos by initial upload timestamp (restoring the first-uploaded Vitalik and Thailand `depa`/`NIA` joint launch photo as the default cover for `ETHChiangmai 2026 Opening`), added a one-click coordinator/curator "Set as cover" button inside the fullscreen gallery lightbox (writing `cover` in `plaza/show`), and fixed multi-week opening events being mislabeled "Happening now".
- Switched "Visiting Scholars & Creators" to read `site/index` and `site/page`, listing only members who have published an actual personal site/Garden (filtering out page-less `Test` accounts), extracting research and creative bios from their home page, and linking to `/garden`.

## 0.1.22 — 2026-11-25

- Added `arc/deck` slide deck cover reading and counted `arc/file` document/video thumbnails toward real archival visuals (restoring historical sessions such as `ETHChiangmai 2025` demos and `depa` presentations), stripped trailing `@ <venue>` suffixes from titles, deduplicated globally by primary image CID, ranked hero Bento items by live-photo and archive richness, and added null-safe fallbacks for `config` and snapshot fields during hot upgrades.

## 0.1.21 — 2026-11-25

- Restored historical V0.2 `arc/file` live photos and `v02.here` event reference continuity (`filesWithV02`) so live photos under migrated V0.2 events and re-imported Social Layer events reappear on the wall.
- Added coordinator and curator Plaza configuration controls (reusing `_config` and `series~` keys under `plaza/show` without requiring extra permission grants): smart-auto vs. manual curation modes, live-photos-only vs. event-cover filtering, automatic deduplication of recurring meetups and identical posters, section visibility toggles, hero Bento pin reordering, hover "Feature / Hide" quick actions on cards, full-catalog search/filtering, and excluding unstarted future recurring posters from the automatic storefront.

## 0.1.20 — 2026-11-25

- Redesigned Plaza as a live city storefront: displays the city name in the header (reading `pol/city` and normalizing legacy `Zuzalu ChiangMai` to `ZuChiangMai`) alongside three live metrics (residents, public events, public archive items); introduces an adaptive hero Bento grid with an in-page fullscreen gallery lightbox; automatically extracts live event photos, event covers, and Social Layer synced covers (filtering broken link-preview cards); adds a "Visiting Scholars & Creators" showcase (`site/card` + `garden/name`); surfaces new events automatically with curator pinning and per-event hiding; and removes legacy equal-height masonry layout `wall.ts`.

## 0.1.19 — 2026-11-24

- Connected the top bar to the unified shell factories `city.bar` and `city.line` (with `PageBar` fallback), removing custom back-to-desk and city-name controls and updating screen snapshots.

## 0.1.18 — 2026-11-24

- Migrated `feed.ts` to the pure incremental fold unit `plazaUnit` and `derive()`, adding `checkUnit()` order-independence unit tests.

## 0.1.17 — 2026-11-24

- Driven refreshes in `feed.ts` via `ctx.projections.register(sliceUnit(...))` and `ctx.city.source`, removing wildcard `ctx.store.watch({})`.

## 0.1.16 — 2026-11-24

- Switched to importing the `NameService` type from `@pol/names` or device module tables from `@pol/bundle-device/modules`; behavior unchanged.

## 0.1.15 — 2026-11-24

- Switched language, dictionary, and permission copy imports to `@pol/locale`; behavior unchanged.

## 0.1.14 — 2026-11-22

- Switched UI plugin tests to `framed` from the new `@pol/page-testing` package (replacing `@pol/ui-layout/testing`), added to `devDependencies`; test-only change.

## 0.1.13 — 2026-11-22

- Declared previously implicit direct dependencies in `package.json`: `@pol/device`, `@pol/ui`, `@pol/ui-kit`, `cordis`, and `react` (manifest-only cleanup; resolved packages unchanged).

## 0.1.12 — 2026-11-22

- Throttled consecutive local re-reads by 200 ms (via clock `pause`) when city records stream in batches during an active read so UI clicks stay responsive.

## 0.1.11 — 2026-11-21

- Computed audio recording duration from segment metadata inside `tape/take` instead of reading `tape/part`, dropping `tape/part` from requested V0.2 carried record types.

## 0.1.10 — 2026-11-21

- Declared package record types in `src/types.ts` (zumind 0168).

## 0.1.9 — 2026-11-21

- Rewrote in the dsh style (P4): the object layer exposes `model.plaza` (a single `plaza` source holding the city, upcoming/active events, and one section per event with materials plus visibility flags, alongside the `show` action), re-reading local storage only on record changes while preserving reference identity for unchanged slices; deleted the legacy `api` bridge, data-tree page, and material types unused in pol (rich articles, Q&A).
- Shipped UI plugin `@pol-market/plaza/client`: props-only React components registered in `main` (key `plaza`) rendering CID images via `useFile`, matching V0.2's wall HTML character for character; computed "Happening now" and "Up next" client-side from the plugin's minute ticker, and mounted the "Choose featured events" sheet at `/plaza/pick` with `Esc` to close.

## 0.1.8 — 2026-11-20

- Migrated to `ctx.views` following the rename of pol's legacy slot service. Bundles built against older pol versions will no longer run on new pol releases and must upgrade to this version.

## 0.1.7 — 2026-11-20

- Scoped V0.2 carried-content reads from the city to events, archive items, recordings, and recording segments (`v02-ev/*`, `v02-arc/item`, `v02-tape/take`, `v02-tape/part`, zumind 0159), omitting transcripts.

## 0.1.6 — 2026-11-20

- Rendered recorded voice notes on Plaza as audio cards (play badge and file-derived duration) rather than displaying raw duration text from the record body, and passed link URLs through to the view.

## 0.1.5 — 2026-11-19

- Restored V0.2's original Workshop summary ("Materials left behind by events in this city, one section per event") so existing translations apply across Traditional Chinese and English instead of showing Simplified Chinese everywhere.
- Enabled default installation when shipped with pol (matching V0.2 built-in apps that do not set `default: false`), with city coordinators able to turn it off in Workshop.

## 0.1.4 — 2026-11-19

- Included carried V0.2 events and materials in the calendar and wall, reading the city's legacy records once.

## 0.1.3 — 2026-11-19

- Rendered Archive images and documents (`arc/file`) on the wall: images render by CID via `os.file`, documents show page 1 with page count, and links show preview card images and site names — excluding hidden, retracted, or private items under the same visibility rules as `readArchive` for links and notes.
- Formatted dates in each event's own timezone, and factored host start/end/cancel actions into "Happening now".
- Linked the "Residents" count to Embassy's resident directory (`/embassy/<city>/people`), shown only to coordinators who have access to that view (since pol has no V0.2 `/square`), and routed internal links through the shell.

## 0.1.2 — 2026-11-19

- Restored the V0.2 Plaza layout: top bar (back to desk, Plaza, city name, resident count), horizontal "Up next" strip, and an equal-height masonry wall below with one section per event linking items to Archive and "Open event" to Events, plus a "Select events" sheet (`plaza/pick`, one key per event) for curators and coordinators, rendered by pol-shipped views (`packages/ui`) fed from `feed.ts` via `ctx.slots.show`.
- Preserved pol's selection semantics: all events with materials appear when none are explicitly selected; hiding one event when none were selected selects the remaining ones; and an event featured by another curator cannot be hidden unilaterally.
- Removed the requirement that an event must have started to appear on the wall (matching V0.2: any event with materials gets a section; Archive currently provides links and notes).
- Preserved the fallback data page where views are not mounted.

## 0.1.1 — 2026-11-19

- Updated the desk tile to use this app's V0.2 icon and background color (declaring the icon name in manifest `icon`).

## 0.1.0

- Initial release: lists archived notes and links grouped by event (newest first); curators and coordinators can choose which events to feature, defaulting to all events with materials when none are selected.
