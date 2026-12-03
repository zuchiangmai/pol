# Events

## 0.1.47 — 2026-11-26

- Switched pre-write readiness checks from `slice.settled()` to local `localReady(slice)` so unresponsive hosts no longer block creating, editing, or registering for events.

## 0.1.46 — 2026-11-26

- Removed the "Not affiliated with any city" option from "City" on new and duplicated event forms (per maintainer decision on 2026-11-26): that choice was never persisted and events were still written to the current city and queued for curation even though the UI displayed "No city affiliation". "City" now always displays the current city's name; hosts who want an event off the city calendar and out of curation use "Unlisted · Link only" under "Visibility", and non-residents creating events are locked to "Unlisted · Link only". Removed the unread `polis` form field alongside the unused city dropdown and `NO_CITY` in `form.tsx`, and omitted the city row on the edit page before the current city is loaded.

## 0.1.45 — 2026-11-26

- Unified the event title input limit (on create, copy, and edit forms) with the save-time `TITLE_MAX` cap (80 characters); previously the input accepted 120 characters and silently truncated to 80 on save.

## 0.1.44 — 2026-11-26

- Removed legacy `.v02` class dependencies across all portal sheets (invites, QR scanner, map, cover picker, style picker, person picker, commemorative stamps, speakers, and tickets), adding self-contained `.ev-sheet` styles as well as stamp and badge (`.stamp*`, `.badge*`) styles.

## 0.1.43 — 2026-11-25

- Disabled Live session features by default: the public event page shows "Enter Live" and Live replay to everyone — and the edit page shows pre-event "Ideas" — only when a host explicitly enables "Enable Live" in event options (create, edit, Manage · Registration, or Manage · Live).

## 0.1.42 — 2026-11-25

- Updated `fold.ts` and `units.ts` to honor curation `ev/trash` deletion and restoration for legacy migrated events (`archived`).
- Refactored the Manage "Hosts" card (`hosts.tsx`): removed redundant curation-removal hint copy on the primary host row, fixed stray list bullet indentation, and moved "Add host" to the right end of the card header row.

## 0.1.41 — 2026-11-25

- Redesigned the create and duplicate event pages (`/events/new`, `/events/new/copy/<event>`): desktop uses a two-column "left form + right sticky live poster studio" layout, while narrow viewports collapse the poster into a top 16:9 header.
- Eliminated 4 redundant modal sheets on the creation flow: inline location input with lightweight focus suggestions (preserving city space conflict warnings without a separate space-picker modal), a dedicated meeting-link row that automatically extracts URLs pasted from multi-line calendar invites, auto-growing inline description textarea, and direct file picker invocation for covers with 8 background colors and 6 patterns switchable right below the poster (removing unused `cover-new` and `style-new` sheets).
- Added a live duration badge, all-day toggle, device-local default timezone, and recurring series creation (daily / weekly, 2–12 occurrences, click-to-skip individual dates sharing `series`) in the schedule section; added one-click common tag chips, a flat `0..N` agenda builder, inline co-host search/add/remove, curator creation on behalf of a primary host, and a bottom publish section pairing city affiliation and visibility with live consequence descriptions.

## 0.1.40 — 2026-11-25

- Removed the "Record" button from public event pages, keeping recording controls exclusively in the host management console ("Live now" and post-event Overview); expanded "Enter Live" to span the full row on the day of the event.

## 0.1.39 — 2026-11-25

- Split "Live now" into its own dedicated tab on the event management page (`manage/live.tsx`): opening Manage on the day of an event defaults to "Live now" (check-in stats and entry, session materials card, Enter Live and recording controls, recent check-ins) while keeping the "Overview" tab intact; embedded the session materials card in pre- and post-event Overview for adding slides and photos in place.
- Carried `from=manage` when entering Check-in or Edit from the management page so the top-left back button and `Esc` return directly to Manage; promoted "Materials" right below the Live entry during active events on the public page, and promoted Live replay, Materials, and Echo above the description once an event ends.

## 0.1.38 — 2026-11-25

