# Echo

## 0.1.27 — 2026-11-26

- Replace `slice.settled()` with `localReady(slice)` during local initialization so local reads and writes proceed normally even when the host is unreachable.

## 0.1.26 — 2026-11-25

- Overhaul Echo from the ground up: open to everyone by default (`pol.default: true`, removing the coordinator-only restriction) with tiered capabilities across guests/residents, event hosts (`hostsOf`), and city coordinators; residents can drop links right on event pages, hosts can configure tracking seeds (`echo/seed`), review pending candidates (`echo/judge`), and export recaps, and coordinators additionally view the citywide pulse table and manage search channel keys and quotas.
- Add three public state record types—`echo/seed`, `echo/mention` (embedding up to 8 point-in-time `snaps`, freezing the `T+7d` cross-section, and tracking momentum and dead links), and `echo/judge`—while unifying in-city live Q&A (`live/*`), audio transcripts (`tape/take`), archive items and discussions (`arc/*`), resident Garden essays (`site/page`), and Post receipts (`post/note`) into a single backlink graph.
- Replace the legacy polar "theater scatter plot" with an event-page aftermath bar (`events.echo`), a citywide pulse dashboard and sortable sparkline table (`/echo`), a single-event inverted-pyramid recap page (one-line takeaway, RSVP/check-in curve, in-city backlink pills, unified `T-7d..T+30d` timeline with peak drivers, evidence card stream, and peer `T+7d` percentile benchmarks), plus multi-channel search, dual-mode review, API key quota management, and static share-card drawers.

## 0.1.25 — 2026-11-24

- Split the monolithic `client/event.tsx` (1,191 lines) by section into `event.tsx` (shell and header), `event-theater.tsx` (theater scatter plot and sidebar), `event-panels.tsx` (metrics, timeline, venues, topics, voices, and peer comparison), and `event-keep.tsx` (saving to Archive, notes, and listening log) with no visual, export, or behavioral changes.

## 0.1.24 — 2026-11-24

- Connect the top bar to the shell factory slots `city.bar` and `city.line` (with `PageBar` fallback), remove the custom back-to-desk button and city badge, and update screen snapshots.

## 0.1.23 — 2026-11-24

- Clear Biome React rule exemptions (complete hook dependencies, remove array-index keys, and avoid defining nested components/hooks inside components) with no visual or behavioral changes.

## 0.1.22 — 2026-11-24

- Migrate `echo.ts` to the pure incremental fold unit `echoUnit` and `derive()`, adding `checkUnit()` order-independence unit tests.

## 0.1.21 — 2026-11-24

- Drive refreshes in `echo.ts` via `ctx.projections.register(sliceUnit(...))` and `ctx.city.source`, removing wildcard `ctx.store.watch({})`.

## 0.1.20 — 2026-11-24

- Import locale helpers, dictionaries, and permission copy from `@pol/locale`; no behavioral changes.

## 0.1.19 — 2026-11-22

- Switch client plugin tests to `framed` from the new `@pol/page-testing` package (previously `@pol/ui-layout/testing`) and add it to `devDependencies`; test-only change.

## 0.1.18 — 2026-11-22

- Import sigil graphic helpers from the contract package `@pol/contract/view` (previously `@pol/device/view` in the device kernel); no behavioral changes.

## 0.1.17 — 2026-11-22

- Declare previously implicit direct dependencies in `package.json`: `@pol/device`, `@pol/ui`, `@pol/ui-kit`, `cordis`, and `react`. Manifest-only change; installed packages remain identical (previously pulled in transitively).
- Declaring `react` enables Biome's React rules for this package, surfacing 14 existing violations (incomplete/extra effect dependencies or array-index keys). Keep those rules disabled for this package in `biome.json` temporarily (matching prior behavior) and remove overrides one by one as each is fixed.

## 0.1.16 — 2026-11-22

- Pause 200 ms (`pause` on the clock) between consecutive re-reads when city records arrive in batches while a read is already in flight, keeping click interactions responsive.

## 0.1.15 — 2026-11-21

- Import `@pol/ui-kit/kiln.css` directly in the page for Workshop-designed `.btn` and `.field` input styles (previously loaded globally via `kiln.css` in `apps/web`).

## 0.1.14 — 2026-11-21

- Declare Echo's own record types (`src/types.ts`, zumind 0168).

## 0.1.13 — 2026-11-20

- Rewrite in `dsh` React style: the model layer exposes `model.echo` (`src/model.ts`) with a `echo` source (city, coordinator status, started events, per-event theater and stats, plans and notes, Archive channels, and covers) and a `pref` source (wall vs. table view), preserving object references for unchanged slices and reading local storage only (`ctx.city.settled()`). Actions operate by event ref—category, notes, archive save, and tracking plan—while actions requiring a city Echo service continue reporting why they are unavailable. Remove the `definePage` data page and legacy view `api`.
- Client plugin `@pol-market/echo/client` (`src/client/`): register the main page on `main` (key `echo`) and the event-page card in `events.echo`; components receive props only, producing HTML identical to the legacy view across all screens (`test/screens/`). Convert all four modals (Start tracking, Review, Share card, Settings) to `Sheet` from the UI kit; render share cards and listen for review keyboard shortcuts inside the plugin's `apply`.

