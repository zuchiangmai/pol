# Archive

## 0.1.46 — 2026-11-27

- On the city space page's "Collections | Items" toggle: the English label for the city tab is now `"Events & collections"` (since it lists both events and collections), while the personal tab remains `"Collections"`; Chinese labels are unchanged.

## 0.1.45 — 2026-11-27

- Combined each item-count segment in the space page header into a single localized phrase (e.g. `"1 event · 1 collection · 10 items"` in English) instead of concatenating a noun label with a count (`{label} {n}`), which previously read `"Events 1 event"`; Chinese output and screen snapshots remain identical, and removed the concatenated `count` helper and standalone event-count string (`@pol/locale` 0.1.70).
- Replaced bare singular uses of "Collection" with a context-disambiguated singular key (destination dropdown subtitle in Add Items, collection kind label in search results, and mobile subtitle under a collection title), rendering `"Collection"` in English while tabs and section headings remain `"Collections"`. Replaced filter labels under "View" with a dedicated plural set (`kindsName` in `home.tsx`), rendering `"Recordings"`, `"Images"`, `"Files"`, `"Links"`, `"Text"`, and `"Summaries"` in English while per-item labels (`kindName`) remain singular.

## 0.1.44 — 2026-11-26

- Desktop drag-and-drop or paste anywhere on an event or collection page to add items (design spec 2): for users with permission to add to the current event or collection, dropping files, URLs, or text anywhere on the page—or pressing Ctrl/Cmd+V when focus is outside inputs, editable elements, and open sheets—opens the "Add items" sheet pre-targeted to the current page with the dropped or pasted content staged in the tray (including image previews). Dragging external files, URLs, or text over the page shows a dashed border overlay reading `"Drop files, or paste URLs and text"`. Ignores internal page drags (wall tiles, links, images) and stays inactive when a sheet or item overlay is already open, when the user cannot add to the page, on space or standalone item pages, and at mobile widths; drag/paste inside an already-open Add sheet works as before. Listeners attach in the client plugin's `apply` (`ArchiveFace.drops`) and clean up on page leave.

## 0.1.43 — 2026-11-26