- Wired the shell `city.switcher` app switcher into the top-left of the top bar (retaining the back button as a shell-less fallback), cleanly separating in-app back navigation on detail pages from site-wide app switching.

## 0.1.37 — 2026-11-25

- Folded saved venues (`ev/places`) alongside spaces in `eventsUnit`.

## 0.1.36 — 2026-11-25

- Connected the location field on create and edit forms to the city space directory with real-time slot occupancy hints, writing the optional `space` key and validating time-slot conflicts on save.

## 0.1.35 — 2026-11-24

- Resolved all Biome React rule suppressions (completed hook dependency arrays, removed array-index keys, eliminated nested component/hook definitions); UI and behavior unchanged.

## 0.1.34 — 2026-11-24

- Switched tie-breaking in `fold.ts` when `at` timestamps are equal to byte-wise binary CID ordering via `compareCid`.

## 0.1.33 — 2026-11-24

- Imported `shortName` on the client directly from `@pol/contract/names` instead of re-exporting through `@pol/ui`.

## 0.1.32 — 2026-11-24

- Migrated `api.ts` to the pure incremental fold unit `eventsUnit` and `derive()`, adding `checkUnit()` order-independence unit tests.

## 0.1.31 — 2026-11-24

- Replaced legacy `as unknown` casts in `api.ts` with explicit record field narrowing.

## 0.1.30 — 2026-11-24

- Driven refreshes in `api.ts` via `ctx.projections.register(sliceUnit(...))` and `ctx.city.source`, removing wildcard `ctx.store.watch({})`.

## 0.1.29 — 2026-11-24

- Switched to importing the `NameService` type from `@pol/names` or device module tables from `@pol/bundle-device/modules`; behavior unchanged.

## 0.1.28 — 2026-11-24

- Switched language, dictionary, and permission copy imports to `@pol/locale`; behavior unchanged.

## 0.1.27 — 2026-11-24

- Switched QR viewfinder imports to `@pol/qr`; behavior unchanged.

## 0.1.26 — 2026-11-22

- Switched UI plugin tests to `framed` from the new `@pol/page-testing` package (replacing `@pol/ui-layout/testing`), added to `devDependencies`; test-only change.

## 0.1.25 — 2026-11-22

- Declared previously implicit direct dependencies in `package.json`: `@pol/device`, `@pol/ui`, `@pol/ui-kit`, `@pol/ui-theme`, `@pol/zu`, `cordis`, `lucide-react`, and `react` (manifest-only cleanup; resolved packages unchanged).
- Temporarily disabled Biome's auto-enabled React rules for this package in `biome.json` (34 pre-existing hook dependency and index-key findings) so they can be fixed and re-enabled incrementally.

## 0.1.24 — 2026-11-22

- Throttled consecutive local re-reads by 200 ms (via clock `pause`) when city records stream in batches during an active read so UI clicks stay responsive.

## 0.1.23 — 2026-11-21

