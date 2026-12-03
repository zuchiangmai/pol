# @pol/app-hall

This package manages its own semver independently of other packages.

## 0.1.34 — 2026-11-27

- Align comments with `@pol/locale` 0.1.70: UI language defaults to English, and "Follow browser" only applies when explicitly selected; no code changes.

## 0.1.33 — 2026-11-26

- Align comments and tests with the city top bar: the right end of the bar now shows status words rather than the city emblem (`ui-city` 0.1.32).

## 0.1.32 — 2026-11-26

- Remove dependencies on `.v02` and `.hl-frame` inline helper classes in the "Recover from city server" and language pack export portal sheets, adding self-contained `.hl-sheet-*` and `.hl-dump` portal styles.

## 0.1.31 — 2026-11-25

- Rename the "Settings › Data" entry from `Pod` to "Vault · Open data vault" (`/settings/vault`).

## 0.1.30 — 2026-11-25

- Add a "Pod · Open personal data pod" entry at the top of "Settings › Data", linking to `/settings/pod`.

## 0.1.29 — 2026-11-25

- On narrow viewports (`< 720px`), show an in-page back arrow to the left of the section title when entering a Settings subsection, pairing with the top-bar dynamic app switcher for layered navigation ("back to index in-page / jump to desk or switch apps in the top bar").

## 0.1.28 — 2026-11-25

- Rework "Settings › Language" interaction and display: replace the UI language picker with `Select` from `@pol/ui-kit` (eliminating native `<select>` double arrows and unstyled OS popups, showing the browser-detected language as a subtitle under "Follow browser"); remove "Machine-translated" and "Source" badges as well as multi-color human/machine/outdated segmented bars from "All languages" and per-module breakdowns, showing only a single-color coverage bar and percentage (`Simplified Chinese` also displays `100%`); navigate to a dedicated `/settings/hall/lang/<locale>` subpage on click instead of inline accordion expansion.

## 0.1.27 — 2026-11-25

- Remove the summary count cards at the top of "Settings › Apps" so opening the section shows the installed app list directly.

## 0.1.26 — 2026-11-25

- Rework "Settings › Apps": instead of jumping to Workshop, read locally installed apps (`ctx.apps`) and live service availability directly, showing summary cards and grouped lists (Needs attention / Installed / Disabled) with an app detail page to enable/disable in place, inspect granted permissions and service dependencies, approve pending permission updates for new versions, or uninstall with confirmation; add `setAppEnabled`, `updateApp`, and `uninstallApp` to `HallModel`.

## 0.1.25 — 2026-11-25

- Fix `.hl-frame ul.plain` specificity overriding `ul.hl-rows` after migrating `.v02` out of `hall.css`—which zeroed horizontal padding on white Settings group cards and broke vertical row alignment—by switching to zero-specificity `:where(...)`, unifying `16px` horizontal card padding, and restoring `ul.plain.set li` centering; add `-webkit-appearance: none` to `.lang-pick` to eliminate double arrows.

## 0.1.24 — 2026-11-24

- Replace `allUnit` + full-table re-queries for local record counts in `app-hall` with the pure incremental fold unit `hallRecordsUnit` (`src/unit.ts`), and add order-independence unit tests via `checkUnit`.

## 0.1.23 — 2026-11-24

- Consolidate local helper styles needed by Settings into `hall.css`, remove the `.v02` class from the page root element, and update screen snapshots.

## 0.1.22 — 2026-11-24

- Clear Biome React rule exemptions (complete hook dependencies, remove array-index keys, and avoid defining nested components/hooks inside components) with no visual or behavioral changes.

## 0.1.21 — 2026-11-24

- Obtain `ctx.passport` via type import from `@pol/app-passport`, removing `as never` casts.

## 0.1.20 — 2026-11-24

- Mount `ProjectionService` in offline tests to match the real device runtime environment.

## 0.1.19 — 2026-11-24

- Drive data statistics refreshes through `ctx.projections.register`, removing direct `store.watch` calls.

## 0.1.18 — 2026-11-24

- Import the `NameService` type from `@pol/names` or device module tables from `@pol/bundle-device/modules`; no behavioral changes.

## 0.1.17 — 2026-11-24

- Import locale helpers, dictionaries, and permission copy from `@pol/locale`; no behavioral changes.

## 0.1.16 — 2026-11-24

- Import `decodedRest` from `@pol/contract/routes` instead of referencing `@pol/ui-layout` code; no behavioral changes.

## 0.1.15 — 2026-11-22

- Switch client plugin tests to `framed` from the new `@pol/page-testing` package (previously `@pol/ui-layout/testing`) and add it to `devDependencies`; test-only change.

## 0.1.14 — 2026-11-22

- Declare previously implicit direct dependencies in `package.json`: `@pol/ui-kit`, `@pol/ui-layout`, and `react`. Manifest-only change; installed packages remain identical (previously pulled in transitively).
- Declaring `react` enables Biome's React rules for this package, surfacing 2 existing violations (incomplete/extra effect dependencies or array-index keys). Keep those rules disabled for this package in `biome.json` temporarily (matching prior behavior) and remove overrides one by one as each is fixed.

