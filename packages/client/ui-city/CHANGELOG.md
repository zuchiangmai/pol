# @pol/ui-city

This package manages its own semver independently of other packages.

## 0.1.35 — 2026-11-27

- Switched `status.test.ts` to run in `happy-dom` with `pol.langs` pinned to Simplified Chinese, since the UI now defaults to English when no language preference is stored (`@pol/locale` 0.1.70) and stubbing `navigator.languages` alone no longer takes effect; production code unchanged.

## 0.1.34 — 2026-11-27

- Exposed the city tagline from `useCity` by reading locally stored city-signed cards (`readCityTagline`, read alongside name and bio), omitting `tagline` until loaded (zumind 0180).

## 0.1.33 — 2026-11-26

- Removed the city emblem and city-sheet trigger from the right end of page top bars so cities are switched exclusively from the desk city button (per maintainer decision on 2026-11-26: only the home screen needs city switching). The right end of the top bar now shows status text only when needed ("Offline", "Connecting…", "Sending 2 items", "Identity unregistered"), with only "Identity unregistered" interactive (prompting for the recovery key), and unread-activity dots for other cities appear only on the desk city button.
- Simplified the current-city row inside the city sheet to show only the city name without its bio (per maintainer decision on 2026-11-26); the bio remains in Embassy's "City Profile" and search previews.

## 0.1.32 — 2026-11-26

- Added an optional `actions` prop to `city.bar`, forwarded to `PageBar`'s `actions` slot so primary page actions render on the right just before the city status mark — including on app-switcher top bars (`BarActions`), where the city mark follows right after them. Archive's home page uses this slot for `<City Name> | Mine` and "Add material".

## 0.1.31 — 2026-11-26

- Replaced legacy `.grow`, `.chip`, `.btn`, and `.link` class dependencies on the city portal sheet with self-contained `.city-*` styles.

## 0.1.30 — 2026-11-25

- Removed the standalone "Vault" entry from the top-bar app switcher, folding it under "Settings".

## 0.1.29 — 2026-11-25

- Renamed the top-bar app switcher entry from `Pod` (`/settings/pod`) to `Vault` (`/settings/vault`).

## 0.1.28 — 2026-11-25

- Mounted the top-left `CitySwitcher` popover into `body > .ui-portals` via `@pol/ui-kit/popover`, escaping sidebar `overflow: hidden` clipping and frosted-glass top-bar `backdrop-filter` containing blocks; added click-current-page-to-close, `aria-current="page"`, hover/focus app prewarming, synchronized `aria-expanded` and chevron rotation on the desk `CityButton`, a clickable close button on the current city row in the city sheet, auto-focusing the search input when clicking "Go" while empty, and zero-wait local-cache-first startup in `bootCity`.

## 0.1.27 — 2026-11-25

- Added a `goBack` prop to the `city.bar` factory so multi-step flows and subpages (sign-in, QR scanner, key recovery, on-demand app opening, etc.) render `PageBar`'s back arrow instead of the app switcher while keeping the city mark at the trailing end, invoking custom step-back callbacks when passed a function; fixed missing back buttons on sign-in and scanner pages and added the `bar-back` screen snapshot.

## 0.1.26 — 2026-11-25

- Added a primary "Sign in / Register" button to the city sheet for signed-out visitors jumping directly to identity onboarding, and added an optional self-introduction field signed alongside membership requests for manual-admission cities (`admit: "manual"`).

## 0.1.25 — 2026-11-25

- Extracted a standalone `city.switcher` component factory (supporting a `compact` variant and decoupling styles from `.v2bar`) so apps with custom top bars can reuse the unified site-wide app switcher directly.

## 0.1.24 — 2026-11-25

- Added a `Pod` (`/settings/pod`) entry to the top-bar app switcher and moved `Escape` key handling onto the trigger button and `menu` container to pass accessibility and lint gates.

## 0.1.23 — 2026-11-25

- Redesigned the left control of the site-wide `city.bar` top bar: replaced the `<` back button with an app switcher pill (app icon + page title + dropdown chevron) opening a popover with a one-click "Back to city desk" link and a 2-column grid of installed visible apps, Passport, and Settings.

## 0.1.22 — 2026-11-24

- Replaced the `allUnit` city governance listener in `ui-city` with the pure incremental fold unit `cityRolesUnit` (`src/unit.ts`) producing `CityFold` directly, and added `checkUnit` order-independence unit tests.

## 0.1.21 — 2026-11-24

- Removed the retired `v02` layer from `@layer` declarations.

## 0.1.20 — 2026-11-24

- Removed unused private field `m` to clear a Biome warning.

## 0.1.19 — 2026-11-24

- Switched governance role change subscriptions to `ctx.projections.register`, removing direct `store/changed` listeners.

## 0.1.18 — 2026-11-24

- Switched to importing `Place` / `PlacesService` types from `@pol/places`; behavior unchanged.

