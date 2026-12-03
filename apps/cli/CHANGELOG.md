# @pol/cli

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.1.38 — 2026-11-27

- `test/appoint.test.ts`: when a coordinator sets or clears a city tagline, `pol-city` returns `tagline` accordingly; `test/root.test.tsx`: when the page head includes a tagline, loader-booted pages render the home title as "Name · Tagline" from initial load and when navigating back to home (zumind 0180).

## 0.1.37 — 2026-11-26

- `test/root.test.tsx`: added coverage verifying that when the host populates the city name (`og:site_name`) in the page head, loader-booted pages keep that name in the tab title from initial load without flashing "This City", and format other routes as "Page · City" (zumind 0173).

## 0.1.36 — 2026-11-26

- `test/appoint.test.ts`: added coverage verifying that city admission and appointment records are still ordered and signed after the application even when the applicant's clock is ahead of the host.

## 0.1.35 — 2026-11-25

- `test/desk.test.tsx`: updated home desk tile assertions after removing the pinned "Vault" tile.

## 0.1.34 — 2026-11-25

- Aligned desk integration tests with the `Vault` tile rename.

## 0.1.33 — 2026-11-25

- `desk-login.test.tsx` and `root.test.tsx`: aligned assertions with the dual "Sign in / Register" entry points in the desk top-right corner and restricted prompt sheet.

## 0.1.32 — 2026-11-25

- `desk-login.test.tsx`: updated unauthenticated desk top-right entry copy assertion to "Sign in / Register".

## 0.1.31 — 2026-11-25

- `test/notes.test.tsx`: aligned assertions with the redesigned single-focus missing page and uninstalled fallback page.

## 0.1.30 — 2026-11-25

- `test/desk.test.tsx`: updated desk tile list assertions for the new `Pod` entry tile.

## 0.1.29 — 2026-11-25

- `test/old-bundle.test.tsx`: aligned assertions with `ui-tree` rendering a silent skeleton while awaiting its model.

## 0.1.28 — 2026-11-24

- Removed unused helper functions in test files to clear Biome warnings.

## 0.1.27 — 2026-11-24

- `places.test.ts`: imported `PlacesService` from `@pol/places`; no behavior change.

## 0.1.26 — 2026-11-24

- Imported `NameService` types from `@pol/names` and the device module map from `@pol/bundle-device/modules`; no behavior change.

## 0.1.25 — 2026-11-24

- Imported locale, dictionary, and permission copy from `@pol/locale`; no behavior change.

## 0.1.24 — 2026-11-22

- Imported data-tree helpers in tests from `@pol/contract/view`; no behavior change.

## 0.1.23 — 2026-11-21

- Updated integration tests: Settings and Workshop now render the city top bar.

## 0.1.22 — 2026-11-21

- Updated integration tests: initial sync waits 2.5 seconds after completion before flashing green.

## 0.1.21 — 2026-11-21

- Updated integration tests for the city status line: it remains mounted at all times and omits `data-flow` when idle.

## 0.1.20 — 2026-11-21

- Updated integration tests for the city status rule: reports "Offline" only after staying disconnected for 1.5 seconds.

## 0.1.19 — 2026-11-21

- Removed the legacy Health view case from page tests (legacy mechanism removed).

## 0.1.18 — 2026-11-21

- Test: longest route prefix matches regardless of registration order (`layout.test.tsx`).

## 0.1.17 — 2026-11-21

- Added desk integration test `test/desk-login.test.tsx`: when offline without an identity, the end of the top bar renders "Sign in" and navigates to the `ui-identity` login page; unloading the `ui-identity` row removes the button.

## 0.1.16 — 2026-11-21

- Replaced the legacy bundled view stub in page tests with Health (the sole remaining legacy view), registered as `views/health`, awaiting its async registration into `main`.

## 0.1.15 — 2026-11-21

- Desk test ("apps installed offline get their own tile...") now waits for the shell to announce the page title (`Arrival` in `ui-layout` writes to `#route-announcer` 100ms after navigation settles) before observing DOM mutations, eliminating a 100ms race while preserving the single-tile mutation assertion. Test-only change.

