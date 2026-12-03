# @pol/app-log

This package manages its own semver independently of other packages.

## 0.1.26 — 2026-11-26

- Load records listed in `prev` of the record header into the store's in-memory cache (`store.reach`) before verifying signatures on import, since the record store now keeps only queried slices in memory (`@pol/device` 0.3.75).

## 0.1.25 — 2026-11-26

- Remove legacy `.v02` class dependencies from the export/import menu, paste-import, rejection details, and copy-fallback portal sheets, switching to `@pol/ui-kit` components and self-contained `.lg-*` styles.

## 0.1.24 — 2026-11-25

- Integrate the shell's dynamic `city.switcher` app switcher at the top-left of the header (keeping the back button as fallback when run without the shell), cleanly separating in-page back navigation on record detail views from app-level switching.

## 0.1.23 — 2026-11-25

- Align batch-read count assertions in `test/model.test.ts` after `ProjectionService` switched to `store.localQuery`.

## 0.1.22 — 2026-11-24

- Replace `allUnit` local record subscriptions in `app-log` with the pure incremental fold unit `logRecordsUnit` (`src/unit.ts`), and add `checkUnit` order-independence unit tests.

## 0.1.21 — 2026-11-24

- Clear Biome React rule exemptions (complete hook dependencies, remove array-index keys, and avoid defining nested components/hooks inside components) with no visual or behavioral changes.

## 0.1.20 — 2026-11-24

- Break `at` timestamp ties in log record sorting using bytewise binary CID comparison (`compareCid`).

## 0.1.19 — 2026-11-24

- Register and dispose projection units on demand with debouncing while the Log page is open, removing direct `store.watch` listeners.

## 0.1.18 — 2026-11-24

- Import the `NameService` type from `@pol/names` or device module tables from `@pol/bundle-device/modules`; no behavioral changes.

## 0.1.17 — 2026-11-24

- Import locale helpers, dictionaries, and permission copy from `@pol/locale`; no behavioral changes.

## 0.1.16 — 2026-11-24

- Import `decodedRest` from `@pol/contract/routes` instead of referencing `@pol/ui-layout` code; no behavioral changes.

## 0.1.15 — 2026-11-22

- Switch client plugin tests to `framed` from the new `@pol/page-testing` package (previously `@pol/ui-layout/testing`) and add it to `devDependencies`; test-only change.

## 0.1.14 — 2026-11-22

- Declare previously implicit direct dependencies in `package.json`: `@pol/ui`, `@pol/ui-kit`, `@pol/ui-layout`, and `react`. Manifest-only change; installed packages remain identical (previously pulled in transitively).
- Declaring `react` enables Biome's React rules for this package, surfacing 4 existing violations (incomplete/extra effect dependencies or array-index keys). Keep those rules disabled for this package in `biome.json` temporarily (matching prior behavior) and remove overrides one by one as each is fixed.

## 0.1.13 — 2026-11-21

- Update screen snapshots to match the new city status design: "Unsent" and "Sending" badges on records now carry the mini city signpost (`Unsent` in `@pol/ui-kit`).

## 0.1.12 — 2026-11-21

- Update sample record types in tests to the active `tape/take` type.

## 0.1.11 — 2026-11-21

- Register Log routes directly in the client plugin (`ctx.layout.page`, key `app-log`) for `/settings/log` and `/settings/log/<record>`, keeping the tab title as "Settings" (previously resolved by the React layer via the `/settings/<name>` → `app-<name>` convention). Unloading the Log row removes its routes with it.

## 0.1.10 — 2026-11-21

- Keep the top-bar title, record count, and "Re-verify all" button single-line without wrapping, and tighten top-bar gap from `10px` to `8px` on mobile widths so everything fits cleanly (audit S13).

## 0.1.9 — 2026-11-21

- Import `@pol/ui-kit/kiln.css` in the Log (signed records) page for `.btn` design styles.

## 0.1.8 — 2026-11-20

- Rewrite in `dsh` style (P3): stop calling `ctx.views.show("log", api)` in the model layer and expose `model.log` (`src/model.ts`) instead—a single `book` source (all records, lookup by CID, summary counts, and local app-to-record-type ownership) preserving row references for unchanged records, reading local storage only while viewed, with `verify`, `export`, `import`, and in-person transfer as actions. Trim `inject` to `store` only and drop `views` from the manifest.
- Add client plugin `./client` (`app-log-ui` row in `pol-page`): pure props-driven `.tsx` mounted on `main` (key `app-log`, rendered at `/settings/log`), keeping filter and pagination state in the registration `store`; convert the three raw-HTML modals (Export & Import, Paste Import, Invalid & Rejected) plus the copy-fallback sheet for sandboxed frames to `Sheet` from `@pol/ui-kit`; keep file reading, downloads, and clipboard access inside `apply`. Rendered HTML matches the legacy view across every screen except for explicit `type="button"` attributes, and invalid pasted text now displays the error inline without closing the sheet first.
- Stop wrapping the page in `.v02`: flex growth pushing top-bar buttons right now comes from `.lg .grow` directly.
- Add model tests, mock-source component tests, client plugin tests, and full loader integration tests (opening offline, importing a file, unloading, and remounting).

## 0.1.7 — 2026-11-20

- Drop `stands` from log entries: city projections now carry their canonical record types directly (zumind 0165).

## 0.1.6 — 2026-11-20

- Rename Pol's legacy slot service to `views`: update `inject` and call sites to `ctx.views` (freeing `slots` on the root context for `dsh`'s slot registry).

## 0.1.5 — 2026-11-20

- Classify city projection records (such as `v02-ev/event`, zumind 0159) directly from the header type without parsing the body, listing pre-0159 `v02/as` records as regular entries.

## 0.1.4 — 2026-11-20

- Stop re-reading the entire record store on every single record mutation: mark state stale while the Log page is closed, read only when opened, and debounce active updates to at most once every 250 ms. Eliminates a major CPU bottleneck during initial sync on new devices—bringing all 336 events for a new visitor in within 5 seconds on production data (previously 124 at 5s) and all 106 past events within 15 seconds (previously 60s).

## 0.1.3 — 2026-11-20

- Group signed records by the app that signed them rather than displaying raw record types and key fingerprints.

## 0.1.2 — 2026-11-20

- Localize app error messages into the viewer's language, replacing developer-facing English strings that exposed raw record types with translated product copy across all locales.

## 0.1.1 — 2026-11-19

- Include the represented record type (`stands`: `ev/event`, `tape/part`, etc.) on legacy V0.2 content preserved by the city for not-yet-upgraded authors (`v02/as`), and group log entries by that type.

## 0.1.0 — 2026-11-19

- Initial release of V0.2 "Log": browse all local records, filter by type, inspect raw record payloads, re-verify every record one by one, export all records or records signed by you (see `README.md` for format), and import from file or pasted text with signature verification and per-record rejection reasons. Keep in-person send/receive buttons visible with an explanation while peer-to-peer device transport is pending.