- Top-bar layout and tab order (per 2026-11-26 preview review): on desktop space pages, moved `<City> | Mine` into the top-right bar with the city tab before `"Mine"`, followed by the primary `"Add items"` button and the shell's city badge. The home space page passes these via `actions` on `city.bar` (falling back to `PageBar` `actions` when `ui-city` is absent), while personal pages render them inside Archive's own top bar after the person's name. On mobile, `<City> | Mine` renders as a full-width segmented control directly beneath the top bar (city first, default unchanged) while `"Add items"` stays pinned at the bottom. Aligned the home top bar with the content column width and made Archive's top-bar right alignment self-contained without relying on `.grow` from other apps.
- Compacted page header and search: on desktop, renders a single row with the city or person sigil, name, and counts on the left and a ~360px search box on the right (preceded by `"Your Garden"` / `"Garden"` on profile pages); on mobile, places a full-width search bar below the header, removing the old combined `"Mine | <City>"` + full-row search block. Typing a query swaps the body below the persistent header to search results.
- Removed `"Send to publishing desk"` across the item page, bottom selection bar on event/collection/space pages, `publishHref` in `block.tsx`, `publish` in `SelectBar`, tests, and Archive locale strings (`@pol/locale` 0.1.68), leaving `market/post` untouched.
- Missing-image tile fallback: when an image blob is unavailable on both the device and the city host (e.g. unmigrated V0.2 images where `useFile` never resolves) or fails to decode (`onError`), `Pic` now renders an image icon plus the item title on wall tiles and space-row thumbnails (file tiles show their filename; the item detail view shows the image icon) instead of an empty gray box.
- Fixed `"Your Garden"` / `"Garden"` links to navigate to `/@<DID>` instead of the legacy V0.2 16-character DID prefix URL that triggered `"Garden not found"`, pairing with `@pol-market/garden` 0.1.45 resolving `/@<DID>` to that user's garden or the Garden home page.
- Item `"Event"` attribution (`fold.ts`): if an item is explicitly disconnected (`off` in `arc/connect`) from the originating `event` recorded on the item itself, that event is no longer shown as its originating event unless reconnected; subsequently connected events continue to list after it.
- Stepping through previous/next items in the desktop item overlay (and on mobile item pages) now uses `replace` navigation (`ArchiveFace.replace`) so closing returns to the wall in one step without re-opening the item on browser Back; closing or going back from a directly opened shared item URL replaces that history entry with the wall.
- Focuses the item overlay on open and restores focus to the originating wall tile on close (applying focus after `ui-layout`'s `frame.tsx` page focus pass without affecting other pages).
- Opening `/archive/c/<collection>/b/<block>` directly on desktop waits for container width measurement so the item mounts once directly inside the overlay instead of mounting as a page first and re-mounting in the overlay (which opened blobs twice). Crossing the 700px breakpoint seamlessly swaps between page and overlay while preserving unsent draft comments per item (`ArchiveFace.unsaid`) and flushing pending inline title/description edits just like field blur.
- Removed `props as never` in `test/screens/draw.tsx` in favor of full `ArchiveProps` typing; added `person-wide` and `event-no-files` screen snapshots and updated home snapshots to reflect fallback top-bar rendering.

## 0.1.42 — 2026-11-26

- Enabled PDF and PPTX uploads across all city collections (previously restricted to events): any event or collection belonging to a city accepts files from users permitted to add to it—city residents for collections (since blobs are stored by the city's file service), plus hosts, co-hosts, RSVPs, and checked-in attendees for events—while cityless personal collections continue to accept images only. Updated the Add Items sheet hint for non-file collections from `"Only events accept PDF and PPTX"` to `"Files cannot be added to this collection"`.

## 0.1.41 — 2026-11-26

- Multi-select and batch `"Add to…"` (design spec 5): added `"Select"` to event pages, collection pages, and the `"Items"` view on space pages whenever wall items exist and the user can either add to the current page or has writable destinations (`dests` non-empty; space pages check `dests` next to `"New collection"`). Clicking tiles toggles selection, Shift-clicking on desktop selects the contiguous wall range, and `"Select"` switches to `"Select all"` (selecting every item matching the active `"View"` filter). Switching to `"Collections"` or typing in search exits selection mode.
- Replaced the custom selection bar with UI-kit's sticky floating batch action bar at the bottom of the scroll container: `"n selected"`, primary `"Add to…"` (when destinations exist), `"Make poster"` and `"Generate summary"` (on writable event/collection pages under existing eligibility rules), `"Send to publishing desk"`, and `"Cancel"` (no batch delete). Launching any batch action exits selection mode.
- Unified single-item and multi-item `"Add to…"` into one sheet (`add-to.tsx`, also opened from the item detail page): shows a preview header (thumbnail + title for one item, up to three thumbnails + `"n items"` for multiple), search input, and three destination groups—`"My collections"`, `"Events"` (ordered by `dests`), and `"<City> collections"`—each rendering title, secondary metadata (item count and owner for collections, local event date for events), and a `role="checkbox"` button (`checked` when all selected items belong, `aria-checked="mixed"` when partial, unchecked when none), followed by `"Or create collection"` / `"Create & add"` and `"Done"`. Checking adds missing items; unchecking removes whichever items the user has permission to disconnect (adder, collection owner, event host, or coordinator on coordinator-only collections), leaving the row mixed if others remain; rows where all items are locked to their originating event stay checked and disabled. Renders as a keyboard-navigable centered dialog on desktop (initial focus in search, arrow keys + Space/Enter) and a bottom `Sheet` on mobile.
- Removed legacy selection bar styles (`.ar-selbar`, `.ar-selgo`, `.ar-selno`), the old single-item `"Add to…"` sheet (`Connect` in `sheets.tsx` now handles `"Collect into…"` only) and `.ar-conn-new`/`.ar-kind`/`.ar .btn.on` styles, splitting selection state, Shift-range logic, and tri-state destinations into `lib/pick.ts`, `select.tsx`, and `add-to.tsx`.

## 0.1.40 — 2026-11-26

- Redesigned the home page into a unified Space page (design spec 1) with `"Mine | <City>"` tabs sharing one layout over two scopes—city events/collections/items vs. personal collections and shared items (#515, all public). Defaults to the city tab on first visit and remembers the last active tab locally in `arc/pref` (`ArchivePref.space`, working offline), falling back to the city tab when signed out and hiding the tab bar when there is no unlocked identity or city context.
- Top-to-bottom layout: search input (searching personal collection items when on `"Mine"`), space header (city or person sigil, name, `"n events · n collections · n items"`, plus `"Your Garden"` / `"Garden"` on profile headers), `"Collections | Items"` toggle alongside `"New collection"`, and the active view below (preserving `"Collections | Items"` and `"View"` filter state while navigating into items and back).
- `"Collections"` view: flat list of events and collections sorted by most recent update (latest visible item added for events, collection update time for collections) without month grouping. Desktop renders two-column cards: a 270px left column with local event date (large day, month, weekday) or collection owner, title, `"n items · updated … ago"`, and write-access label, paired with up to five latest item thumbnails on the right (four below text on mobile, badging overflow as `"+N"` on the last tile). Entire row links to the page, ending with `"N more events have no items yet"` on the city tab; reused for the `"Events & collections"` section below coordinator-only collection walls.
- `"Items"` view: full wall of all items in scope sorted newest-first with `"View"` kind filters matching event/collection pages (left rail on desktop, horizontal scroll strip on mobile); the city wall also surfaces uncollected city items that were previously unreachable.
- Unified user profile pages (`/archive/u/<did>`) onto the same Space page: other users' pages show their collections, shared items, and `"Garden"` without top tabs, while the user's own profile mirrors the `"Mine"` tab (with `"Your Garden"` and city switch back to home).
- Removed month grouping (`byMonth` in `lib/shelf.ts`, `monthLabel` in `lib/ev.ts`), legacy shelf rows and inventory tiles (`ShelfRow`, `Tile`, `Inventory`, `inventory`, `pickStrip`), standalone profile grid/tabs (`person.tsx`, `Head` in `parts.tsx`, `AudioCell` in `block.tsx`), `ArchivePref.person` (tolerating stored legacy values), and their unused CSS.

## 0.1.39 — 2026-11-26

- Redesigned the item detail view (design spec 3): opening an item from an event or collection on desktop mounts a modal dialog overlay over the dimmed, stationary wall—restoring scroll position and tile focus on close—with full-height media on the left and a 372px inspector column on the right topped by the parent page link, `"n / N"`, previous/next (following visual wall order rather than raw insertion order, without accent-button styling on Previous), and close (`←`/`→` and `Esc` supported). Direct item URLs and mobile viewports render the same two-column view as a full page.
- Kept media-intrinsic controls on the content pane (audio player, `"Open <site>"`, `"Download"`), grouped `"Add to…"`, `"Generate summary"`, and `"Send to publishing desk"` in the right column alongside a `"…"` overflow menu housing `"Public / Hidden / Unlisted / Delete…"` (check-marking the current visibility and hiding the menu when the user has no permitted actions), and removed the standalone visibility row.
- Modeled event origin as an item attribute (decision 0174): added `event` to `ArcBlock` from the item's own record (carrying migrated V0.2 event links forward without changing record schemas), added an `"Events"` metadata row between sharer and timestamp listing the originating event first followed by connected events (each with link and local event date, omitted when none), and narrowed `"In events & collections"` to `"Collections"` (`"Not in any collection"` when empty).
- Flattened `"Based on N items"` and recording `"Translations · …"` inline instead of behind disclosure toggles, removing collapse state/styles and `Bold` in `parts.tsx`.

## 0.1.38 — 2026-11-26

- Switched write actions from `slice.settled()` to `localReady(slice)` so pending initial host sync never blocks local writes.

## 0.1.37 — 2026-11-26

- Redesigned event and collection pages as a unified Are.na-style grid wall (5 columns on desktop, 2 on mobile) instead of per-type sections: recordings and summaries span two columns by one row at the start (full-session recordings, summaries, then other recordings), followed by remaining items newest-first. Tiles render by kind—full-bleed images, preview + domain + title for links (text-only when imageless), dark cover + `"PDF · 12 pages"` for files, faded sheet for text (badged `"Summary"` for summaries), and play icon + waveform + duration for recordings—with title (except plain text) and `"sharer · time ago"` underneath, preserving unlisted locks, hidden badges, unsent indicators, and selection circles.
- Updated event/collection headers: desktop shows `"<City or owner> / Title"` with action buttons on top and three metadata columns below—`"Info"` (description capped at four lines with full text on the event page, inline date + time + venue for events, write policy + creator + count for collections), `"Collected in"`, and `"View"` (all or per-kind filter with counts); mobile stacks title, single-line facts, description, actions, and a horizontally scrollable `"View"` strip.
- Removed per-type section rendering (`sections.tsx` retains only `"Events & collections"` and file-type helpers), `sectionsOf` in `lib/shelf.ts`, `DateTile` in `parts.tsx`, and unused styles.

## 0.1.36 — 2026-11-26

- Tightened the `src/index.ts` plugin entry export allowlist and moved record definitions to `./records` for tests.

## 0.1.35 — 2026-11-26

- Removed legacy `.v02` class dependencies from all portal sheets (new collection, add to / collect into, delete confirmation, summary, and poster) in favor of self-contained `.ar-sheet` styles.

## 0.1.34 — 2026-11-25

- Added `"Send to publishing desk"` to both single-item detail pages and the event/collection multi-select bar, forwarding selected archive `ref`s and event context directly into the Post draft desk.

## 0.1.33 — 2026-11-25

- Kept `"Add items"` persistently visible inside the `"Materials"` slot (`events.materials`) on event detail and management pages, opening `AddSheet` in `locked` mode in place and refreshing inline on completion instead of navigating away to an empty Archive channel page; added management card styling (`variant="manage"`) and offline unsent badges.
- Granted co-hosts (`ev/hosts`) and checked-in attendees upload permissions for event items as well as PDF and PPTX files.

## 0.1.32 — 2026-11-24

- Wired top bars uniformly to shell factory slots `city.bar` and `city.line` (with `PageBar` fallback), removing custom desk-back buttons and city badges and updating screen snapshots.

## 0.1.31 — 2026-11-24

- Resolved all Biome React lint exemptions (completing hook dependency arrays, replacing array-index keys, and hoisting nested component/hook definitions) with no UI or behavior changes.

## 0.1.30 — 2026-11-24

- Added pure projection unit `archiveUnit` (`src/units.ts`), folding `arc/*`, `ev/*`, `tape/*`, and V0.2 records via `ctx.projections.register` + `derive`, removing manual reloads, `readV02` / `readCalendar` queries, and re-entrancy locks; added `checkUnit` tests.

## 0.1.29 — 2026-11-24

- Updated `fold.ts` to break equal-`at` ties via bytewise binary CID comparison (`compareCid`).

## 0.1.28 — 2026-11-24

- Removed remaining `as never` casts in client `deck.ts` and `parts.tsx`.

## 0.1.27 — 2026-11-24

- Replaced legacy `as unknown` casts in client `index`, `deck`, and `poster` with explicit types and narrowing.

## 0.1.26 — 2026-11-24

- Switched `archive.ts` refreshes to `ctx.projections.register(sliceUnit(...))` and `ctx.city.source`, removing wildcard `ctx.store.watch({})`.

## 0.1.25 — 2026-11-24

- Imported `NameService` types from `@pol/names` and the device module map from `@pol/bundle-device/modules`; no behavior change.

## 0.1.24 — 2026-11-24

- Imported language, dictionary, and permission copy from `@pol/locale`; no behavior change.

## 0.1.23 — 2026-11-24

- Imported `shortName` from `@pol/contract/names` instead of referencing device kernel internals; no behavior change.

## 0.1.22 — 2026-11-22

- Switched UI plugin tests to `framed` from `@pol/page-testing` (replacing `@pol/ui-layout/testing`) in `devDependencies`; test-only change.

## 0.1.21 — 2026-11-22

- Declared previously implicit direct dependencies in `package.json`: `@pol/device`, `@pol/ui`, `@pol/ui-kit`, `@pol/zu`, `cordis`, `lucide-react`, `pdfjs-dist`, `pptxtojson`, and `react` (no lockfile resolution changes).
- Temporarily suppressed the 47 newly activated Biome React lint diagnostics in `biome.json` triggered by declaring `react` so rules can be enabled incrementally as each violation is fixed.

## 0.1.20 — 2026-11-22

- Scoped file-change reloads strictly to pending local blobs not yet uploaded to the city so fetched recording transcripts and files belonging to other apps no longer trigger full Archive reloads.

## 0.1.19 — 2026-11-22

- Reduced reload work on mid-range phones: unchanged recordings reuse their previous folded object by record and resolved file CIDs instead of re-diffing transcripts line by line, transcripts yield between reads so taps stay responsive, and bursts of incoming city records throttle reloads to 200ms intervals.

## 0.1.18 — 2026-11-21

- Updated screen snapshots for the new `Unsent` city signpost badge (`@pol/ui-kit`) preceding `"Unsent"` / `"Sending"` indicators.

## 0.1.17 — 2026-11-21

- Switched recording ingestion to single `tape/take` records carrying segments, markers, and speaker names inline while reading transcripts and subtitle translations by CID via `ctx.files.read` (caching resolved blobs by CID and retrying missing ones later); stopped reading `tape/part`, `tape/text`, and `tape/mark`.

## 0.1.16 — 2026-11-21

- Renamed the `"Yard"` app to `"Garden"` across UI copy, descriptions, and comments.

## 0.1.15 — 2026-11-21

- Imported `@pol/ui-kit/kiln.css` directly for Workshop `.btn` and `.field` control styling (previously provided globally by `apps/web/kiln.css`).

## 0.1.14 — 2026-11-21

- Declared package record schemas in `src/types.ts` (zumind 0168).

## 0.1.13 — 2026-11-20

- Rewrote Archive in dsh-style React (P4 batch 3): headless model (`src/model.ts`, `src/archive.ts`) exposing reactive sources `archive` (folded channels, blocks, connections, comments, and recordings annotated with per-user `may` permissions, writable `dests`, and active city `ai` availability) and `pref` (device view preferences) plus actions; record-driven reloads read strictly from local state (`ctx.city.settled()`) while preserving structural sharing for unchanged slices. Removed `definePage` data-tree pages and the legacy view `api`.
- Added `./client` UI plugin (`src/client/`): props-only `.tsx` components registered into `main` plus the `events.materials` slot on event pages; converted all five HTML-string sheets (new collection, add to / collect into, delete confirmation, summary, poster) to UI-kit `Sheet`; moved file reading, image downscaling, PDF/PPTX parsing, blob URLs, PNG export, keyboard shortcuts, and history back handling into `apply`. Verified HTML parity against pre-migration screen snapshots (`test/screens/`) and sheet copy/button assertions.
- Pruned dead CSS rules for deck page-editing, slide-by-slide reading, Q&A, manual transcript/translation patching, chapters, and removed item kinds, updating stale filename references.

## 0.1.12 — 2026-11-20

- Switched city service calls in `servicesOf` to read typed `ctx` lazily instead of taking a string-keyed bridge lookup function, using `text` and `cut` directly without `ValueMap[]` conversions; no behavior change.

## 0.1.11 — 2026-11-20

- Migrated to `ctx.views` following Pol's slot service rename (packages built against older Pol versions require this update).

## 0.1.10 — 2026-11-20

- Read migrated V0.2 city records by per-domain record classes (`v02-arc/*`, `v02-tape/*`, `v02-ev/*`, zumind 0159), excluding cards and notices.

## 0.1.9 — 2026-11-20

- Localized user-facing error messages into product language across all supported locales instead of exposing English developer strings or raw record type names.

## 0.1.8 — 2026-11-20

- Formatted event timestamps in each event's own declared timezone (falling back to the device timezone only when unset) and handled unrecognized timezone identifiers gracefully without throwing.

## 0.1.7 — 2026-11-19

- Restored the V0.2 Workshop description (`"Collect and organize materials to form the city's shared memory"`) with translations across all supported locales, and enabled default installation when bundled with Pol (coordinators can disable it in Workshop).

## 0.1.6 — 2026-11-19

- Rendered recorder notes archived into Archive (`tape-<recording-key>`) as playable recordings with transcripts, markers, and translated subtitles (honoring only the recorder's segments, markers, and transcripts); legacy V0.2 recordings render identically as read-only.
- Displayed legacy V0.2 images and files (`v02/as` on `arc/file`) read-only alongside native items, yielding once re-signed by their author.

## 0.1.5 — 2026-11-19

- Displayed legacy V0.2 items and comments (`v02/as`) alongside native items (read-only for edits, hiding, deletion, and sharer changes, while allowing new comments that follow the item once its author upgrades and re-signs); treated legacy V0.2 events as city event channels.

## 0.1.4 — 2026-11-19

- Restored the `"Materials"` card on event pages via view `archive.materials` in slot `events.materials`, showing up to six public, listed thumbnails plus `"All n"` (or `"Add items"` for permitted contributors when empty, hidden otherwise), sharing Archive's reactive `api`.

## 0.1.3 — 2026-11-19

- Enabled image, PDF, and PPTX uploads: selected files downscale client-side (`v02/lib/image.js`) and save locally via `ctx.files` first, recording both `cid` and `blob` reference on `arc/file` for host ingestion; rendered immediately from local storage via `os.file` (`pic.tsx`, `useFile`) with an `"Unsent"` badge until synced, and served local download URLs for PDFs and PPTX files by CID.
- Wired link preview cards to the city `link` service (`svc.link` `card`) for title, summary, and site name (omitting remote preview images since no image proxy fetches them).
- Wired the design assistant to the city `ai` service (`svc.ai` `chat`), porting poster, summary, and AI-curation prompts/validation from V0.2's `server/ai.py` (omitting V0.2's vision pre-pass `AI_LOOK` since Pol `ai` is text-only); available to city residents when enabled on the host, showing `"Not yet enabled in this city…"` otherwise, without needing `os.detach`.
- Wired speech-to-text helper calls to the city `stt` service (`start` then `get` polled by the UI; awaiting native recording records in Pol).
- Declared all three city services under `inject.optional` so disabled services cleanly hide their respective buttons.

## 0.1.2 — 2026-11-19

- Mounted the V0.2 Archive UI (`packages/ui/src/views/archive/`) on view-capable clients: monthly event/collection shelf, search, per-type event/collection sections, item detail, profile page, and sheets for adding items, creating collections, connecting/collecting, delete confirmation, summaries, and posters—backed by `src/api.ts` and `src/fold.ts` computing add/hide/delete/sharer permissions from active city roles and record signers.
- Added record schemas `arc/file` (images/files), `arc/mark` (public, hidden, deleted, unlisted), `arc/channel` (collections and coordinator-only collections), `arc/connect` (collection links), `arc/edit` (title/body edits), `arc/sharer` (sharer attribution), and local `arc/pref`, keeping `arc/item` with `event` for event text and links.
- Enabled text and link items end-to-end while stubbing `src/files.ts` and `src/services.ts` pending device file storage and city services.

## 0.1.1 — 2026-11-19

- Restored the V0.2 app tile icon and background color (`icon` in manifest).

## 0.1.0

- Initial release: residents can add links and notes, filter by title, tag, type, and event, and comment; authors can retract items; curators and coordinators can hide and restore items, pending host file, image, and AI services.