- Imported `@pol/ui-kit/kiln.css` directly on pages rendering Workshop-designed `.btn` and `.field` controls (previously global in `apps/web`'s `kiln.css`).
- Switched management components to import `@pol/ui-theme/tokens.css` (the UI kit no longer carries its own copy of design tokens).

## 0.1.21 — 2026-11-21

- Imported the QR viewfinder from `@pol/ui/qr` and V0.2-shaped record helpers `OsRecord` and `osRecord` from `@pol/app-kit` (replacing `@pol/app-kit/views/record`); import-only change.

## 0.1.20 — 2026-11-21

- Declared package record types in `src/types.ts` (zumind 0168).

## 0.1.19 — 2026-11-21

- Removed the two Hackathon extension slots `events.hack` and `events.prep` (declarations in `src/client/index.ts`, `EventsPlaces` and slot map entries in `src/model.ts`, and two test references) after Hackathon was retired on 2026-11-21 (zumind 0167); the event page never rendered those slots so UI output is unchanged, and updated comments on "More" accordingly.

## 0.1.18 — 2026-11-21

- Updated person-picker comments to note that pol has no Friends app (retired per maintainer decision on 2026-11-21, zumind 0167) instead of saying "not yet"; comment-only change.

## 0.1.17 — 2026-11-21

- Removed `mustMe()`: creating events, registering, canceling registration, editing hosts, and importing from Social Layer no longer pre-block with "No identity" and instead write directly so the record store prompts the user to create an identity or sign in before rejecting with `auth` (rule 12 in `docs/frontend-standards.md`, per maintainer decision on 2026-11-20: "ask only when needed"). Tickets sign without writing to the store and therefore keep prompting "Please sign in first". Added `test/visitor.test.ts`.

## 0.1.16 — 2026-11-21

- Rewrote in the dsh style: the object layer exposes `EventsModel` (`src/model.ts`: a single source holding events, city state, local preferences, and seen curation/registration outcomes, plus actions), re-reading only local storage on record changes without re-polling the host for city state while preserving reference identity for unchanged slices; desk tile counts and unread dots are driven by the model's `tile` source. Deleted the `definePage` data-tree page.
- Shipped UI plugin `@pol-market/events/client` (`src/client/`): registered in `main` (key `events`), preserving the nine extension slots (`events.live`, `.echo`, `.says`, `.materials`, `.curate`, `.out`, `.new`, `.hack`, `.prep`) and their props typed in `src/model.ts`, replacing V0.2 raw-HTML sheets and QR codes with `@pol/ui-kit` `Sheet` and `Qr`, and isolating name resolution, minute ticker, clipboard, image picking/resizing, camera viewfinder, public city URL, browser Back, and `Esc` handling inside plugin `apply`. Rendered HTML matches pre-migration output character for character on every screen (except the upgraded QR component on the ticket sheet).
- Enabled standard registration and ticket display on cards for events carried over from V0.2 (zumind 0165).
- Pruned dead CSS rules no longer rendered on any screen (in-session dock bar, pinned today banner, flow steps, Encounter/Friends blocks, team toggles, etc.).

## 0.1.15 — 2026-11-20

- Enabled registration, cancellation, and ticket presentation on events carried over from V0.2, while keeping management restricted to the upgraded host in person (zumind 0165).

## 0.1.14 — 2026-11-20

- Passed `{ force: true }` when reading city state to resolve current hosts (`hostNow`) before registration, since `ctx.city.refresh()` no longer queries the host on every call and this step requires fresh host state.

## 0.1.13 — 2026-11-20

- Migrated to `ctx.views` following the rename of pol's legacy slot service. Bundles built against older pol versions will no longer run on new pol releases and must upgrade to this version.

## 0.1.12 — 2026-11-20

- Scoped V0.2 carried-content reads from the city exclusively to event records (`v02-ev/*`, zumind 0159), avoiding pulling archive items and recording transcripts alongside them.

## 0.1.11 — 2026-11-20

- Localized user-facing error messages across all supported languages, replacing developer-oriented English strings and raw record type names with product terminology.

## 0.1.10 — 2026-11-19

- Read events directly from local storage without blocking on host reconciliation first so cancellations and restorations appear immediately upon writing; moved host sync to the background while keeping initial read and `hostNow` host-first.

## 0.1.9 — 2026-11-19

- Enabled default installation when shipped with pol (matching V0.2 built-in apps that do not set `default: false`), with city coordinators able to turn it off in Workshop.

## 0.1.8 — 2026-11-19

- Attached historical alias identifiers (`also`) to each event — both the city's carried reference and its original V0.2 event ID — so old V0.2 URLs and links copied before host re-import continue to resolve to the event.
- Moved deduplication of "imported in V0.2 and re-imported by the city" into `@pol/app-kit`'s legacy archive reader instead of duplicating that logic here.

## 0.1.7 — 2026-11-19

- Attached each event's original V0.2 ID (`was`) so legacy links resolve to the migrated event.

## 0.1.6 — 2026-11-19

- Placed events pulled from Social Layer by the city host under active authorization (signed by the city itself) directly onto the calendar without separate review, deduplicating against legacy V0.2 copies of the same event.

## 0.1.5 — 2026-11-19

- Displayed legacy events preserved by the city on behalf of not-yet-upgraded hosts (`v02/as`) on the calendar when they were listed on the V0.2 calendar, preserving V0.2 registration counts while rejecting registration, cancellation, review, host edits, event edits, start/end/cancel, check-in, and tickets with "This event is from an earlier version and its host has not upgraded yet." Once the host upgrades and re-signs, their new record takes over with legacy registrations carried forward.

## 0.1.4 — 2026-11-19

- Implemented live cryptographic tickets: the attendee's phone signs an ephemeral `ev/ticket` (`mintTicket` from `@pol/app-kit/ticket` via `ctx.keys.sign`, never written to the store, broadcast, or prompting a modal; zumind 0142) rendered as a QR code rotating every 30 seconds; injected `keys` and added `ev/ticket` to grants.
- Implemented host QR check-in: `readTicket` verifies city, event, freshness (within 60 seconds), and signature (`ctx.store.verify`); `checkIn(…, { ticket })` re-verifies the signed payload before writing `ev/seen` (`how: "scan"`), flagging tickets older than a minute as `stale` (offering "Manual check-in" in the UI) and rejecting tickets for another event, city, person, or tampered payload.
- Kept clear "not yet available" explanations on badge credentials (`badge`), commemorative stamps, cross-city push, and Luma import.

## 0.1.3 — 2026-11-19

- Implemented real cover images: the view downscales selected images client-side (V0.2 `lib/image.js`) and hands bytes to the app, `ctx.files` stores them locally right away referenced by `coverFile`, and files upload alongside records when syncing to the city (allowing offline cover changes); posters, drawers, public pages, and edit forms render covers via `os.file` (`<Poster os cover>`), including on create and duplicate flows.
- Enabled "Or pick one from Archive": lists publicly visible Archive images attached to the event (excluding private, curator-hidden, or author/coordinator-retracted items) and copies the chosen image into local file storage referenced by the event.
- Wired link previews (`svc.link`), location autocomplete (`svc.geo`), and pulling events from Social Layer groups (`svc.sola` `pull` with provenance and single-import deduplication) through optional city services; when disabled on the city, `serves()` reports false, methods explain that the service is not enabled on this city, and forms fall back to local venues as in V0.2.
- Hid events deleted by curators or coordinators (`ev/trash`).
- Driven desk tile badges — pending registration approvals ("n awaiting approval") and unread curation outcome dots — continuously via `os.waiting` and `os.unread` from `events.tile` mounted in the shell overlay.
- Kept clear "not yet available" notices on tickets, badge credentials, commemorative stamps, cross-city push, and Luma.

## 0.1.2 — 2026-11-19

- Rendered the V0.2 Events UI (home, calendar, event detail, create/edit, manage, check-in) when the React layer is present, backed by pol-native logic via `ctx.slots.show("events", api)` typed against `@pol/app-kit/views/events`.
- Rewrote V0.2's event fold (`events()` from `lib/ev.js`) in strict TypeScript in `src/fold.ts` with identical output shape: registration, approval, capacity/expected headcount, direct additions, check-in, check-in undo, co-hosts, and curation review are all evaluated at read time against signer identity and current city roles.
- Added record types `ev/edit` (full-event edits by co-hosts), `ev/hosts` (host roster), and `ev/ok` (registration approval/rejection), extended `ev/seen` with `event`, `how`, and `undo`, added `ev/review` writing, updated manifest grants accordingly, and requested `ctx.data` for device-local preferences and seen curation outcomes.
- Preserved UI entry points for tickets, files/images, commemorative stamps (city AI), badge credentials, link cards, location autocomplete, external calendars, and cross-city push with clear notices that they are not yet implemented.

## 0.1.1 — 2026-11-19

- Updated the desk tile to use this app's V0.2 icon and background color (declaring the icon name in manifest `icon`).

## 0.1.0

- Initial release: residents can create, edit, and cancel events, register and cancel registration, and hosts can check attendees in; events created by non-officeholders start pending review, and only host-signed check-ins are displayed.