## 0.1.17 — 2026-11-24

- Switched language, dictionary, and permission copy imports to `@pol/locale`; behavior unchanged.

## 0.1.16 — 2026-11-24

- Re-exported `clockOf` from `@pol/ui/helpers`; behavior unchanged.

## 0.1.15 — 2026-11-24

- Imported city card helpers, readers, and `isPicture` from `@pol/contract/city` and `@pol/contract/market`, removing device kernel imports; behavior unchanged.

## 0.1.14 — 2026-11-22

- Augmented `@pol/ui`'s `ShellFactories` directly with types for the top bar, status line, and city button factories, and read `from` directly from `usePanelInfo` instead of importing `cameFrom` from the layout plugin when checking whether navigation originated from a shell page; behavior unchanged.

## 0.1.13 — 2026-11-22

- Declared previously implicit direct dependency `@pol/ui-kit` in `package.json` (manifest-only cleanup; resolved packages unchanged).

## 0.1.12 — 2026-11-21

- Fixed the city status line height inside flex-column containers (such as Settings) so overflowing page content no longer squashes it or causes layout shifts.

## 0.1.11 — 2026-11-21

- Debounced initial-sync completion by 2.5 seconds across sequential collection reads on page open so the status line stays on "Syncing" until all collections finish and flashes green only once instead of alternating repeatedly.

## 0.1.10 — 2026-11-21

- Redesigned city connection visuals per the new spec (designed with Fable 5.2, recorded in `zumind`): the line beneath the top bar represents a constant-height path between the device and the city that never shifts page content; the city emblem sits at the right end of the bar with status text to its left; outgoing records travel toward the city as a trailed pixel, lighting the path and rippling the emblem on delivery (new `sent` state); initial sync sweeps inward from the city reporting progress (`progress`, exposed as a progress bar to screen readers) and finishes with three ripples; offline renders a static dashed line with a dimmed emblem and parks unsent local writes as dots on the device end (`parked`); unregistered identity keeps the path open while holding records on the device end (new `wait` state); dark mode illuminates the path in warm lantern amber. Moved status text below the city name (with a small signpost icon) on the desk city button so city names are never cramped, prepended signpost icons to "Unsent" and "Sending" record badges (delaying "Sending" by 0.4 s), and ensured states remain legible without animation under `prefers-reduced-motion`.

## 0.1.9 — 2026-11-21

- Stabilized flapping connection states across the city mark, status line, city sheet, and `<html data-link>` (`src/steady.ts`): disconnects must persist for 1.5 s before reporting "Offline", reconnections show "Connecting…" first (with a city-bound dashed `seek` line) and require 3 s of stability before clearing, reverting to "Offline" if dropped again in the meantime. Added `link` to `CityMark` to drive `data-link`.

## 0.1.8 — 2026-11-21

- Added `@pol/ui-city/start` to resolve the initial city on boot (from host metadata, last visited city on the device, or build config — retrying periodically if none are available) for `apps/web/src/main.ts`, removing the hardcoded dev-city fallback.

## 0.1.7 — 2026-11-21

- Moved pending-record badge styles (`.unsent`, `.unkept`) and `.net` button rules driven by `<html data-link>` and `data-held` from `apps/web/src/city.css` into the leading `parts` layer of `src/client/city.css`, shared by `@pol/ui-kit` `Unsent`, Logs, Signed Records, Data Tree, `ui-identity`, and Upgrade.

## 0.1.6 — 2026-11-21

- Updated comments in `city.css` pointing to top-bar styles to reference `@pol/ui-kit/page-bar.css`.

## 0.1.5 — 2026-11-21

- Imported `@pol/ui-kit/kiln.css` so buttons and pills in the city sheet render with Workshop `.btn` and `.chip` styles.

## 0.1.4 — 2026-11-21

