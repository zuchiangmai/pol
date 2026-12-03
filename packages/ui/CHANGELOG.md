# @pol/ui

This package manages its own semver independently of other packages.

## 0.1.156 — 2026-11-27

- Added an optional `tagline` to `CityNow`: the subtitle on the city-signed profile card (zumind 0180), `""` when empty, and omitted when the card has not yet been read locally.

## 0.1.155 — 2026-11-26

- Removed the redundant `defineClient` wrapper from `@pol/ui/helpers`; UI plugins now use dsh's native `ctx.slots.inject` and `ctx.slots.register` directly.

## 0.1.154 — 2026-11-26

- Added the standard UI plugin builder `defineClient` to `@pol/ui/helpers`, automatically injecting `slots` and `model.<name>`, wrapping `withSaid`, and registering the `main` page slot; updated `README.md` to reference `docs/plugin-guide.md`.

## 0.1.153 — 2026-11-25

- Fixed `filesOf` (`useFile`): avoid locking into the `asking` state when the `files` service is not ready yet, and automatically retry unresolved CID files when `link/state` connects (`"up"`) or the `files` service mounts, fixing blank images on instant local-cache startup before the link is ready.

## 0.1.152 — 2026-11-25

- Extended `keepFresh` busy protection to cover V0.3 bottom sheets (`.ui-sheet`) and identity creation/recovery/QR wizard routes (`/new`, `/receive`, `/recover`, `/give`, `/link`, `/upgrade`), preventing Service Worker hot updates from triggering a full-page reload mid-onboarding or while saving a recovery key.

## 0.1.151 — 2026-11-25

- Updated `v02AppTitle` in `@pol/ui/helpers` to read `SHIPPED_APPS`, supporting localized app titles on lazy-loaded `spaces` and `post` pages.

## 0.1.150 — 2026-11-25

- Updated `README.md` documentation on placeholder skeletons (`<PageSkeleton>`) while UI plugins await a new model.

## 0.1.149 — 2026-11-24

- Removed legacy V0.2 base stylesheets `v02/style.css` and `v02/v02.css` in favor of a minimal `ui.css` retaining only `.ui-root` and `.ui-portals`; dropped the `.v02` class from `.ui-portals`.

## 0.1.148 — 2026-11-24

- Converted `src/fresh.js` + `src/fresh.d.ts` to strict TypeScript (`src/fresh.ts`) and removed stale exemption paths in `biome.json` pointing to the deleted `packages/ui/src/views/*`.

## 0.1.147 — 2026-11-24

- Updated tests and `README.md` to match `@pol/locale` on the `pol:l10n` event and `pol.langs` storage key (zumind 0170); no code changes.

## 0.1.146 — 2026-11-24

- Reset the gray border and reduced font size inherited from `kiln.css` on `.btn` inside `.v02` and portal overlays, preserving the original appearance of primary and secondary sheet buttons.

## 0.1.145 — 2026-11-24

- Removed unused `@pol/ui-kit` and `@pol/zu` dependencies from `package.json` and updated the package description.

## 0.1.144 — 2026-11-24

- Extracted the locale service (`locale`), dictionary (`words`), language list (`languages`), error translations (`said`), and human-readable permissions (`perm`) into the new `@pol/locale` package, dropping the `@date-fns/tz` dependency; behavior unchanged.

## 0.1.143 — 2026-11-24

- Extracted the QR module into `@pol/qr` and moved the data-tree renderer `tree` into `@pol/ui-kit/tree`; behavior unchanged.

## 0.1.142 — 2026-11-24

- Added `backTitle`, `v02AppTitle`, and `clockOf` to `@pol/ui/helpers` for shared use across UI plugins without cross-plugin imports; behavior unchanged.

## 0.1.141 — 2026-11-24

- Imported and re-exported `shortName` from `@pol/contract/names`, and switched `service.ts` and `standard.ts` to narrow structural interfaces without importing `@pol/device`; behavior unchanged.

## 0.1.140 — 2026-11-24

