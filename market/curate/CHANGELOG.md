# Curate

## 0.1.33 — 2026-11-26

- Set `loaded` to `true` immediately after the local projection completes its initial fold, and replace `slice.settled()` with `localReady(slice)` in write actions.

## 0.1.32 — 2026-11-26

- Tighten the plugin entry export allowlist in `src/index.ts` and export record definitions exclusively via `./records`.

## 0.1.31 — 2026-11-26

- Remove legacy `.v02` class dependencies from the reject/revoke, delete confirmation, add-host, and map portal sheets, adding self-contained `.cu-sheet-*` and `.cu-map-*` styles.

## 0.1.30 — 2026-11-25

- Complete the event deletion workflow in Curate: allow curators to delete and restore legacy migrated (`archived`) events (while keeping review verdicts and host lists read-only); add "Delete" to list row menus (including "More actions" on calendar and published rows) and the multi-select bulk bar with multi-event confirmation sheets; automatically advance to the next event after confirming deletion in the drawer.

## 0.1.29 — 2026-11-25

- Integrate two-phase projection state `status.syncing`: render the workbench immediately when local curator or coordinator roles are already known; render the two-column `<PageSkeleton variant="workbench">` on cold start while awaiting sync instead of bare "Opening..." text; render a centered `<EmptyState>` card with a "Back to desk" button when access is unauthorized, and update screen snapshots accordingly.

## 0.1.28 — 2026-11-24

- Resolve all Biome React rule exemptions (complete hook dependency arrays, eliminate array-index keys, and avoid defining nested components/hooks inside components) with no visual or behavioral changes.

## 0.1.27 — 2026-11-24

- Break `at` timestamp ties in `desk.ts` and `units.ts` using byte-wise binary CID ordering via `compareCid`.

## 0.1.26 — 2026-11-24

- Refine Curate workbench layout and interactions: align the top bar title and search input on a single row (wrapping to full width on narrow viewports); group left-rail navigation into primary workflow and secondary sections with a restorable count badge on "Deleted"; reorder the detail drawer to show time and venue before hosts and governance history, collapsing missing covers into a compact color strip and highlighting rejection/revocation reasons in high-contrast cards; group the "History" section by day with exact timestamps and keyword search while removing pagination collapse buttons and accessibility exemptions; unify input and secondary button hierarchy inside sheets.

## 0.1.25 — 2026-11-24

- Fix UI regressions after detaching from `.v02`: read `--cu-attn` on the pending-review red badge instead of `--due` (which was only defined inside `.v02` and the desk); make the search box a flex container and reset native `searchfield` appearance so the magnifier icon no longer overlaps placeholder text; use right chevrons on the mobile "More" list and override plugin slot link styles; lower the two-column side-by-side breakpoint to `760px` and remove duplicate inner drawer scrollbars; wrap title sublines, venue pickers, and plain event rows cleanly on narrow screens; support direct sub-section URLs and prevent false unauthorized flashes when city roles are already loaded.

## 0.1.24 — 2026-11-24

- Import `shortName` on the client directly from `@pol/contract/names` instead of re-exporting through `@pol/ui`.

## 0.1.23 — 2026-11-24

- Migrate `desk.ts` to the pure incremental fold unit `curateUnit` and `derive()`, preserving full review and deletion history and adding `checkUnit()` order-independence unit tests.

## 0.1.22 — 2026-11-24

- Remove remaining `as unknown` casts in client `index` in favor of explicit slot and view context types.

## 0.1.21 — 2026-11-24

- Drive `desk.ts` refreshes via `ctx.projections.register(sliceUnit(...))` and `ctx.city.source`, removing wildcard `ctx.store.watch({})`.

## 0.1.20 — 2026-11-24

- Adopt the unified shell `city.bar` and `city.line` in the top bar, removing the legacy fake city-switcher drawer and duplicate offline banner; condense the mobile bottom bar to four tabs ("Pending", "Calendar", "Places", "More") with "History", "Deleted", and plugin sections tucked under "More".
- Replace `position: absolute` plus full-column right padding on the event list and detail drawer with a true two-column CSS Grid (`cumain` and `culist` container queries): keep the title, search input, and status tabs full-width while centering the bulk-action bar at the bottom of the left column without overlap.

## 0.1.19 — 2026-11-24

- Import `NameService` types from `@pol/names` and device module tables from `@pol/bundle-device/modules`; behavior unchanged.

## 0.1.18 — 2026-11-24

- Import locale, dictionary, and permission copy from `@pol/locale`; behavior unchanged.

## 0.1.17 — 2026-11-22

- Switch client plugin tests to `framed` from `@pol/page-testing` (replacing `@pol/ui-layout/testing`) in `devDependencies`; test-only change.

## 0.1.16 — 2026-11-22

- Declare direct dependencies previously omitted from `package.json`: `@pol/device`, `@pol/ui`, `@pol/ui-kit`, `cordis`, and `react`. Resolved packages are unchanged (previously pulled in transitively).
- Temporarily disable Biome React rules for this package in `biome.json` (matching behavior before `react` was listed) until 4 existing hook-dependency and array-index-key violations are fixed one by one.

## 0.1.15 — 2026-11-22

- Throttle consecutive re-reads by 200 ms (clock `pause`) when city records arrive in batches during an active read so user clicks remain responsive.

