# @pol/ui-layout

This package manages its own semver independently of other packages.

## 0.1.33 — 2026-11-27

- Formatted the home page (`/`) tab title as "Name · Tagline" (`homeTitle`, zumind 0180) when the city has a tagline, while keeping other pages as "Page · City". Reads the tagline from `useCity`, falling back before local load to `<meta name="pol:tagline">` injected into `<head>` by the host (used only when viewing the host's own city). Replaced `FrameFace.siteName` with `site` (name and tagline).

## 0.1.32 — 2026-11-26

- Made remote-city deep links local-first with zero wait (`shownCity`): returns immediately in 0 ms whenever `pol.places` already caches a `host` for the target remote city (opened by DID or handle) instead of blocking up to 4 seconds on directory lookups over weak or offline connections; directory refresh now runs asynchronously in the background, updating local storage and firing `onMoved` only if the remote city's host domain actually migrated.

## 0.1.31 — 2026-11-26

- Read the host-injected `og:site_name` meta tag (`@pol/city-head`, zumind 0173) for tab titles before the layout resolves the city name locally (falling back to "This city" only when absent): home shows the city name, and other pages show "Page · City". Read in `client/index.ts` and passed via `FrameFace.siteName`, skipped when browsing a different city under a URL prefix.

## 0.1.30 — 2026-11-25

- Added press-scale tactile feedback to the shell `.home` back button with `prefers-reduced-motion: reduce` fallback.

## 0.1.29 — 2026-11-25

- Fixed `addressOf` preserving the original URL for on-demand opening instead of redirecting to `/workshop` when hitting a shipped app route (such as `/health/more`) not yet present in the roster (uninstalled or during initial boot before the roster loads). Previously this caused Workshop to record "came here for Health" and bounce back to Health once the roster arrived.

## 0.1.28 — 2026-11-25

- Aligned route unit tests with the shipped Workshop app `"podcast"` (`/podcast` on-demand direct open).

## 0.1.27 — 2026-11-25

- Added city short-name listing registry `knownListings` to `LayoutService` so unique short-name apps in the current city's Workshop open in place via `workshop.opening` when uninstalled.

## 0.1.26 — 2026-11-25

- Re-exported `SHIPPED_APPS` from `addresses.ts` and added uninstalled direct-route unit tests for `/spaces` and `/post`.

## 0.1.25 — 2026-11-25

- Routed deep links for uninstalled apps (`missing.kind === "app"`, covering both short names and `/app/<ID>/<subpath>`) to `OPENING_PAGE` (`workshop.opening`) for in-place on-demand opening (falling back to `MISSING_PAGE` when Workshop is absent), and deferred `data-pol-ready` on initial deep-link loads until either the target app renders or the opening flow settles (`openingSettled`).

## 0.1.24 — 2026-11-24

- Moved `#toast` styles into `shell.css`, removed the outer `.v02` class from `Toast`, and trimmed `@layer` declarations.

## 0.1.23 — 2026-11-24

- Renamed the first-page render performance mark from `sibian:desk` to `pol:desk` (zumind 0170).

## 0.1.22 — 2026-11-24

- Supported passing the active account's `placesKey` to `shownCity` to read per-account multi-city offline caches.

## 0.1.21 — 2026-11-24

- Removed a stale `biome-ignore` comment in `toast.tsx`.

## 0.1.20 — 2026-11-24

- Scoped `max-width: 40rem; margin: 0 auto` in `base.css` back to the shell root `#app` so multi-column apps rendering their own `<main>` (Settings, Embassy, Curate, Recorder) no longer have their right pane squeezed into a centered 640px column.

## 0.1.19 — 2026-11-24

- Imported the `AppsService` type from `@pol/apps`.

## 0.1.18 — 2026-11-24

- Switched language, dictionary, and permission copy imports to `@pol/locale`; behavior unchanged.

## 0.1.17 — 2026-11-24

- Re-exported pure route, address, and back-navigation helpers from `@pol/contract/routes` and `@pol/ui/helpers`; behavior unchanged.

## 0.1.16 — 2026-11-24

- Imported `RESERVED_NAMES` and multi-city path helpers from `@pol/contract/market` and `@pol/contract/places`, removing device kernel imports; behavior unchanged.

## 0.1.15 — 2026-11-22

- Augmented `@pol/ui`'s `ShellKit` directly with `usePanelInfo` types and extracted the test page harness (formerly `@pol/ui-layout/testing`) into the new `@pol/page-testing` package so the layout plugin no longer depends on `ui-city`; behavior unchanged.

## 0.1.14 — 2026-11-22

- Declared previously implicit direct dependency `@pol/ui-kit` in `package.json` (manifest-only cleanup; resolved packages unchanged).

## 0.1.13 — 2026-11-21

- Added `decodedRest` export (`@pol/ui-layout/routes`) to URI-decode each path segment (leaving malformed segments verbatim) when passing trailing URL segments as `sub` to a page entry; used by Settings and Logs.

## 0.1.12 — 2026-11-21

- Matched registered pages by longest URL prefix regardless of registration order (`longestPrefix` in `routes.ts`, used by both `pageFor` and `ctx.layout`), fixing `/settings/` shadowing `/settings/log/` when registered first and preparing Settings and Logs for standalone plugin registration.

## 0.1.11 — 2026-11-21

- Renamed "Homestead" to "Garden" (per maintainer decision on 2026-11-21) across UI copy, descriptions, and comments.

## 0.1.10 — 2026-11-21

- Reset default browser borders, padding, and backgrounds on all `<button>` elements globally in `base.css` (`@layer base`) and added V0.2's text-button `button.link` style (city blue, bold, underline on hover, danger red with `.danger`) to `shell.css` — fixing native beveled gray browser buttons appearing on pages migrated out of `.v02` (walkthrough M1: back-to-desk links, Events tabs and cancel-registration buttons, Bulletin Board post/retract actions, Water Clock export, Signed Records type filters, etc.).
- Documented in `base.css` why `main` is not scoped exclusively under `#app` (multi-pane apps like Curate and Embassy render their own `<main>`).
- Moved shared shell page styles from `apps/web/src/style.css` into `src/client/shell.css` (`@layer parts`, imported by the frame): wide-page widths, screen-reader-only text, full-window app `.frame` and `.home` desk button, kernel confirmation dialog, `.muted`, `.mono`, `.row`, `.ok`, and `.bad`.
- Imported `@pol/ui-kit/kiln.css` in the frame so kernel confirmation dialog buttons (`confirm.ts` in `packages/device`) use `.btn`.
- Moved foundational element styles into `src/client/base.css` (`@layer base`, imported by `frame.tsx` unscoped so body-level portals and kernel confirmation dialogs outside the frame inherit them, formerly split across `apps/web`'s `kiln.css` and `style.css`): Workshop resets for `*`, `body`, `p`, headings, buttons, and `svg`, plus shell defaults for `body`, `main`, `h1`, `h2`, `p`, unclassed and `.quiet` / `:disabled` buttons, inputs, and >= 16px touch input font sizes.

## 0.1.5 — 2026-11-21

- Removed `later` and `late`: all deferred handwritten DOM shell pages (mounted via the deleted `DomPage`) have been migrated, so the frame considers a page ready as soon as React commits.

## 0.1.4 — 2026-11-21

- Removed Hackathon (`hack`) from the legacy V0.2 app route table `V02_APPS` after Hackathon was retired on 2026-11-21 (zumind 0167); `/hack/…` now resolves to "Page not found" (`none`).
- Removed Aide (`aide`) from `V02_APPS`; `/aide` now resolves to "Page not found".
- Removed Podcast (`podcast`) from `V02_APPS`; `/podcast/…` now resolves to "Page not found".

## 0.1.3 — 2026-11-21

- Updated test comments to point to Workshop's own route module.

## 0.1.2 — 2026-11-21

- Removed Sleep (`sleep`) from the legacy V0.2 app route table `V02_APPS` after Sleep was retired on 2026-11-21 (zumind 0167); `/sleep/…` now resolves to "Page not found" (`none`) rather than "Not installed, go to Workshop".
- Removed Friends (`friends`) from `V02_APPS`; `/friends` now resolves to "Page not found".

## 0.1.1 — 2026-11-20

- Switched the row module to `@pol/ui-layout/client`, implementing the browser half of dsh's `ui-layout`: provides `ctx.layout` and serves as the sole plugin registering the root frame (`client/frame.tsx`, dsh `AppFrame`), declaring `main` (key-dispatched pages) and `shell.overlay` (stacked overlays); moved toast notifications here from `@pol/ui` (`said.ts`, `client/toast.tsx`) as a `shell.overlay` entry and exposed `toast`, `go`, and `usePanelInfo` at the root (P1b).
- Rendered the active route's `main` entry in the frame: `entriesAt` yields candidates (installed app, its `shell.app` data-tree fallback, or registered pages specifying target slot key and `sub` via `PageSpec.draws`), falling back to `shell.missing`. Restores scroll position, moves focus, and announces the page title only after navigation settles (on React commit, or via `later`/`landed`/`landing` for handwritten pages); isolated document title, live announcements, and focus management into a sibling component so updates do not re-render the page; sets `data-pol-ready` on `<html>` once the first page settles, and handles `history.scrollRestoration` and `data-home`.
- Extracted zero-dependency `PanelInfo` and `Missing` types into `panel.ts` (`./panel`) for `@pol/ui`, and added `./testing` (`framed(root)` boots the frame, city, and renderer on a test root, with `open(key, sub)` switching pages).

## 0.1.0 — 2026-11-20

- Initial package release implementing the object layer of `ui-layout` (`ctx.layout`), modeled on dsh's `ui-layout` role with a pol-native design: exposes `panelInfo` source (current path stripped of city prefix, query, hash, matched page key and trailing subpath, referrer, navigation counter, and target scroll offset — preserving reference identity between changes) provided at the root as `usePanelInfo` alongside `go(path, { replace })` and `back()`, tracking `{ from, y }` in `history.state` and handling same-origin link clicks and `popstate`. Supports dynamic route registration via `page()` (cleaned up on plugin unload) with `RESERVED_NAMES` plus registered first-segment prefixes, and migrates pure route helpers verbatim from `apps/web` (`routes.ts`, `addresses.ts`, `back.ts`, `place.ts`, plus `oldPath` and `addressOf` for V0.2 URL mapping and optional reserved-name parameters on `appBase`, `appAt`, and `leadOf`) along with their unit tests. Does not render UI or claim `root` in this initial step.