- Updated copy on the Health connection and LAN sync pages (matching the maintainer's 2026-11-24 strings and desktop Health `388afeb`): updated source and English strings for revised copy, removed the footer note on the connection history page, and regenerated the Traditional Chinese locale pack.
- Added English translations for the three device-name templates in Health LAN sync ("Health for {os}", "Web · {browser}", "Web") and regenerated the Traditional Chinese locale pack.
- Updated Health "Connect other devices" strings: added English translations for new strings, updated source and English for revised strings, removed obsolete "Use on old phone" and "Use on new phone" strings, and regenerated the Traditional Chinese locale pack.
- Added English translations for the Health LAN sync page (`locale/l10n/added.json`) and regenerated locale packs.

## 0.1.139 — 2026-11-22

- Decoupled top-bar factory types (`city.bar`, `city.line`, `city.button`) and the `usePanelInfo` standard hook type from `ui-city` and `ui-layout`: this layer now declares empty `ShellFactories` and `ShellKit` interfaces augmented by those packages themselves, breaking the circular dependency. Switched UI plugin tests to `framed` from `@pol/page-testing`. Behavior unchanged.

## 0.1.138 — 2026-11-22

- Switched data-tree validation and pagination algorithms to import from `@pol/contract/view` instead of the device kernel; behavior unchanged.

## 0.1.137 — 2026-11-22

- Added strings for the Health "Connection history" page to locale packs (Simplified Chinese source and English; Traditional Chinese generated via `scripts/hant-words.ts`).

## 0.1.136 — 2026-11-22

- Added "Opening" to the English locale pack (`pol-shell`).

## 0.1.135 — 2026-11-22

- Removed unused dependencies from `package.json`: `@aztec/sqlite3mc-wasm`, `@huggingface/tokenizers`, `onnxruntime-web`, and `fflate` (used by Health, now declared in Health's own package), `pdfjs-dist` and `pptxtojson` (Archive and Health), `lucide-react` (app UIs), and `@noble/curves`. Kept `immer` and `zustand`, which dsh's `dsh-client-store` requires without declaring directly.

## 0.1.134 — 2026-11-22

- Added English translations for the new account registration and sign-in pages (`pol-identity`) and regenerated the Traditional Chinese pack.

## 0.1.133 — 2026-11-22

- Added `readImage(file)` to `@pol/ui/qr` to decode a QR code from an image locally (using V0.2's jsQR with the long edge scaled down to at most 1600 px) for recovery sheets without the image leaving the device. Added English and Traditional Chinese translations for the redesigned recovery-key save flow and removed obsolete strings.

## 0.1.132 — 2026-11-21

- Added English and Traditional Chinese translations for the new strings across the recovery-key save screens.

## 0.1.131 — 2026-11-21

- Added English and Traditional Chinese translations for the confirmation prompt shown after "Save to password manager".

## 0.1.130 — 2026-11-21

- Added English and Traditional Chinese translations for "Sending to this city · {a} / {b} received" on the upgrade page.

## 0.1.129 — 2026-11-21

- Added English and Traditional Chinese translations for the "Verify your recovery key" string group (following Signal's English phrasing: "Verify your recovery key", "Not now", "Forgot key?", "Recovery key correct. Keep your key safe.", etc.).

## 0.1.128 — 2026-11-21

- Added English and Traditional Chinese translations for new identity strings ("Please confirm", "Verify recovery key", "A copy is also kept on this device so you can view or save it again if you forget.", the pre-sign-out verification prompt, etc.), and removed obsolete strings ("Once saved and verified, this device will delete its local copy.", "I've written it down, verify").

## 0.1.127 — 2026-11-21

- Moved Health into its own package as a dsh-style UI plugin (`market/health/src/client/`) and removed its legacy scaffolding here: `src/legacy-health/` (registration, `os`, `standInOs`), `src/views/`, Health-only library and widget re-exports under `src/v02/` (`lib/`, `ui/`, `js.d.ts`), and the relaxed `tsconfig.json`; `src/v02/` now retains only the two base stylesheets for `.v02` containers. Removed the two legacy-view tests from this layer's test suite.

## 0.1.126 — 2026-11-21

- Updated Health to comply with `docs/frontend-standards.md`: rendered QR codes and the back-to-home chevron as React elements instead of `dangerouslySetInnerHTML` (`QrBox`, `@pol/ui-kit/chevron`); renamed a local hook on the profile page away from `useFacts`; removed `scan` via `os.sheet` from `v02/lib/ui.js` (Health uses its own scan sheet); deleted unused V0.2 inbox-key helpers `createKeyStore` and `didOf`. Removed the corresponding `dangerous-html`, `old-tick`, and `ui.js` `sheet-html` entries from the exemption list.

## 0.1.125 — 2026-11-21

- Health: updated to the new Health backend protocol. Requests are signed as JWS by the Health account (`lib/account.ts`, with the AMK partitioned by Pol identity in Health's draft store); the identity QR UID is the account ID and inbox keys derive from the AMK; manually entered results accept only backend co-signatures (built-in public key, configurable via `VITE_HEALTH_ATT_KEY`). Added "More → Other devices" to link a new or existing device (QR account handoff with mutual verification code check). Removed "Authorize", showing "Please sign in to your identity first" when signed out. Switched the QR scanner to Health's own `Sheet` (`scan-sheet.tsx`, camera or paste) instead of relying on the removed shell `os.sheet`, fixing a crash on "Lab → Scan device QR". Added English translations for new strings and regenerated the Traditional Chinese pack.

## 0.1.124 — 2026-11-21

- Removed `src/pages/`: the React layer no longer registers any pages. Moved the fallback data-tree page for installed apps without their own UI into the new `@pol/ui-tree` package; `UiService` no longer calls `registerPages`. Moved `a.back` styles with the resident profile page into `@pol/garden`. Updated `CLAUDE.md` and `README.md`.

## 0.1.123 — 2026-11-21

- Moved registration and rendering of resident pages (`/@<name>`) along with the `shell.person` slot declaration to the `@pol/garden` UI plugin.

## 0.1.122 — 2026-11-21

- Moved `/passport…` route registration and invite handoff to the Passport UI plugin (`@pol/app-passport`). Removed the unused Passport data-tree fallback slot (`passport.page`).

## 0.1.121 — 2026-11-21

- Moved `/settings`, `/settings/…`, and `/me` route registration to the Settings and Log UI plugins (`@pol/app-hall`, `@pol/app-log`), removing the convention that mapped `/settings/<name>` to slot key `app-<name>`.

## 0.1.120 — 2026-11-21

- Moved `/upgrade` and `/upgrade/key` route registration to the Upgrade UI plugin (`@pol/upgrade`).

## 0.1.119 — 2026-11-21

- Renamed the "Plot" app to "Garden" (per maintainer decision on 2026-11-21: "Rename the Plot app to: Garden") across UI copy, docs, and comments. Recomputed string IDs from the updated source text across `catalog.json`, `meta.json`, `added.json`, and all locale packs without dropping translations or marking them stale, updated the Traditional Chinese and Japanese app name to "Garden", and regenerated the Traditional Chinese pack via `scripts/hant-words.ts`.

## 0.1.118 — 2026-11-21

- Moved third-party app data-tree styles (`.kit`, `.k-*`) from `apps/web/src/kit.css` into `src/tree/kit.css` under cascade layer `parts`, imported by `tree-view.tsx`.
- Moved full-window container and flush top-bar rules for imperative DOM pages (`#app:has(.dom-page > .v2page)`, `.dom-page > .v2bar`) from `apps/web/src/desk.css` into `dom-page.css` under the `parts` layer.
- Moved slide-up animations for `os.sheet` sheets opened by bundled Pol views into `src/sheet-host.css` (imported by `sheet-host.tsx`), and moved the `a.back` back-row rule on resident pages (`/@<name>`) into `src/pages/pages.css` — both in cascade layer `parts`, previously in `apps/web`'s `style.css`.
- Imported `@pol/ui-kit/kiln.css` in `pages/index.tsx` so shell-registered pages (pending-update status row and app data-tree pages) style `.tag`, `.acts`, and `.btn` per the design system.
- Placed the five bare-element rules in V0.2 base styles (`v02/style.css`: font, button reset, focus, `code`, `box-sizing`) and the resets in `v02.css` into the `v02` cascade layer — above page `base` styles and below `parts` and per-view rules, matching their previous element-specificity precedence after shell styles. Trimmed button resets in `v02.css` down to `border-radius: 0` and `opacity: 1` (with remaining button styles supplied by V0.2's own button rules in the same layer).

## 0.1.113 — 2026-11-21

- Removed migration bridge scaffolding (Phase P6b part 2). Deleted the generic legacy-view host: `UiService` no longer watches the portal to register legacy views per app or provide `os`, and `src/os.ts`, `src/views/index.ts` (V0.2 view collector), and the `views/garden` placeholder were removed; `/@<name>` now checks whether the `shell.person` slot is registered (`pages/index.tsx`). Isolated the remaining legacy support for Health — the sole remaining legacy view — into `src/legacy-health/` (registering into `main`, `.ui-root.v02` wrapper, remounting on locale change, `os` with `me`, `go`, `toast`, and localized `api` errors), documented at the file header as Health-only per the maintainer's 2026-11-20 decision to defer until Health is rewritten, verified item-for-item against stand-in tests. Trimmed `views/types.ts` to only the types needed by Health. Moved tile helpers `AppSignal` and `signalled` to `src/tile.ts`; re-exported `@pol/device`'s `shortName` from the package root; simplified `has()` to check only whether the app name is registered in `main`.
- Extracted non-Health modules out of `v02/`: localization (`i18n.js` and `l10n/` packs) to `src/locale/`, server error messages to `src/said/server.js`, record-kind descriptions to `src/perm.js`, update reload handling to `src/fresh.js`, and QR rendering plus viewfinder to `src/qr/` (exported as `@pol/ui/qr` replacing `@pol/ui/v02/ui`, typed in `src/qr.d.ts`). Left only Health's helpers in `v02/` (`lib/ui.js` scan sheet and clipboard, `address.js`, `frame.js`, four `ui/` re-exports), two pass-through shims (`lib/i18n.js`, `lib/fresh.js`) for Health's untouched imports, and the two base stylesheets.
- Deleted helpers used only by the legacy identity pages and settings section: `onWords`, `v02/lib/live.jsx`, `v02/lib/sigil.js`, and its parity tests. Moved `standInOs` into `legacy-health/testing.ts` (still re-exported from `@pol/ui/testing` for Health's local tests), dropped `ViewOs` from `testing.ts`, and removed one exemption-list entry.
- Pruned 55 unused Pol English strings from locale packs (`pol-identity`: 54, `pol-shell`: 1).
- Updated data-tree tests: with the kernel's DOM-rendering `renderView` removed, `test/tree/` parity checks now compare against the recorded HTML snapshot (`kernel-drew.json`), and dual-renderer tests now run `TreeView` alone.
- Scoped relaxed TypeScript checking strictly to Health and its local tests; updated `RenderSlot` docs to reflect its current role.

## 0.1.112 — 2026-11-21

- Pruned unused shared V0.2 code (P6b): deleted `art.js`, `avatar.ts`, `card-core.ts`, `city-off.js`, `image.js`, `inapp.js`, `json.js`, `keygate.js`, `outside.js`, `sign.js`, `stamp.js`, and `where.js` from `v02/lib/`; deleted `v02/file.tsx` (`useFile(os)`, `FileImage`), `v02/unsent.tsx`, and 16 unused widget re-exports under `v02/ui/` (retaining `alert-dialog`, `button`, `input`, and `sheet` for Health). Trimmed `lib/ui.js` down to `qr`, `lens`, `scan`, and `writeClip` (removing unused `short`, `when`, `download`, `stylesheet`, `qrIn`, `openLink`, inline-editing helpers `bindEdits`/`bindEdit`/`bindSay` and the document `pointerdown` listener, `MAP_ICON`, `openMap`, and `sigil`/`cityMark` re-exports); removed `firstPacks` and `namedIn` from `i18n.js`; removed `reach`, `reachHtml`, `sameDomain`, and `ICON` from `perm.js`; removed `learn`, `shownHost`, `ours`, and `hereHostname` from `address.js` (leaving `publicUrl` for Health). Trimmed `lib/live.jsx` to `Raw` for the legacy identity settings section, deleting unused `useTick`, `useFacts`, `Editable`, `later`, and their backing `select.js`, `reload.js`, and `placed.ts`; trimmed `frame.js` to `CHEVRON` for Health; removed `named`, `about`, `groups`, and `cachedRev` from `i18n.js`, `l10nReady` and community-pack `setCommunity` from `l10n/load.js`, and `whyName` from `said.js`. Stopped re-exporting `AppSignal`, `OsCity`, `OsCityWindow`, `OsRole`, `SheetMount`, `ViewOs`, and `signalled` from the root, and `EMPTY_CITY` from `testing`. Dropped dependencies `zod` (used only by the deleted `card-core.ts`) and `@pol/upgrade` (see below).
- Reduced legacy `os` to `me`, `go`, and `toast` — the only properties still used by the remaining legacy views (Health, the legacy identity settings section, and the Garden placeholder). Removed the city window (`city`), record helpers (`onBatch`, `versionOf`), files (`file`), naming (`name`, `who`, `seat`), app metadata (`title`, `manifest`, `app`), `circle`, tile `waiting`/`unread`, and the HTML-string sheet host (`os.sheet`, `src/sheet-host.tsx`, `v02/lib/sheet-core.js`). `useTile` now reads exclusively from the model's `tile` source, and `standInOs` in `testing` provides only `me`, `go`, and `toast`. Removed `v02/file.tsx` from the exemption list.
- Stopped registering the Upgrade wizard as a legacy view here: deleted `views/upgrade/index.ts` now that Upgrade ships its own UI plugin (`upgrade-ui` in `@pol/upgrade`). Stopped re-exporting `ViewOs` from the root and removed `src/index.ts` from the exemption list.
- `pages/`: deleted unused `ShellPages` and `headOf` left over after removing the temporary Workshop and Publish registrations.
- Locale packs: removed 35 unused Pol English strings (`pol-hall`: 3, `pol-push`: 6, `pol-services`: 5, `pol-shell`: 16, `pol-workshop`: 5, whose Chinese source strings no longer exist in the repo or the identity rewrite branch), plus 5 unused entries in `added.json` (Bulletin Board: 1, Health: 3, Podcast: 1) and their translations across all packs; `pol-identity` cleanup is deferred until the identity rewrite lands.
- Scoped the relaxed `tsconfig.json` strictly to Health, the legacy identity settings section, and its tests; switched V0.2 `.d.ts` sidecars, Health's four widget re-exports, locale-pack types, and the Garden placeholder to the root repo's strict compiler settings.

## 0.1.111 — 2026-11-21

- Deleted the legacy "Identity" settings view (`src/views/identity/`) and its tests, now registered into `hall.section` by `@pol/ui-identity`; updated comments in `hall` accordingly. Locale packs: added "Close" in `pol-identity`; removed obsolete `pol-shell` strings formerly used by those sheets ("Sign in", "Create identity", "Close", "Recovery key", "No identity on this device yet.") and unused "Name: …" strings on the `/me` row (now sourced from their native domains), regenerating the Traditional Chinese pack via `scripts/hant-words.ts`. Updated `README.md` to note the rewritten identity pages. Added English and generated Traditional Chinese translations in `pol-identity` for "PLC registration" and "Unregistered" (shown in the Identity settings section when an identity is unregistered).
- Deleted the transitional `DomPage` component (`src/dom-page.tsx`, `dom-page.css`, `./dom-page` export) now that all shell pages (home screen and identity pages) have been rewritten in dsh style (per `ARCHITECTURE.md`, to be removed alongside the last imperative DOM page).

## 0.1.110 — 2026-11-21

- Deleted the legacy Hackathon view `views/hack/` (main page, two event-page slots, deck reader) and its tests per the maintainer's 2026-11-21 decision to discontinue Hackathon (zumind 0167). Removed the `hack` domain from `catalog.json`, `meta.json`, `added.json`, and all 15 locale packs (regenerating Traditional Chinese via `scripts/hant-words.ts`), and switched `test/said.test.ts` to sample Curate strings. Kept the "Hackathon" record-kind label in `perm.js` since `hack/*` records still exist.
- Deleted the legacy Aide view `views/aide/` (chat and event/app readers) and its tests per the maintainer's 2026-11-21 decision to discontinue Aide (zumind 0167). Removed the `aide` locale domain and five Aide server (`server/aide.py`) error strings from `v02/lib/said.js`, keeping "No such task" and "Invalid request" which are shared with AI and transcription services.
- Deleted the legacy Podcast view `views/podcast/` (shows, episodes, RSS feed URL), its tests, and its exclusive helper `v02/lib/strip.js` (Garden keeps its own copy) per the maintainer's 2026-11-21 decision to discontinue Podcast (zumind 0167). Retained the `podcast` locale domain temporarily while Publish (`@pol/app-push`) still borrows its "Category" and "Edit" strings, and kept the "Podcast" record-kind label in `perm.js` for existing `pod/*` records.

## 0.1.109 — 2026-11-21

- Deleted the legacy Settings (City Hall) view `views/hall/` and its tests, superseded by `@pol/app-hall/client`.
- Added `@pol/ui/languages`: exposes available, selected, and fallback page languages, language switching, per-language coverage, and untranslated strings for the Settings UI plugin's `apply` flow; added `coverage.d.ts` under `v02/l10n` and `catalog`/`builtinPack` types in `load.d.ts`.
- Removed the unused Settings string "Other" from `added.json` (formerly used for recently signed records of unmapped kinds; per zumind 0166, every record kind now uses a specific category label rather than "Other").

## 0.1.108 — 2026-11-21

- Deleted the P1b transitional Workshop page `src/pages/workshop.ts` (`shell.workshop`) and its tests now that the Workshop UI plugin registers `/workshop` directly.
- Moved the Embassy "City Apps" view (`views/city-apps`) and its tests into Workshop's own package (`@pol/app-workshop/client`).

## 0.1.106 — 2026-11-21

- Deleted the legacy Log view `views/log` (`view.jsx`, three HTML-string sheets in `flows.js`, `page.js`, styles) and its tests, superseded by the dsh-style `@pol/app-log/client` (P3) where its styles now live. Added `kindOf` (mapping a record type to a human-readable category noun) to `@pol/ui/perm` types for the Log UI plugin. Removed the unused "Legacy" label from `added.json` (no longer rendered after zumind 0165; `hant-words.ts` retains existing orphan entries in generated English and Traditional Chinese packs).

## 0.1.105 — 2026-11-20

- Deleted the legacy Tape view `views/tape` (page, `flows.js`, `lib/ev.js`, `lib/tape.js`) and its tests, superseded by the dsh-style `@pol-market/tape/client` (P4) with `tape.css` moved into its own package.

## 0.1.104 — 2026-11-20

- When an app's UI plugin is still waiting on its model (while an older bundle is running on the device), its page no longer says "This app has no page.": if the registry will catch up automatically, it displays "Opening…" and swaps in the plugin page seamlessly once the new model arrives without a reload; if the update requests extra permissions awaiting user consent, it shows the same prompt as Workshop ("New version", "{version} requests additional permissions and awaits your approval") with a "Go to Workshop" button linking to the app's Workshop card to approve and update. Re-renders automatically on app install/uninstall, error, or pending-consent changes.

## 0.1.103 — 2026-11-20

- Added keyed standard hook `useTile(appName)`: exposes an app's home-screen tile state (`TileNow`: `waiting`, `label`, `unread`) backed by either its model's `tile` source or legacy `os.waiting`/`os.unread` calls, isolated per app so updates to one app do not invalidate snapshots of others. Replaced home-only `signals()` and `onSignals()` on `UiService` with `tile(name)`. Provided a default no-op `useTile` in `@pol/ui/testing`'s `standardKit`.
- When an app provides both a model `tile` source and legacy `os.waiting`/`os.unread` calls, the model's `tile` takes precedence; uninstalling an app resets its `useTile` to `undefined` (`test/signals.test.tsx`). The `os.waiting`/`os.unread` path in `UiService` will be removed in P6 once Aide and Curate migrate to models.

## 0.1.102 — 2026-11-20

- Deleted the legacy Live view `views/live` (its page, the HTML-string "Save to Archive" sheet and two event-page widgets in `flows.js`, and SVG seat rendering) along with its two tests, superseded by the dsh-style `@pol-market/live/client` (P4). Removed the unused Live string "Anonymous posting is not supported yet" from `added.json`.

## 0.1.101 — 2026-11-21

- Removed the `sleep` locale domain (`catalog.json`, `meta.json`, `added.json`, and all 15 locale packs) per the maintainer's 2026-11-21 decision to discontinue Sleep (zumind 0167), as no remaining code references it; kept the "Sleep" record-kind label in `perm.js` and the `os` domain for existing `sleep/*` records.
- Deleted the legacy Friends view `views/friends/` (`friends.tsx`, `view.jsx`, `flows.js`, `lib/pass.js`, styles), its tests, and its `friends.person` slot declaration per the maintainer's 2026-11-21 decision to discontinue Friends (zumind 0167). Removed the `friends` locale domain along with the English and Traditional Chinese translations for Passport's "This is a Friends code" message.
- Moved the Passport cover emblem `views/passport/zuzalu-emblem.png` into Passport's own package (`@pol/app-passport` under `src/client/`), removing the `views/passport/` directory; the image file itself is unchanged pending license confirmation from the maintainer.

## 0.1.100 — 2026-11-21

- Deleted the legacy Plaza view `views/plaza` (wall, layout/time/audio-duration helpers in `lib/`) and its two tests, superseded by the dsh-style `@pol-market/plaza/client` (P4). Dropped Plaza from data-tree parity tests since Plaza no longer emits a data tree.
- Updated React-layer tests (`ui.test.tsx`) to use an inline synthetic legacy view rather than borrowing a real app view as individual apps migrate out.

## 0.1.99 — 2026-11-21

- Declared `ui-city`'s three Component Factories (`SlotFactoryMap`: `city.bar`, `city.line`, `city.button`) in `dsh.ts` and exported `FactoryProps<Name>`.
- `pages/`: rendered the top bar and city line on data-tree pages (installed apps and Workshop) via `renderFactorySlot("city.bar" | "city.line")` instead of `DomPage`; `TreePageOptions.head` and `headOf` now pass top-bar props.
- Added "Internet connection required" to `pol-shell` in the English pack and regenerated the Traditional Chinese pack via `scripts/hant-words.ts`.

## 0.1.98 — 2026-11-21

- Deleted the legacy Garden view `views/garden` (editor, visitor page, twelve HTML-string sheets in `flows.js`, onboarding, name bar, import/export, styles) and its two test files, superseded by the dsh-style `@pol-market/garden/client` (P4). Retained a minimal no-op `garden.read` stub in `views/garden/index.ts` so the shell's legacy `readers` count still routes `/@<name>` until the shell checks `shell.person` directly. Deleted the now-unused `v02/lib/brands.js` (platform detection moved into Garden). Removed only the obsolete "Please unlock your identity first" string from `added.json` and the English/Traditional Chinese packs (Garden no longer pre-blocks signed-out users), keeping all other strings still used by the new UI.

## 0.1.97 — 2026-11-21

- Deleted the legacy Curate view `views/curate` (main page, three HTML-string sheets in `flows.js`, organizer sheet, two Events/Embassy slot fills in `fills.jsx`, and the count-only `curate.tile`) and its tests, superseded by the dsh-style `@pol-market/curate/client` (P4) whose model now supplies tile counts. Removed two unused Curate strings from `added.json` (the "Legacy" badge and its tooltip, dropped after zumind 0165).

## 0.1.96 — 2026-11-21

- Exported `defineStore` (dsh store declaration) from `@pol/ui/helpers` for UI plugins to declare shared or persisted UI state (such as in-progress drafts) on `store` at registration time. Documented in `README.md`, and updated shell page notes to reflect the rewritten `ui-notes` and `@pol/ui-kit/page-bar`.

## 0.1.95 — 2026-11-21

- Exported `defineStore` (dsh store declaration) from `@pol/ui/helpers` for UI plugins to declare shared or persisted UI state (such as in-progress drafts) on `store` at registration time, documented in `README.md`.
- Deleted the transitional Publish page `src/pages/push.ts` (`shell.push`) and its `registerPages` entry now that the Publish UI plugin registers `/push` directly.

## 0.1.94 — 2026-11-21

- Deleted the legacy Embassy view `views/embassy/` and its tests, superseded by `@pol-market/embassy/client`. Updated "City Apps" tests to stop reading legacy view slot declarations.

## 0.1.93 — 2026-11-21

- Deleted the legacy Social Layer view `views/sola` (main page, seven slot widgets across Events, Curate, and Embassy, and eight HTML-string sheets in `flows.js`) and its tests, superseded by the dsh-style `@pol-market/sola/client` (P4). Locale packs remain unchanged as the new UI reuses the same strings.

## 0.1.92 — 2026-11-21

- Deleted the legacy Sleep view `views/sleep` (including its worker, zip/SQLite `.js` readers, styles, and two test files), superseded by the dsh-style `@pol-market/sleep/client` (P4).

## 0.1.91 — 2026-11-21

- Added English and Traditional Chinese translations for the five strings on the "Identity unregistered" sheet: "This identity is not in PLC yet, so anything you write cannot be published for now.", "Recovery key", "Re-register", "Later", and "Registering with PLC…".

## 0.1.90 — 2026-11-21

- Deleted the legacy Passport view `views/passport` (`view.tsx`, `book.ts`, `passport.css`) and its tests, superseded by the dsh-style `@pol/app-passport/client` (P3). Left the cover emblem `views/passport/zuzalu-emblem.png` in place pending license confirmation from the maintainer.
- Pruned 11 unused strings from the `pol-passport` English locale pack (badge export, verification line, pasting another person's code, verify button, visa claim prompt, residency credential) and regenerated the Traditional Chinese pack via `scripts/hant-words.ts`.

## 0.1.89 — 2026-11-21

- Added English and Traditional Chinese translations for four new kernel error messages ("Identity is unregistered. Re-register first to continue.", "Registering with PLC, please try again shortly.", "Cannot reach PLC. An internet connection is required for this step.", "Recovery key does not match" in `said`'s `POL_SAID`) plus two shell strings ("Identity unregistered", "Registering with PLC").

## 0.1.88 — 2026-11-21

- Deleted the legacy Echo view `views/echo/` and its three test files, superseded by `@pol-market/echo/client`.
- Removed `keyStop` from `v02/lib/keygate.js` (and its re-export in `city-off.js`), which was used only by the legacy Echo view.

## 0.1.87 — 2026-11-21

- Deleted the legacy Health Desk view `views/health-desk`, superseded by the dsh-style `@pol-market/health-desk/client` (P4).
- Removed an unused `health-desk` string from `v02/l10n/added.json` ("Both roles have the same permissions; only admins can manage the roster", superseded by the variant ending with "; the roster is stored only on the backend"). Generated locale packs remain untouched (`scripts/hant-words.ts` preserves entries without a current source).

## 0.1.86 — 2026-11-21

- Added "Create identity", "Sign in", and "Close" to `pol-shell` in the English locale pack (used on the signed-out prompt sheet, matching existing `kernel` and `os` translations) and regenerated the Traditional Chinese pack via `scripts/hant-words.ts`.

## 0.1.85 — 2026-11-21

- `UiService` no longer owns `root` (P1b), which now belongs to `ui-layout`. Unmigrated legacy views register into `main` keyed by plugin name inside a `.ui-root.v02` wrapper that remounts on language change; `os.sheet(html)` bottom sheets mount into `shell.overlay` (`sheet-host.tsx`). Removed `surface()`, `leave()`, `person()`, `Place`, `Shown`, `root.tsx`, `overlay.tsx` (toast bar moved to `ui-layout`), and the `city.app` and `city.overlay` slots. Routed `os.go` and `os.toast` through `ctx.layout`.
- Added `@pol/ui/dom-page`: transitional `DomPage` component and `domPage(ctx, …)` registration helper to mount imperative shell DOM pages into `main` or `shell.overlay`, re-rendering from scratch on route change, updating in place while preserving scroll position on local events, and notifying layout upon render completion (`ctx.layout.later`, `landed`). Slated for removal once P2 rewrites those pages.
- Added `src/pages/`: registers shell routes with `ctx.layout` and `main` for legacy-view and data-tree pages — Settings, `/me`, Settings sections, the two Upgrade pages, Passport (forwarding invite URLs to Passport first), `/@<name>` (declaring `shell.person`), Workshop (returning automatically once a requested app finishes installing, moved from `apps/web/src/shell/`), Publish, and the app data-tree fallback `shell.app` (rendered with `TreeView` under `ui-city`'s imperative top bar).
- Removed `city` (`useCity` belongs to `ui-city`) and `toast` (`ui-layout`) from standard hooks; exported `sourceOf`, `EntryProps`, `SlotScopeAdapter`, `StandardSourceBinding`, `usePanelInfo` on `GlobalStandardProps`, and session-scope types (`SlotScopeTargetMap`, `SessionStandardProps`). Stopped installing the unbound placeholder session scope in `ui-renderer` (`ui-city` installs the real one). Added `usePanelInfo` to `standardKit` in `@pol/ui/testing`.
- Registered `events.tile` and `curate.tile` (badge counts and dots) into `shell.overlay` after removing `city.overlay`, restoring pending-review counts on the home screen.
- Isolated temporary Workshop and Publish page registrations in `src/pages/workshop.ts` and `src/pages/push.ts` (one line each in `registerPages`) for clean removal once both plugins self-register.
- Updated comments in `v02/lib/live.jsx` and `ui.js` to reference `main` and `shell.overlay`; stopped exporting `failedLine`.

## 0.1.84 — 2026-11-21

- Deleted the legacy Events view `views/events` (and its two test files), superseded by the dsh-style `@pol-market/events/client` (P4), along with `events.tile` in the overlay (tile counts and dots now come from the Events model's `tile`). Dropped the deleted Events data-tree page from `test/tree/same-html.test.tsx`.
- Removed three unused `events` strings from `v02/l10n/added.json`: the "Legacy" badge, its tooltip, and "Go to source page" (no longer rendered after zumind 0165); generated locale packs remain untouched.

## 0.1.83 — 2026-11-21

- Assigned a dedicated label to every Pol-signed record category in Signed Records, eliminating "Other" and falling back to the raw type name when unmapped (zumind 0166).

## 0.1.82 — 2026-11-21

- Deleted the legacy Local Transfer view `views/local` (V0.2 `flows.js`, `view.jsx`, styles, `lib/geohash.js`) and its tests, superseded by the dsh-style `@pol-market/local/client` (P4). Switched the unmigrated-view fixture in `test/ui.test.tsx` to Plaza.

## 0.1.81 — 2026-11-20

- Deleted the legacy Archive view `views/archive` (and its tests), superseded by the dsh-style `@pol-market/archive/client` (P4). Dropped the deleted Archive data-tree page from `test/tree/same-html.test.tsx`.
- Removed three unused `archive` strings from `v02/l10n/added.json`: the "Legacy" badge and two legacy-item explanations (no longer rendered after zumind 0165); generated locale packs remain untouched.

## 0.1.80 — 2026-11-20

- Deleted the legacy "Services" settings view `views/services` (and its tests), superseded by the dsh-style `@pol/app-services/client` (P3).

## 0.1.79 — 2026-11-20

- Removed the "Legacy" badge and explanatory notes across Events, Curate, Archive, and Log; events carried over from V0.2 now accept registrations normally (zumind 0165).

## 0.1.78 — 2026-11-20

- Added two "Registering with PLC" strings (`pol-upgrade`) to the English and Traditional Chinese locale packs.

## 0.1.77 — 2026-11-20

- Settings › Data: switched byte formatting (`fmt.bytes` in `v02/lib/i18n.js`) to base-1000 units. Previously it divided by 1024 while labeling units as MB/kB, rendering a 200,000,000-byte city quota as "190.7 MB" instead of "200 MB".
- Passed the full quota sentence to localization as "{used} used of {quota}" while keeping the used amount bold, fixing awkward word order in Chinese where the number previously sat outside the translated phrase. Removed the obsolete fragment from the English and Traditional Chinese packs.

## 0.1.76 — 2026-11-20

- Health and Health Desk: select the backend URL based on page origin (`@pol/app-kit/views/health-backend`) — `zuchiangmai.com` connects to production while other hosts use the dev backend, with `VITE_HEALTH_BACKEND` still overriding.

## 0.1.75 — 2026-11-20

- Renamed `@pol/ui/kit` to `@pol/ui/helpers` (`fmt`, `withSaid`, `PAGE_VERSION`) and moved `Chevron` to `@pol/ui-kit/chevron`. Updated `README.md` and `docs/frontend-standards.md` so UIs are designed directly against dsh-style React and `docs/frontend-standards.md` rather than treating V0.2 as a reference (maintainer decision 2026-11-20).

## 0.1.74 — 2026-11-20

- Declared dsh `main` and `shell.overlay` slots at the root, preferring an app's own `main` page over legacy views; added `provideRoot` supplying standard hooks (`useMe`, `useCity`, `useApps`, `useLink`, `useName`, `useFile`, `toast`, with `go` on `ui-layout`); wired model `tile` state onto home tiles; switched name resolution to `ctx.names`; made `locale`'s `t` fall back to the shared `os` domain; added `@pol/ui/kit`, `@pol/ui/testing`, and `MainProps`; deleted the legacy Bulletin Board and Water Clock views along with `perf.js`; rewrote authoring docs around building dsh-style apps (P0b).

## 0.1.73 — 2026-11-20

- Extracted the widget library into `@pol/ui-kit` (`packages/client/ui-kit`): 18 components under `src/v02/ui/`, `host.ts`, `zone-country.ts`, `src/v02/unsent.tsx`, `src/tree/figures.tsx`, plus avatar dependencies `src/v02/lib/avatar.ts` and `src/v02/garden/avatars/notionists.json`, leaving re-export shims at the old paths so unmigrated views require no edits. Moved `radix-ui`, `cmdk`, `react-day-picker`, and `@dicebear/core` to `@pol/ui-kit`. Delegated legacy route resolution (V0.2 paths and routing unknown `os.go` targets to Workshop) from `UiService` to `ctx.layout` and removed `oldPath()`. Pointed two CSS imports in the Events manage view directly at `@pol/ui-kit` and added `ui-layout` to the Hackathon view test setup.

## 0.1.72 — 2026-11-20

- Registered the Upgrade view via a one-line lazy loader in `src/views/upgrade/index.ts` importing `@pol/upgrade/client`, type-checked under the root repo's strict `tsconfig.json` (`files` list) and excluded from this package's relaxed `tsconfig.json`.
- Taught `os.go` to recognize `upgrade` and `recover` as built-in shell routes (`POL_PAGES`) instead of treating `os.go("recover")` as an uninstalled app and redirecting to Workshop.
- Strings: added the `pol-upgrade` domain (`en.json`), two strings for the third sign-in option in `pol-identity`, and the `upgrade` domain in `added.json` for six step-table strings (three new, three shared with new-identity onboarding). Regenerated Traditional Chinese via `scripts/hant-words.ts` and added `packages/upgrade/src/client` to `scripts/shell-words.ts` sources.

## 0.1.71 — 2026-11-20

- Upgraded the three dsh packages to `0.2.2-rc.5` (`next` tag) and added two modules matching dsh conventions. `@pol/ui/renderer` (`ui-renderer`): mounts the dsh renderer at the root with `ctx.slots` as the dsh slot registry and `ctx.uiRenderer` as the mount surface, installs a sessionless scope, and logs crashed slot entries. `@pol/ui/locale` (`locale`): exposes `ctx.locale` where `bind(domain)` wraps V0.2's `domain(name)`, loads locale packs, increments `revision` and emits `locale/change` on load or language switch, and installs the dsh locale facet so components registered with `locale: "<domain>"` receive `t`. `UiService` now injects `slots`, `uiRenderer`, and `views` instead of calling `ctx.isolate("slots")`, keeping its public API intact. Switched to dsh's native types (mapping `@deepseek-ai/cordis` to Pol's Cordis in both `tsconfig` files), eliminating narrow wrapper interfaces and `as never` casts at root, toast, and sheet registrations. Added `@pol/ui/modules` (`uiModules`).

## 0.1.70 — 2026-11-20

- Health and Health Desk: when an updated app requests new signing permissions that have not yet been granted, denied write requests now explain that signing permission must be re-approved and show an "Authorize" button linking directly to the app's Workshop page (`/workshop/health`, `/workshop/health-desk`) instead of saying "Write permission was revoked; restore it on the app card".

## 0.1.69 — 2026-11-20

- Health: added "Manage data" as the first item under "More → Data sources". Lists sources first (manual entry, lab photo scan, Apple Health, WHOOP, lab, etc., with import counts); tapping a source lists individual imports newest-first with current row count and latest values, allowing deletion of a single batch or all data from that source at the bottom (double confirmation, irreversible). WHOOP supports delete-all plus disconnect only (since sync re-fetches recent days). Deletion runs the existing wipe path across rows, full-text index, and daily aggregates while leaving import tombstones so deleted lab results are not re-ingested. Listed all supported devices and sync status under "Data sources": WHOOP always appears (showing "Not enabled" without a connect action if the city lacks a relay, or last sync time when connected), and Apple Health shows last import time or "Not imported". Added English and Traditional Chinese translations.
- Health: reconnected WHOOP and lab photo scanning to the V0.2 backend (`PROD` in `lib/health/config.ts`, `https://api-dev-mirobody.4seas.xyz`, overridable via `VITE_HEALTH_BACKEND` in dev builds as well). Previously `lib/net.ts` rejected both as unsupported by the host and hid their UI. Note: the backend must include Pol's origin in `HEALTH_ORIGINS` to accept requests.
- Health: deferred reading data sources on the "More" tab until the database finishes opening, fixing an empty Apple Health status row when queried too early.
- Reconnected Health and Health Desk to the Health backend (following V0.2 APIs in `lib/net.ts` and `health-desk/lib/health/desk/`): requests use identity-signed envelopes, identity QR codes appear only after public-key registration, and results are fetched from the backend inbox rather than city `health/result` or `desk/*` records. Added backend verification of presented identity QR codes for authorized Desk operators, and dropped unverifiable staff results from the inbox after 24 hours so they do not block newer items.
- Health no longer reads legacy V0.2 databases, sealed boxes, or draft stores left on the same origin (`lib/former.ts` removed); databases always open keyed by the user's DID. Removed the "Not enabled in this city" branch and `offers` check now that the backend is always configured, unconditionally listing WHOOP, lab photo scanning, and lab results. Removed unused add-by-DID from Health Desk.
- Health: added a "Use here" action on the "Already open in another tab" screen (`db/handoff.ts`), asking the active tab over `BroadcastChannel` to finish any in-flight import/export and yield the database (switching the yielding tab to "Continued in another tab" with an option to reclaim it, or prompting the user to close a frozen background tab after 5 seconds without a reply).

## 0.1.68 — 2026-11-20

- Added `@pol/ui/tree` (zumind 0160, P5a): `TreeView` renders third-party app data trees in React with HTML output and event behavior identical to the kernel's `renderView` while preserving focus, selection, scroll position, and pagination state across re-renders (parity tests in `test/tree/`); `Icon`, `Qr`, and `Sigil` render the kernel's three graphic primitives. Not yet wired into the shell.

## 0.1.67 — 2026-11-20

- Restricted name resolution to query only the card projection `v02-site/card` (zumind 0159) rather than fetching every projection in the city; listed legacy projections (such as `v02-ev/event`) on the Log page under the record kind they represent with a "Legacy" badge.

## 0.1.66 — 2026-11-20

- Added English and OpenCC-generated Traditional Chinese translations for new sign-in, create-identity, and save-recovery-key strings.

## 0.1.65 — 2026-11-20

- Redesigned the wide-screen Passport layout (`views/passport`): the booklet opens flat as a two-page spread scaling with the viewport up to 660 px tall, scaling typography and stamps proportionally via `--pf-u`. Printed holder details on the inside front cover so the opening spread pairs "Holder · City" without blank filler pages, and paired a left-hand final page with the inside back cover. Added left/right page-turn arrows with subtle page-edge lift on hover and direct `←` / `→` keyboard navigation without focusing the booklet first. Replaced pagination dots with spread labels: raised active spread, omitted blank pages, hidden when only one spread exists, single-line horizontal scroll with faded edges keeping the active spread centered, and a ribbon marker separating departed cities from current ones. Multi-page jumps riffle smoothly in just over a second, and the presented credential card renders larger and centered.
- Preserved the mobile layout while restoring vertical spacing between short name, visa count, and the two footer lines that an overly specific reset rule had collapsed.

## 0.1.64 — 2026-11-20

- Garden visitor page: wrapped uploaded custom sites in a sandboxed iframe matching V0.2's `PlotFrame`.

## 0.1.63 — 2026-11-20

- Settings › Cities: displayed `…` instead of `0 records` under a city's "Local data" until record counting finishes, matching the "Data" section.

## 0.1.62 — 2026-11-20

- Pointed sandboxed Garden custom-site iframes at the host's `/.well-known/pol-garden/site/<name>/` path.

## 0.1.61 — 2026-11-20

- Moved new Settings › Cities strings into V0.2 City Hall's `hall` domain (`added.json`) so `scripts/hant-words.ts` generates both Traditional Chinese and English packs — fixing Simplified Chinese fallback on Traditional Chinese UIs when those strings lived in `pol-hall`.

## 0.1.60 — 2026-11-20

- Added the "Cities" section and per-city detail page in Settings (zumind 0157), with new strings under `pol-hall`.

## 0.1.59 — 2026-11-20

- New Passport view (`views/passport`): a horizontally flipping booklet turning one bending page at a time under finger drag and opening as a two-page spread on wide screens, bound in Zuzalu dark green with its emblem. A ribbon bookmark opens directly to "Now": departed cities sit to its left on aged paper and faded ink with start and end dates, while current cities show an open-ended date line. Each page carries a single action: "Present" for current cities and "Enter city" for invitations.

## 0.1.58 — 2026-11-20

- Settings › Identity verification page: changed the input placeholder to "Paste or enter your full recovery key", dropping mention of the last 6 characters, and updated English and Traditional Chinese locale packs.

## 0.1.57 — 2026-11-20

- Switched Traditional Chinese UIs to Mainland terminology with glyph-only conversion (maintainer decision 2026-11-20, zumind 0155): convert all Simplified Chinese source strings via OpenCC using Taiwan character forms without substituting Taiwan regional vocabulary (for example, keeping Mainland terms for "View", "File", and "Device" rather than Taiwan variants). Retained only strings with Hong Kong-specific glyph differences in `zh-Hant-HK`.

## 0.1.56 — 2026-11-20

- Fixed long URLs under Echo's "Start tracking" overflowing the card and clipping the remove `×` button on mobile; URLs now wrap inside their chip while keeping `×` visible.

## 0.1.55 — 2026-11-20

- Restored readable badge text color on Plaza's "Ongoing" tag next to dates (previously low-contrast gray text on blue), and fixed unreadable gray count text on active filter pills on the Events home page in both light and dark themes.

## 0.1.54 — 2026-11-20

- Eliminated text truncation at mobile widths: moved Embassy page subtitles onto their own line below headings, displayed the full city name in the Archive top bar, and showed complete app descriptions in "City Apps".

## 0.1.53 — 2026-11-20

- Health: hid services unavailable on the host (lab photo OCR, WHOOP, lab results), enabled editing and deleting manually logged values, and renamed "Code" to "ID". Sleep: standardized "Apple Health" naming, unified duration formatting, and hid sleep stages with no data. Restricted built-in views strictly to official Pol apps even if a third-party app shares the same name. Renamed "Code" to "ID" in the Health Desk search box as well.

## 0.1.52 — 2026-11-20

- Embassy: updated invite links to state accurately "Valid for one person until used or revoked", removed single-option headcount and expiry selectors, simplified the invite modal to just the QR code and "Copy link", deduplicated autosave signatures when content is unchanged, unified terminology across pending review, per-applicant review, and services & keys, dropped "Residency" and zero counts, kept a single primary button on the city-entry page, and allowed city names to wrap. Events: showed rejection reasons to organizers on rejected events with management actions trimmed to duplicate, delete, or cancel; cleared form validation errors upon correction; prevented start/end times from stacking vertically; unified approved status wording as "Published" across Events and Curate; removed duplicate "Hosted by you" badges in lists. Friends: added "Copy my code", consolidated QR scanning into a single entry point, and hid the city filter when only one city exists. Renamed the signed-records page to "Signed records" with plain-language category names.

## 0.1.51 — 2026-11-20

- Localized app API errors into the viewer's language before display (`said/withSaid`), replacing untranslated developer messages with user-friendly fallbacks such as "This action is not supported yet". Automatically inserted spacing around Latin words and numbers interpolated into Chinese sentences (e.g. "Zuzalu ChiangMai has not enabled…", "676 ms"), standardized time-of-day formatting without leading-zero hours, and added spacing after "iPhone" and "Android" in Sleep export instructions.

## 0.1.50 — 2026-11-20

- Water Clock: simplified the main view to load duration, network vs. local source, typical timings by category, and speed test, tucking developer timelines, budget markers, and request paths under "Details"; showed the page version instead of locale tag under "Version". Health: removed "Coming soon" teasers and explained phone migration concisely on the identity QR card. Curate: removed "Send to this city" from detail footers. Sleep: switched wide screens to a single column when nobody in the city has shared data, avoiding large blank areas. Echo: wrapped long names instead of truncating. Health Desk: displayed the full app title even on the unauthorized state.

## 0.1.49 — 2026-11-20

- Garden: allowed choosing a handle inline on the "Address" row of the publish confirmation dialog, enabling publish only when the handle is valid and available. Podcast: condensed the missing-subscription-service notice to a single line.

## 0.1.48 — 2026-11-20

- Bulletin Board: formatted today's events in each event's own time zone matching Events' style (annotating the time zone only when it differs) and hid zero-count today's arrivals. Live: showed the thought composer only to users permitted to post, without an anonymous option. Displayed "Configure" only when the city host actually runs the service, otherwise stating simply that the city has not enabled it. Grouped Aide conversations by day ("Today", "Yesterday", date). Replaced the Social Layer page with the new React implementation.

## 0.1.47 — 2026-11-20

- Curate: removed per-row "Approved" badges on the calendar, stopped repeating event counts in list headers, hid category filters when only one record type exists, wrapped subtitles and city names without truncation, and showed "Offline" in the sidebar only when offline. Echo: displayed a single "Not tracked" label for untracked events instead of rows of zeros and dashes, kept one primary "Start tracking" button in the header, listed only platforms with configured keys, and wrapped event and city names. Hackathon: showed simply "No projects yet" when count is zero. Sleep: hid the gauge dial when no score is present. Health: hid LOINC codes on selected metrics and limited weight units to `kg` and `lb`. Health Desk: wrote out the full title and avoided mentioning "backend" in roster notes. Settings › Services: labeled city-provided sources with the city name rather than host URL.

## 0.1.46 — 2026-11-20

- Embassy "City profile": restored the V0.2 "Address & visibility" card containing only the "Make this city public" toggle (with V0.2's original wording, omitting short name and primary domain). English and Traditional Chinese packs: changed the city switcher prompt to "City name or URL" and removed "URL of another city" (zumind 0153).

## 0.1.45 — 2026-11-20

- "Services & keys" now lists only services actually running on the city host — showing "This city's host is not running any services that require keys." when none exist rather than listing items that fail on click — and standardized Pol's Traditional Chinese term for "key" to Mainland usage.

## 0.1.44 — 2026-11-20

- Embassy: declared the `embassy.apps` slot required to render "City Apps", renamed the overview "Tasks" card to "Pending", and replaced the persistent bottom-left "Connected to relay" indicator with an offline-only "Offline" status. Standardized Pol's own Traditional Chinese vocabulary to Mainland terms for "review" and "default".

## 0.1.43 — 2026-11-20

- Added "City Apps" under Embassy's "City" group: one row per app with "Install by default" and "Delist" toggles restricted to coordinators, preventing delisted apps from being set as default-installed.

## 0.1.42 — 2026-11-20

- Added an entry-mode selector ("Review individually" / "Direct entry") with a one-line explanation at the top of Embassy › Entry, removing the unimplemented "Residency program" and "Application link" buttons. Added city-log descriptions: "Switched to direct city entry upon application" and "Switched to individual review of city entry applications".

## 0.1.41 — 2026-11-20

- Reorganized Embassy into a categorized admin workbench (per maintainer direction on 2026-11-20: "like a back-office configuration workbench handling tasks category by category"): replaced V0.2's "Operations / Governance" split with grouped left-sidebar navigation — Overview; People (Entry, Residents, Permissions, Coordinators, Proposals); City (City profile, City rules); Host (Services & keys); Records (City log) — and a mobile bottom bar of Overview, Entry, Residents, and All (grouped by section). Renamed "Today" to "Overview", and restricted "Services & keys" to services actually present on the host, hiding unimplemented public directory, custom server, and sister-city sections.

## 0.1.40 — 2026-11-20

- Archive "Add media": showed the "Add N items" button immediately upon typing and converted "Private" into a toggle matching "AI organize". Formatted event headers in Archive and "Up next" in Plaza in the event's time zone, showing `(GMT+07:00)` only when it differs from local time. Eliminated text truncation on Plaza with uniform-height wrapping cards, rendered imageless links on both Plaza and Event media sections as compact single-line rows (title + URL) instead of tall blank blocks, and removed redundant "Link 1 / Note 1" labels duplicating section headers on Archive event pages.

## 0.1.39 — 2026-11-20

- Embassy "API keys" card now lists only the two services present on the city host (DeepSeek, Soniox) with host-reported status, shows a checking state on the "Test" button, closes the input upon successful configuration, and reads broken-key warnings on "Today" from host status. City log now records "{what} switched back to host key" when reverting to the host key.

## 0.1.38 — 2026-11-19

- Events: showed "Canceling…" and "Restoring…" button states during status changes, removed duplicate explanation text inside the cancel confirmation dialog, dropped the misleading "Cancel & delete" heading on the "More" card, noted "A city curator or coordinator can remove you in Curate" on the primary organizer row, removed "Send to this event" beneath the RSVP button, hid "0 registered" on the overview when empty, stopped action buttons from overlapping cover dates on create/edit pages, and displayed city, visibility, and organizer directly on the edit page instead of repeating "Cannot be changed" three times. Bulletin Board no longer shows "Today's notices 0" on days without notices. Kept all six attendee filter tabs always visible (per maintainer decision 2026-11-09).

## 0.1.37 — 2026-11-20

- Removed the four Workshop category tab labels ("Events", "Records", "Spaces", "Tools") from the Traditional Chinese locale pack now that Workshop 0.2.20 lists all apps in a single flat list.

## 0.1.36 — 2026-11-19

- Removed two Workshop install-card strings ("Install {title}", "Uses no services and does not sign as you.") from the Traditional Chinese locale pack now that clicking "Install" in Workshop 0.2.19 installs immediately without a confirmation card (zumind 0150).

## 0.1.35 — 2026-11-19

- Auto-dismissed bottom confirmation toasts after 2.4 s or on navigation, kept error toasts for 6 s across navigations, and cleared stale toasts on navigation when background-tab timers fire late.

## 0.1.34 — 2026-11-19

- Removed the non-persistent "Applications" card from Embassy › City profile, and added plain-language install-prompt descriptions for city governance records: "Apply to enter cities, admit residents, and appoint or remove roles as you", "Issue city entry invitations as you", and "Edit city name, bio, and emblem as you".

## 0.1.33 — 2026-11-19

- Standardized sync status copy in Settings › Data ("1 unsent record · 1 unsent file · 2 rejected", or "Up to date" when fully synced) and unified per-record badges from "Unsent / Delivering" to "Unsent / Sending".

## 0.1.32 — 2026-11-19

- Assigned distinct React keys to Live, Archive media, and Echo slot children on public event pages, silencing the "Each child in a list should have a unique key" warning.

## 0.1.31 — 2026-11-19

- Locale packs: added English and Traditional Chinese translations for the three new city-switcher strings ("URL of another city", "Go", "This URL is not a city").

## 0.1.30 — 2026-11-19

- Traditional Chinese: preserved Mainland terminology for "Community Calendar" via the override table in `scripts/hant-words.ts` instead of substituting the Taiwan regional term for "community".

## 0.1.29 — 2026-11-19

- Events home: placed "Community Calendar" (renamed from "Calendar") ahead of "Your Events" as the default tab (per maintainer direction: "Show Community Calendar before Your Events"), while remembering "Your Events" on the device when selected.
- Showed the "Times shown in GMT…" banner above Community Calendar only when the device's time zone differs from the city's.
- Log: categorized legacy records preserved by the city on behalf of un-upgraded authors under their underlying record types with a "Legacy" suffix (`ev/event` Legacy, `tape/part` Legacy, etc.) — both in rows and in the left type filter — instead of listing over a thousand rows as raw `v02/as`.
- Displayed the city's name instead of its truncated DID suffix on city-signed records (open-entry admissions, role appointments, imported events), replacing entries like "…rub7kl admitted" in Embassy's City log.

## 0.1.28 — 2026-11-19

- Health: ran SQLite `PRAGMA quick_check` before opening the database; if the check fails or the file is unreadable, refused to open or write to it and displayed "Local database may be corrupted" (with an English translation only, given the rarity), preventing further writes into a corrupted database.

## 0.1.27 — 2026-11-19

- Hashed identity IDs with SHA-256 before drawing sigils (`v02/lib/sigil.js`), matching the kernel's `<sigil>` algorithm used for shell avatars and in-app sigils. Previously Pol DIDs were parsed as V0.2 hex public keys, producing mismatched bytes between home-screen avatars and sigils in Settings cards, Friends, and Garden. Added workspace dependency `@pol/zu` for `sha256` and a parity test asserting identical SVG output.

## 0.1.26 — 2026-11-19

- `kindOf` ("Recently signed" in Settings): mapped Pol's `city/*` records (roles, invitations — formerly `polis/*` in V0.2) to the localized "City" label instead of raw `"city"`.

## 0.1.25 — 2026-11-19

- `hall`: structured the Settings shell after V0.2 City Hall with a left sidebar of Profile card (linking to "Identity"), Language, Data, Apps, and dynamic `hall.section` entries (Identity at order 0, Services at 10) with continuous sidebar dividers. Data displays city quota and usage, sync status (unsent records/files and rejected items), recovery from the city server, persistent-storage toggle, the three most recently signed records, and "All signed records…". Apps shows the installed count and opens Workshop. Subpages within a section (such as Identity's recovery key) keep a back arrow to the parent section even on wide screens.
- Added `identity.section` view: profile card, recovery status, link new device, collapsible advanced DID and public key with copy actions, and two-tap local sign-out (blocked with an explanation when the recovery key exists only on this device). Simplified the recovery-key page to a single primary action, "Save to password manager", using a username/password form (DID + recovery key) to trigger browser credential saving, followed by autofill verification before deleting the local copy.
- Added `services.section` view: per-service source selector ("Auto (…)" showing the active provider), per-provider cards listing applicable keys (showing only configured state and target hosts), a separate "Other keys" card for unattached keys, and `.env` import tucked under `⋯`.
- Locale packs: added English and Traditional Chinese translations for new Identity and Services strings (`pol-identity`, `pol-services`) and new V0.2 `hall` strings in `added.json`.

## 0.1.24 — 2026-11-19

- `os.name(who, fallback)`: fell back to the shortened DID when the provided name is an empty string rather than rendering blank space (fixing prompts like "Send text to  " for nameless peers in Local Transfer).
- Restored Local Transfer's V0.2 description "Send files and text to nearby devices, end-to-end encrypted" now that transfers are end-to-end encrypted, removing the interim string from `added.json` and locale packs.
- Kept the V0.2 Local Transfer view, clarified LAN peer discovery in docs, and added tests covering nearby peer listing, room-code switching, received-item history, and sending files to a peer.

## 0.1.23 — 2026-11-19

- Added translations across locale packs for Health's updated description (`manifest.about`).

## 0.1.22 — 2026-11-19

- Exported `@pol/ui/perm` exposing V0.2's human-readable record-type `describe` helper for Workshop permission prompts.

## 0.1.21 — 2026-11-19

- Traditional Chinese: fixed the Traditional Chinese character for "clock" in "Water Clock" (V0.2's locale pack had used a homograph meaning a wine vessel or surname).
- Added English and Traditional Chinese translations for Embassy, Events, and Local Transfer descriptions in Workshop (keeping V0.3-specific copy where V0.2 descriptions referenced features not yet in V0.3).
- Added English and script-generated Traditional Chinese translations for new Workshop strings: "System components", "Can store {n} file types", and names of bundled Pol capabilities (Host link, Variables, Sync, City, App registry, Projections, Slots, Data, Files, Clock, Service registry, UI, Confirm dialog, Signing, Records, Link, Random).

## 0.1.20 — 2026-11-19

- Events page: redirected legacy event URLs (V0.2 event IDs or city-retained legacy paths) to the superseding record when the event has been replaced.

## 0.1.19 — 2026-11-19

- Updated three Upgrade page strings in the English and Traditional Chinese locale packs.

## 0.1.18 — 2026-11-19

- Synced Health and Health Desk views with V0.2 (`sibian-os`) changes through 2026-11-19: imported the missing `health.css` stylesheet (previously leaving Health unstyled); treated "Records" and "More" as bottom-nav root tabs without a top back button; returned to "Records" when backing out of a metric detail selected from "Records" and to the referring page elsewhere; mounted bottom sheets and alert dialogs on the app root above the bottom navigation bar; kept "More" usable when the database is unavailable or locked while disabling DB-dependent actions and prompting a reload on slow retries; added "Privacy notice" under "More → About"; formatted body-composition deltas as "vs. last ↓ 0.2" and drew trend lines (with points and date range) only once at least 3 measurements exist; prevented lab-report date inputs from overflowing cards.
- Shared widgets: added `closable` to `Sheet` (preventing dismissal mid-import), added `container` to `AlertDialog` (defaulting to Pol's portal container), and prevented date/time inputs from overflowing containers (`field.css`).
- Locale packs: backfilled Spanish, French, Hindi, Portuguese, Russian, Korean, and Thai translations for Health (552 machine-translated strings per language), plus English and Traditional Chinese for new strings.

## 0.1.17 — 2026-11-19

- Archive audio player now fetches segment files by CID (`os.file`); when an audio file was not preserved from V0.2, displays "The audio file for this recording was not preserved; the transcript remains available." while keeping waveforms, markers, and transcripts intact. Added `useFileState` to distinguish missing files across all peers while fetching.

## 0.1.16 — 2026-11-19

- Events: routed previously shared V0.2 links (`/events/<legacyId>`, including subpaths like `/manage`) to the event's current page instead of falling back to the calendar home.

## 0.1.15 — 2026-11-19

- Resolved display names in priority order: user's own profile card (`site/card`) → city-retained legacy card → Garden name → shortened ID, re-querying whenever cards, legacy records, `v02/from`, or Garden names change (fixing names previously stuck unresolved after an initial miss).
- Badged V0.2-retained events, archive items, notices, and curated events as "Legacy" (with hover tooltips explaining city retention from V0.2): replaced the event registration box with "This event comes from an earlier version and its organizer has not upgraded yet, so registration and management are unavailable here." (plus "Go to source page" for imported events), noted read-only status on legacy archive items, hid review/delete/organizer-change controls in Curate, and hid retraction on legacy Bulletin Board notices.

## 0.1.14 — 2026-11-19

- Added 45 Workshop (`pol-workshop`) strings to the built-in English locale pack and regenerated the Traditional Chinese pack.

## 0.1.13 — 2026-11-19

- Added Pol's own strings (`pol-…` domains, 212 strings) to the Traditional Chinese (`zh-Hant`, `zh-Hant-HK`) locale packs via `scripts/hant-words.ts` using OpenCC from Simplified Chinese source (matching V0.2's pipeline without touching V0.2 domains), eliminating mixed Simplified/Traditional text for Traditional Chinese readers.

## 0.1.12 — 2026-11-19

- Added four Upgrade page strings to the built-in English locale pack.

## 0.1.11 — 2026-11-19

- Added `appTitle(app, fallback)` to `@pol/ui/words` to localize installed app names from V0.2 locale packs, wiring `os.title()` in views through it as well.

## 0.1.9 — 2026-11-19

- Added `./words` (`src/words.ts`): lets the shell and bundled Pol plugins obtain domain-scoped `t` and `fmt`, subscribe to locale/pack changes via `onWords`, and switch languages without reloading via `applyLanguages`, sharing a single page-wide locale state with `v02/lib/i18n.js`.
- Added `applyPrefs` (prefixed `pol:`) to `v02/lib/i18n.js` to persist preferences, recompute the fallback chain, and reload locale packs in place; wired `chooseLang` in `v02/l10n/pick.js` to use it so "Settings → Language" switches without a page reload unless pack loading fails. Added `i18n.d.ts` for strict callers.
- Added author-translated English strings (`packs/en.json`) for new shell and plugin copy across `pol-shell`, `pol-identity`, `pol-passport`, `pol-push`, `pol-services`, and `pol-hall`.
- Resident public pages (`/@<name>`): added a root `shell.person` slot rendered by whichever app supplies a reader view (Garden's `garden.read`), exposing `ctx.ui.person(sub, place)` and `hasPerson()` to the shell.

## 0.1.8 — 2026-11-19

- Exported `./v02/ui` (`src/v02/lib/ui.js`) providing QR generation (`qr`) and camera viewfinder (`lens`) for the shell's "Link new device" flow.

## 0.1.7 — 2026-11-19

- Added legacy `log` (V0.2 Log) and `hall` (V0.2 City Hall language and data sections) views for the bundled `app-log` and `app-hall` plugins.

## 0.1.6 — 2026-11-19

- Added V0.2 `os.waiting(n, label?)` and `os.unread(on)` so views can report pending-action counts and unread indicators per app via `ui.signals()` and `ui.onSignals` (rendered as red badges and dots on home-screen icons and cleared on uninstall); mirrored on `standInOs`.
- Exported `@pol/ui/fresh` wrapping V0.2's `fresh.js` (reloading on new versions only during idle moments) so the shell shares the same `hold` lock as views.

## 0.1.5 — 2026-11-19

- `README.md`: added a "City Services" section documenting how app logic checks availability, calls city host services, and surfaces failures to views, and trimmed the "Not Yet Implemented" list to the remaining unmigrated items.

## 0.1.4 — 2026-11-19

- Health: ported the full V0.2 app and supporting libraries (`src/views/health/`), keeping the encrypted SQLite database in its existing V0.2 OPFS location without migration or re-encryption so existing V0.2 users on the same origin retain their data. Matched V0.2 dependency versions: `@aztec/sqlite3mc-wasm` 5.3.0, `onnxruntime-web` 1.31.1, `@huggingface/tokenizers` 0.2.0, `fflate` 0.8.3.

## 0.1.3 — 2026-11-19

- Bundled V0.2 views for Bulletin Board, Water Clock, Podcast, Plaza, Friends, Sleep, Tape, Echo, Curate, Live, Social Layer, Hackathon, Events, Embassy, Archive, Garden, Aide, Local Transfer, and Health Desk, backed by isolated per-app logic compartments.
- Added `pdfjs-dist` 6.4.299 and `pptxtojson` 2.2.0 for Hackathon slide reading and `@noble/curves` 2.4.0 for Health Desk encryption, matching V0.2 versions.

## 0.1.2 — 2026-11-19

- Added `os.file(cid, type)` for views to resolve and display files by CID (`ctx.files` `show`), along with `<FileImage>` and `useFile` in `src/v02/file.tsx`.
- Intercepted same-origin V0.2 links inside views (`/events/…`, `/friends/…`) in the shell to route to installed apps of the same name, sharing the same rule in `oldPath`.
- Added `src/testing.ts` providing a stand-in `os` (`standInOs`) for view tests.
- Included host `/.well-known/` requests in Water Clock API traffic totals.

## 0.1.1 — 2026-11-19

- Imported V0.2's widget library (`src/v02/ui/`: button, sheet, alert dialog, select, combobox, date, time, time zone, tag input, menu, switch, avatar) and shared utilities (`src/v02/lib/`) wholesale so V0.2 views connect with two import-path adjustments. Matched V0.2 dependency versions: `radix-ui` 1.6.7, `lucide-react` 1.50.0, `react-day-picker` 9.14.0, `cmdk` 1.1.1, `@dicebear/core` 10.7.0, `zod` 4.6.7.
- Scoped V0.2 base styles (`src/style.css` → `src/v02/style.css`) under `:where(.v02)` with zero added specificity so view-level rules still win, and attached `.v02` to Radix Portal containers on `document.body` so overlays inherit base styles.
- Localization: imported V0.2's `i18n.js` and 15 locale packs, loading only packs needed for the user's preferred languages, re-rendering the active view on arrival, and versioning packs alongside this package.
- Completed `os` (`src/os.ts`) for V0.2 views: `me`, `name` (space handle in the current city), `who`, `seat`, `title`, `toast`, `go` (V0.2 routes), `sheet` (V0.2 bottom sheet), `onBatch`, `versionOf`, `city` (V0.2 `CityView` shape populated from `ctx.city`), and `circle.on`.
- Auto-discovered per-folder views (`src/views/<app>/index.ts`) loaded lazily when an app provides a view, supporting both full-page views and slot contributions into other views.
- Added dedicated TypeScript config (`tsconfig.json`) for inherited V0.2 code and documented migrating a V0.2 app in `README.md`.

## 0.1.0 — 2026-11-19

- Initial release: the device React layer, `ctx.ui`. Follows the DeepSeek Harness architecture (zumind 0144) with `@deepseek-ai/dsh-client-ui-slots`, `dsh-client-ui-renderer`, and `dsh-client-store` pinned to `0.1.7-rc.1` (matching V0.2 in production) and wired to Pol's vendored Cordis.
- Isolated dsh's `slots` registry inside `ctx.isolate("slots")` to avoid colliding with Pol's existing `slots` service.
- Registered two root child slots: `city.app` (dispatched by app) and `city.overlay` (stacked overlay column, initially hosting the toast bar).
- Ported the first view: Bulletin Board (`view.jsx` converted to TSX plus styles), backed by V0.2 runtime helpers (`useTick`, `fmt`, back button, base styles) under `src/v02/`.
- Added one Pol-specific enhancement: notices not yet delivered to the city display "Unsent" or "Sending" on the card.