## 0.1.12 — 2026-11-20

- Stop re-validating the required `text` field on AI responses since the device kernel already verifies it; no behavioral changes.

## 0.1.11 — 2026-11-20

- Switch to `ctx.views` after Pol's legacy slot service was renamed to `views`. Bundles built against older Pol versions no longer run on new Pol and must upgrade to this release.

## 0.1.10 — 2026-11-20

- Query only event records and archive item projections (`v02-ev/*` and `v02-arc/item`, zumind 0159) from V0.2 migrated content, instead of also pulling full recording transcripts.

## 0.1.9 — 2026-11-20

- Localize app error messages into the viewer's language, replacing developer-facing English strings that exposed raw record types with translated product copy across all locales.

## 0.1.8 — 2026-11-20

- Add `"for": ["coordinator"]` to the manifest so Desk tiles and Workshop cards are restricted to coordinators just like V0.2, replacing hardcoded checks in the shell and Workshop.

## 0.1.7 — 2026-11-19

- Restore the original V0.2 Workshop description ("Track event check-ins, web mentions, and engagement; coordinators only") with translations in every supported locale (previously hardcoded in Simplified Chinese even on Traditional Chinese and English pages).

## 0.1.6 — 2026-11-19

- Events imported from Social Layer and signed by the city host appear on the calendar without separate curation approval, and duplicate legacy V0.2 entries for the same event are no longer shown side by side.

## 0.1.5 — 2026-11-19

- Include legacy V0.2 calendar events in Echo, counting RSVPs with the V0.2 rules.

## 0.1.4 — 2026-11-19

- Restore the "Echo" card on event pages via view `echo.event` (mounted in `events.echo`), rendered as in V0.2 only after an event ends and only for coordinators of this city: a mini theater, mentions and engagement ("Web mentions not tracked" if never scanned), check-in count or date, and pending review count, linking to the event in Echo and sharing the same API as the Echo page.

## 0.1.3 — 2026-11-19

- Distinguish QR-scan vs. manual check-ins by reading shared event check-in records (`checkedIn`: signed by listed hosts, excluding revocations), counting `how: "scan"` as scanned.
- Compute day offsets in the event's own time zone (client-side, matching V0.2 `lib/echo.js`); read event time zone, visibility (excluding link-only events), start/end times, and cancellations from shared event records.
- Render covers by CID via `os.file`, supporting either an image file attached directly to the event or an Archive image (`arc/file`) referenced by `cover`.
- Generate web search queries via the city's optional AI service (`svc.ai`), matching V0.2 `server/echo.py` for prompts, event metadata (title, month, venue, speakers, keywords, description), and parsed queries; show this control only when web search is available (requires the Echo service).
- Off-city Echo operations (start/stop tracking, judge, add link, settings) still require a city Echo service and explain why when unavailable. Delegate internal links to the shell.

## 0.1.2 — 2026-11-19

- Restore the V0.2 Echo UI: a wall of mini theaters (or table) across all events, a single-event full theater, summary line, key metrics, daily mentions, peer comparison, archive action, and overlay sheets for "Start tracking", "Review", "Share card", and "Settings". Rendered by the Pol-bundled view (`packages/ui`) while the app manages records in `echo.ts` and passes in-memory state via `ctx.slots.show`.
- Match V0.2 check-in count, check-in rate, and walk-in formulas: count only pre-start RSVPs as registered, count only host-signed check-ins once per person, and bucket days in the viewer's time zone (while Pol events lacked explicit time zones).
- Store categories (`echo/cat`) and tracking plans (`echo/plan`) as coordinator-signed city records (honoring only incumbent coordinators), while keeping view preferences and notes local; "Save to Archive" posts links to the event's Archive channel (`arc/item`), and choosing "Hide" additionally signs `arc/hide`.
- Off-city tracking (social platforms, web search, AI judging) requires a city Echo service not yet present in Pol: "Start tracking" saves the plan first and then explains that the service is unavailable, as do query generation, link submission, review, stop, and settings updates.
- Environments without custom views (test devices, alternative shells) keep rendering the fallback data page.

## 0.1.1 — 2026-11-19

- Update the Desk tile to use this app's V0.2 artwork and background color (setting the image name in manifest `icon`).

## 0.1.0

- Initial release: let coordinators inspect event RSVPs, check-ins, attendance rates, archive item counts, and attendee lists, pending city service support for external reach tracking.