## 0.1.14 — 2026-11-21

- Import `@pol/ui-kit/kiln.css` for `.btn` and `.field` input styles instead of relying on global `kiln.css` in `apps/web`.

## 0.1.13 — 2026-11-21

- Read tile counts via `ui.tile("curate")` in `test/client.test.tsx` after `@pol/ui` replaced `signals()` with per-app sources (`useTile` at root). App code unchanged.

## 0.1.12 — 2026-11-21

- Rewrite in dsh style (P4). Expose the domain model (`src/model.ts`, `src/desk.ts`) with a single `curate` source (city, user role, events with their reviews/hosts/deletions, audit log, and host delivery state) preserving referential identity for unchanged slices and reading strictly from local state on change; expose `tile` (`{n} pending review`) and six actions (approve, reject, delete/restore, host list, saved places). Remove the `definePage` data page.
- Add client plugin `@pol-market/curate/client` (`src/client/`): register into `main` (key `curate`), keep the four extension slots (`curate.review`, `.row`, `.place`, `.section`) with identical names and prop types in `src/model.ts`, contribute rows to `events.curate` and `embassy.today`, replace four raw-HTML V0.2 sheets (reject/revoke, delete, switch city, add host) plus the map sheet with UI kit `Sheet`, and wire names, minute clock, clipboard, and public city URL inside `apply`. Rendered HTML matches pre-migration output character for character.

## 0.1.11 — 2026-11-20

- Migrate to `ctx.views` after Pol renamed its slot service to `views`. Requires the updated Pol runtime.

## 0.1.10 — 2026-11-20

- Fetch only event-category V0.2 carryover projections (`v02-ev/*`, which includes saved places; zumind 0159) rather than pulling archive and tape transcript projections as well.

## 0.1.9 — 2026-11-20

- Localize user-facing error messages: replace developer-oriented English strings and raw record-type references with translated product copy across all supported languages.

## 0.1.8 — 2026-11-20

- Show "Opening..." until city records finish loading instead of briefly flashing "Accessible to coordinators and curators only", and show "Offline" only when the city connection is actually offline.

## 0.1.7 — 2026-11-20

- Add `"for": ["coordinator", "curator"]` to the manifest so desk tiles and Workshop cards are restricted to coordinators and curators as in V0.2, rather than hardcoding the rule in the shell and Workshop.

## 0.1.6 — 2026-11-19

- Restore the V0.2 Workshop description ("Review events, manage hosts and saved places") with translations in all languages instead of an untranslated Simplified Chinese string.
- Ship installed by default with Pol (matching V0.2 built-in apps without `default: false` in the manifest); city coordinators can still uninstall it in Workshop.

## 0.1.5 — 2026-11-19

- Auto-publish events ingested from Social Layer by the authorized city host (signed by the city itself) directly onto the calendar without review, deduplicating legacy copies of the same event.

## 0.1.4 — 2026-11-19

- List legacy V0.2 events under Approved with a "Legacy" badge and disallow approve, reject, revoke, delete, and host-edit actions both in the UI and at execution time. Fall back to V0.2 saved places until an active role-holder signs a new places list.

## 0.1.3 — 2026-11-19

- Consolidate `ev/trash` and `ev/hosts` definitions onto `Trash` and `HostLists` (`kinds/events.ts`) from `@pol/app-kit`, folding host lists, deletions, and co-host edits through the shared `calendar()` so events deleted in Curate disappear across every app (Events, Social Layer, etc.) while remaining recoverable under "Deleted" in Curate.
- Read time zones, calendar bounds, agenda items, background colors, and covers from shared event helpers; display city-stored cover files in the drawer via `os.file` (`coverOf` supplies CID and MIME type), and show attribution plus remote cover images for Social Layer events.
- Show "{n} pending review" (`os.waiting`) on the desk tile for reviewers via `curate.tile` mounted in the shell overlay.
- Restore two cross-app V0.2 slots: a "Review / View in Curate" row in the Events sidebar (`events.curate`) for reviewers, and the pending-review count under Today in Embassy (`embassy.today`).

## 0.1.2 — 2026-11-19

- Restore the V0.2 Curate UI: left sidebar (city switcher, Pending, Calendar, Places, History, plus Deleted when trashed events exist), one event per row opening a detail drawer; single and bulk approve, reject (with reason sheet), revoke, re-approve, and restore; Calendar split into Upcoming and Past; saved places with usage counts and one-click addition from event hosts; category filters on History. Rendered via Pol's bundled view (`packages/ui`) while `desk.ts` folds events, reviews, hosts, deletions, places, and logs in memory (`ctx.slots.show`).
- Add `ev/trash` (delete/restore an event, latest wins) and `ev/hosts` (full host list for an event). Accept signatures only from active curators and coordinators, plus additive host lists signed by the primary host while still listed.
- Cover images await file sync; externally ingested events, signing-time authority checks, and the Events/Embassy cross-app slots are not yet wired.
- Keep the fallback tree page in environments that do not render views (test devices and headless shells).

## 0.1.1 — 2026-11-19

- Restore the V0.2 tile icon and background color (`icon` in the manifest).

## 0.1.0

- Initial release: event review for curators and coordinators (approve, reject with reason, and update verdicts) plus saved places management, accepting only signatures from active role holders.