## 0.1.13 — 2026-11-21

- Replace the Settings top bar with the city top bar (`city.bar` and `city.line` from `ui-city`) spanning both columns: back button, Settings icon (gear), and title on the left, and the city indicator on the right reporting offline, syncing, and sending states, with the city status line underneath. Remove the old "Back to desk" link and "Settings" heading at the top of the left column; show an inline back arrow beside the right-pane section heading only on subpages within a section (such as the Identity recovery key view), while the top-bar back button returns from sections to the index.

## 0.1.12 — 2026-11-21

- Localize the "Identity" tab title via `domain("hall")` so the UI copy check (`scripts/shell-words.ts`) can inspect it.

## 0.1.11 — 2026-11-21

- Register Settings routes directly in the client plugin (`ctx.layout.page`, key `app-hall`): `/settings`, `/settings/hall/<section>/…`, and Identity `/me`, while unmatched paths under `/settings/` continue to fall back to Settings itself. Tab titles remain unchanged (Settings, Identity). Previously these routes were registered on its behalf by the React layer (`pages/index.tsx` in `@pol/ui`), which also resolved other plugins' pages by mapping `/settings/<name>` to key `app-<name>`; remove that convention so other plugins under `/settings/` register their own routes (such as Log). Unloading the Settings row removes its routes with it.

## 0.1.10 — 2026-11-21

- Import `@pol/ui-kit/kiln.css` in the Settings page for `.chip` and `.btn` design styles.

## 0.1.9 — 2026-11-21

- Rewrite in `dsh` style (P3): the model layer exposes `model.hall` (`src/model.ts`) with a single `hall` source (local record count, own records, unsent, rejected, files, the three most recently signed records, city storage quota, and cities remembered by this browser) and actions `recover`, `readSpace`, `quiet`, `forgetCity`, and `leave`; record changes only re-read local storage, storage quota queries the host only when "Data" is viewed, and failures throw canonical messages translated into the viewer's language by the client plugin.
- Client plugin `src/client/` (`@pol/app-hall/client`): pure props-driven `.tsx` components registered on `main` under `app-hall`, declaring the `hall.section` slot (typed in `src/model.ts` and merged into `dsh`'s `SlotMap`); switch "Recover from city server" to `Sheet` from the UI kit; keep UI language selection, translation coverage, untranslated string export, browser storage APIs, and clipboard access inside `apply`. Every screen's rendered HTML matches the pre-migration output character for character (`test/screens/`). Move `hall.css` from `@pol/ui` and prune unused selectors (`.hl-bad`, `.hl-gens`, `.hl-ok`, `.hl-table`, `.set-me`, `.hl-packs`, `.hl-more > .meta`).
- Remove `views` from the manifest and add the `./client` export.

## 0.1.8 — 2026-11-21

- Remove `slots: ["settings.pages"]` from the manifest: that slot was deleted and this plugin had already stopped registering into it.

## 0.1.7 — 2026-11-20

- Rename Pol's legacy slot service to `views`: update `inject` and call sites to `ctx.views` (freeing `slots` on the root context for `dsh`'s slot registry).

## 0.1.6 — 2026-11-20

- Settings › Cities (zumind 0157): list cities remembered by this browser in the same order as the city panel; each city's page lets you mute its activity dot, check how many of its records are stored locally, leave the city (double-press confirmation signed with Passport, warning if you are the last coordinator), or remove a visited-only city from the list.

## 0.1.5 — 2026-11-20

- Display app names in the viewer's language under "Recently signed".

## 0.1.4 — 2026-11-20

- Do not show "0 records" in Settings › Data before the initial count resolves; show the signing app's name rather than raw record types under "Recently signed".

## 0.1.3 — 2026-11-19

- For actions that require connectivity, show "Unable to connect to this city. Reconnect and try again." when offline.

## 0.1.2 — 2026-11-19

- Render the entire Settings page from this plugin's view at `/settings` and `/settings/hall/<section>`, instead of contributing rows into `settings.pages`.
- Expand the API with `city()` (current city name), `space()` (the user's storage quota on the city host via `garden`, or `undefined` if unavailable), `signed(n)` (the user's `n` most recently signed records computed from the same query), and `apps()` (count of installed apps).

## 0.1.1 — 2026-11-19

- Localize the three "Language & Data" rows on Settings to the viewer's language (`@pol/ui/words`). Switching languages under "Language" no longer reloads the page: once the language pack loads, views, shell, and rows re-render in place (`applyPrefs` in `@pol/ui`).

## 0.1.0 — 2026-11-19

- Initial release. Port the V0.2 Town Hall "Language" and "Data" sections, rendered by the React layer at `/settings/hall/lang` and `/settings/hall/data` with one entry row each in `settings.pages`. Language: UI language dropdown, preferred language order, coverage across all languages, and untranslated string download; uploading a language pack requires signing a record type Pol does not yet define, so pressing it explains why. Data: total records, records signed by you, unsent, rejected, files, browser storage usage, persistent storage status (with request button), and recovery from the city server (re-syncing against the city host without deleting local data).