- Removed transitional code: `src/chrome.ts` (`h`, `sprite`, `sigilOf`, `markOf`, `colorInto`, `statusOf`, `pageOf`) and the `./chrome` export, service members `status`, `page`, `label`, `shown`, `about`, and `waits`, event `ui-city/standing`, its two allowlist entries, and the `page` snapshot — Desk, Identity, and Notes now all render `city.button`, `city.bar`, and `city.line` directly (to merge after `feat/ui-identity`).
- Applied verified city-signed names immediately when browsing other cities as well (previously immediate only for the host's own city, waiting until the next update for remote cities).

## 0.1.3 — 2026-11-21

- Rewrote in the dsh style (P2 "City Sheet and Status"). Object layer: `src/state.ts` folds `sync/status`, `link/state`, `ctx.places`, viewer standing, city search, and admission requests into two sources (`mark`: text beside the city name, status line below the top bar, visitor/pending standing; `sheet`: city sheet state) plus sheet actions (switch city, remove, search by name/URL, go, apply to join), skipping notifications when snapshots are unchanged and preserving reference identity for unchanged slices despite high-frequency `sync/status` ticks. Moved pure types to `src/model.ts` (read by `@pol/ui` typechecks) and trimmed `status.ts` down to pure helpers (`wordOf`, `clockOf`, `noteOf`, `lineOf`).
- UI (`src/client/`, props-only `.tsx`): implemented the city sheet with `@pol/ui-kit` `Sheet` registered in `shell.overlay` (storing in-progress search input in its registered slot `store`), and exposed three dsh Component Factories — `city.bar` (`PageBar` and `Picture` from `@pol/ui-kit` with the city mark at the trailing end plus `BarImage`), `city.line` (status line under the top bar), and `city.button` (desk city button) — rendered by pages via `renderFactorySlot` without importing this package. Co-located styles in `src/client/city.css` (edge-bleed overrides within the shell frame and `.city-btn` styles, while base bar layout remains in `apps/web/src/desk.css`).
- Wired "Apply to join" to `useLink` so it disables when offline and appends " · Requires internet", removing the global click interceptor while continuing to write `<html data-link>` and `data-held` for not-yet-migrated `Unsent` and `.net` consumers (`pointer-events: none` when offline in `apps/web/src/city.css`).
- Preserved 0.1.2's recovery-key prompt when identity is unregistered: clicking "Identity unregistered" beside the city name (only that label, while the rest of the button still opens the sheet), clicking that row button inside the sheet, or clicking "Apply to join" closes the sheet and asks the kernel to prompt the user (`need` on the model); unmigrated `.net` buttons in `ui-identity` now simply disable offline until their own migration reads `useLink` and `ctx.registration`.
- Intentional markup updates: added `type="button"` to all buttons; switched the city sheet to `@pol/ui-kit` `Sheet` (no drag handle, title "Cities", actions at the bottom, admission errors in `Sheet`'s error slot); replaced `aria-label` on other-city activity dots with visually hidden screen-reader text; cleared stale navigation errors on each new "Go"; and dropped the unused listless sheet variant.
- Deleted `mountCityStatus` and its `<dialog>`, `DomPage` usage, `barOf`/`dotOf`/`appDotOf` in `chrome.ts`, `bar`/`dot`/`appDot`/`status.refresh` on the service, and `rememberCity`/`forgetCity`/`switchTo` in `cities.ts`; folded `status-quiet.test.ts` into `client.test.tsx` and `state.test.ts`.
- Kept transitional `src/chrome.ts` helpers (`h`, `sprite`, `sigilOf`, service `page`/`status`/`label`/`shown`/`about`/`waits`, and `ui-city/standing` / `ui-city/named` events) solely for not-yet-rewritten `ui-desk`, `ui-identity`, and `ui-notes`.

## 0.1.2 — 2026-11-21

- Intercepted clicks on "Identity unregistered" beside the city name, the corresponding row in the city sheet (given class `held`), and city-dependent `.net` buttons (such as "Apply to join") when `<html data-held="unregistered">`, closing the city sheet and invoking `ctx.registration.need()` so the kernel prompts the user to re-register their identity without adding extra handwritten DOM.

## 0.1.1 — 2026-11-21

- Taught city status labels to recognize unregistered identities (`held` from `ctx.sync.status()`): displays "Identity unregistered" in red (`tone: "bad"`) when awaiting a user recovery key instead of misleadingly showing "Sending N items" while sync is paused, and displays "Registering with PLC" after 1.5 s during automatic device re-registration. Updated the city sheet row to read "Identity unregistered · N unsent", paused outward motion on the status line, and set `data-held` on `<html>` so record badges show "Unsent" (while offline state continues to say simply "Offline").

## 0.1.0 — 2026-11-20

- Initial package release (`ui-city`), following dsh's `ui-session` role with a pol-native implementation: binds the currently viewed city as dsh's `session` scope (`installScope("session", …)`) keyed by city DID (unbound when no city is active) so session-scoped slots receive `cityId`, and provides root `useCity` (moved from `@pol/ui` standard hooks) returning the verified city-signed name once checked against the city card (falling back to the host-reported name initially) plus `ctx.uiCity`.
- Migrated existing handwritten DOM modules verbatim from `apps/web` prior to rewrite: city status words, status line, and city sheet (`status.ts`, formerly `city-status.ts`, mounted into `shell.overlay` via `@pol/ui/dom-page` instead of `body`), city list (`cities.ts`, formerly `shell/cities.ts`), shell top bar, page frame, and app marks (`chrome.ts`, formerly `bar`, `v2page`, `dotOf`, `sprite`, `sigilOf`, and `markOf` in `main.ts`), plus standing/role refreshes, city-signed name/bio verification, cross-origin city discovery, and legacy stored-city recovery (from `main.ts`), emitting `ui-city/standing` and `ui-city/named` alongside migrated tests (`status.test.ts`, `status-quiet.test.ts`, `cities.test.ts`).