## 0.1.14 — 2026-11-21

- Updated route tests to use page key `workshop` (registered by Workshop's own UI plugin); full-page tests now assert Workshop's own page and top bar rather than the shell top bar plus data tree; moved shell city top-bar assertions to an uninstalled app route (`/app/...`).

## 0.1.13 — 2026-11-21

- Added integration test `test/desk.test.tsx`: boots the `page` profile via loader while offline and signed in; verifies tile mount/unmount on app install/uninstall, live count updates from the app model without touching sibling tile DOM nodes, and opening the app page on tile click.
- Updated `test/root.test.tsx` for the desk rewrite: the desk is no longer wrapped inside a transition container, and desk DOM nodes remain intact across locale switches and app roster changes.

## 0.1.12 — 2026-11-21

- `test/city.test.tsx`: boots the `page` profile via loader; verifies that Workshop's top bar and city status line render "Offline" when disconnected, animate during initial sync and flash green before clearing, and open the city sheet listing the home city and a remembered external city. `test/root.test.tsx`: updated Workshop top-bar assertion to inspect `city.bar`. `test/notes.test.tsx`: awaits input clearing after write rather than assuming it precedes list updates under load.

## 0.1.11 — 2026-11-21

- Added integration test `test/notes.test.tsx`: boots the `page` profile offline via loader; writing an entry in Notes (`ui-notes`) renders it in the list marked "Unsent" and unloading the row removes it; unregistered paths render "Page not found"; legacy V0.2 app paths show an uninstalled prompt first and switch to the app page once installed (P2).

## 0.1.10 — 2026-11-21

- `test/layout.test.tsx`: `/push` is registered by Push's own UI plugin (key `push`); added `@pol/app-push` to the test module map.

## 0.1.9 — 2026-11-21

- `test/root.test.tsx`: verifies no overlay covers the desk when signed out; user-initiated record writes open the identity prompt sheet, dismissing it rejects the write with `auth`, clicking "Create identity" navigates to `/new`, and background writes do not prompt. Updated the locale-switch test to inspect the Passport tile label.

## 0.1.8 — 2026-11-20

- Added integration test `test/samples.test.tsx`: installs, uninstalls, and performs offline writes in Bulletin and Clock via the loader (P0b).

## 0.1.7 — 2026-11-20

- Added integration test `test/layout.test.tsx`: boots the `page` profile via loader; covers navigation and back scroll restoration, same-origin links, legacy paths and city prefixes, route removal on plugin unload, reserved names, root `usePanelInfo` and `go`, `ui-theme` sprite, offline boot, and startup failure when `ui-layout` fails. Updated `test/page.test.tsx` to use `pageModules`.

## 0.1.6 — 2026-11-20

- Added the `page` profile (`base`, `device`, and `page` layers) for browser pages while headless contexts continue booting `device`. Added integration test `test/page.test.tsx`: boots `page` via loader; verifies the root `slots` dsh registry, app view rendering and removal on uninstall, closed-slot rejection, startup failure when `ui-renderer` fails, updated `t` delivery and `ctx.locale` `locale/change` events on locale switch, and offline startup.

## 0.1.5 — 2026-11-20

- Test: removed `pol-log` from the host endpoint list (zumind 0158).

## 0.1.4 — 2026-11-19

- Test: added `pol-log` (city log, zumind 0148) to the dev profile endpoint list.

## 0.1.3 — 2026-11-19

- Test: added `pol-near` and `pol-near/` to the dev profile endpoint list.

## 0.1.2 — 2026-11-18

- Test: when both host and directory are unreachable, the device boots from its local profile and activates all required rows without waiting for the network (zumind 0143).

## 0.1.1 — 2026-11-18

- Test: added `pol-garden/` to the dev profile endpoint list.

## 0.1.0 — 2026-11-18

- Initial standalone release. Ships the `pol` CLI and bundled profiles; boots exclusively via profiles.
