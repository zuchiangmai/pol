# @pol/web

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.6.104 — 2026-11-27

- Default `index.html` to English (per lead decision on 2026-11-27: English as primary product language and default UI locale): `<html lang>` is `en`, the built document title and home-screen name are `"Polis"`, and the loading screen `aria-label` is `"Opening"`, so first launch never flashes Chinese before scripts load; when the host populates `<head>` from the city card, the title remains the city name as before. Boot-guard messages and the `/health` title pick their language from `pol.langs`, defaulting to English when unset and consulting the browser locale only when an empty list is stored (follow browser); previously `/health` only checked the browser locale. Updated built title references in `deploy/zuchiangmai.com` `README` and `RUNBOOK` to `"Polis"`.
- `boot-guard.test.ts`: verify that the boot guard speaks English when no language preference is stored (even if the browser locale is Chinese) and uses the browser locale when an empty list is stored.

## 0.6.103 — 2026-11-26

- Configure a minimum chunk threshold (`minSize: 16_000`) in `vite.config.ts` and group initial static dependencies into `boot-landing`, `boot-vendor`, `boot-kernel`, and `boot-ui`, substantially reducing first-paint static requests from `index.html`; emit non-initial route chunks under `assets/routes/` and document viewers plus PDF CMap chunks under `assets/ondemand/`.
- Progressive staged caching in `sw.js` and `main.ts`: immediately precache only the initial boot-shell static assets during install and navigation, then progressively cache non-initial route chunks under `assets/routes/` in the background at concurrency `2` once the page is mounted and idle (`pol:idle`), while caching `assets/ondemand/` strictly on demand; wire `shownCity` to `onMoved` for silent background reloads when an external city relocates.

## 0.6.102 — 2026-11-26

- Inject the active account's home-city sync anchor `podAnchor` into `places` and the new kernel entry `pod` (`@pol/pod`) at page boot, and pass `attachToPod: false` to `data-health` to completely isolate the Health app from the personal Pod.

## 0.6.101 — 2026-11-26

- Never stay frozen on the loading screen when the page fails to open. Field-tested on `zuchiangmai.com` on 2026-11-26: dropping any single file out of the ~60 static entry dependencies (6 sampled, 6/6 reproduced) prevented the entire entry module from executing, leaving the sky-and-sea backdrop stuck indefinitely with no text and no reload because the reload-once-on-chunk-failure script itself lived inside the entry bundle; likewise, when a pre-`boot()` step threw (such as `lockdown()` encountering a non-standard browser built-in property), the loading screen stayed stuck displaying `"Slow connection, please wait"`.
- Add a plain unbundled inline boot-guard script to `index.html`, written for older browser compatibility. If an entry asset fails to download, each tab automatically reloads once (sharing `pol.boot-retry` with the loading screen), and if it still fails, renders `"pol failed to start: page files did not finish downloading"` with a `"Retry"` action; if an own-origin script throws before `pol` startup begins (such as syntax unsupported by an older browser), it displays the browser's error message; after 7 seconds without the entry arriving, it shows `"Slow connection, please wait"` on the loading screen. Copy follows the user's locale: Simplified Chinese, Traditional Chinese, or English otherwise.
- Restrict the boot guard to the page's own files: errors from cross-origin scripts or scripts injected into the page by browsers or extensions (whose reported filename equals the document URL) are ignored; if `pol` startup resumes after the guard has spoken, the guard withdraws its message and restores the loading screen.
- `main.ts`: route failures in `lockdown()`, city lookup, account loading, and external city resolution through the same error path as `boot()` failures — dismissing the loading screen and rendering `"pol failed to start: …"`.
- Explicitly pin browser build targets in `vite.config.ts` (`TARGET`: Chrome 111, Edge 111, Firefox 114, Safari 16.4) — matching Vite 8's defaults with identical build output so future Vite upgrades cannot shift them implicitly. When a browser older than this baseline (checked via `color-mix()` in the guard) fails to open the page, append `"This browser version is outdated. Please update your browser and try again."` without blocking older browsers that do succeed.

## 0.6.100 — 2026-11-26

- Limit the `index.html` first-frame blue-sky gradient to city root URLs (`/`, `/<handle>/`, `/did:zu:…/`); deep links such as `/join` and `/visit` as well as legacy `#/…` deep links immediately paint the light/dark theme background, matching the paths where `@pol/landing` 0.1.6 skips the landing animation and eliminating the brief blue-sky flash.

## 0.6.99 — 2026-11-26

- Emit `version.json` at the web root during builds: `{"commit": "<full commit SHA>", "builtAt": "<UTC build timestamp>", "dirty": <whether tracked files have uncommitted changes>}` (schema and helpers in `scripts/version.ts`), allowing instant inspection of the deployed commit from a single URL; abort the build upfront if run outside a git checkout. Exclude `version.json` from `precache.json` and always fetch it from the network in `sw.js` rather than serving a cached copy.

## 0.6.98 — 2026-11-26

- Fix `sw.js` navigation handling failing to fall back to cache when the host or upstream gateway returns an HTTP `5xx` / non-`2xx` error page (immediately serve the cached `"/"` shell when available offline, eliminating `"Service Error"` blank screens during deploy restarts); update deployment scripts to retain `/assets/` static chunks from the past 7 days, preventing `404`s when open tabs lazily load plugin UI chunks across consecutive releases.

## 0.6.97 — 2026-11-25

- Give Health its own home-screen icons (`health-icon-180/192/512.png`, rendered full-bleed square from the lead-provided SVG for OS corner masking), wired through `health.webmanifest` and the `apple-touch-icon` when opening `/health`.

## 0.6.96 — 2026-11-25

- Rename `@pol/app-pod` to `@pol/app-vault` (Vault) in the page startup module table.

## 0.6.95 — 2026-11-25

- Switch startup to local-first non-blocking city entry via `bootCity` (validating `pol-city` in the background and silently reloading only if the city DID changes), and defer Service Worker registration until `1500ms` after mount; exclude `/market/*.js` and large on-demand viewer chunks from `sw.js` precaching, cap precache concurrency at `4`, and reuse browser HTTP cache for content-hashed static assets; exclude the `dist` build directory when `shell-reserved-names.test.ts` scans `market/`.

## 0.6.94 — 2026-11-25

- Add single-flight deduplication and an 8-request concurrency limit to `keepRelease()` in `sw.js` so multi-tab sessions or new releases do not overwhelm proxy connection pools with hundreds of simultaneous asset fetches; cache navigation responses under `"/"` only when `Content-Type` is `text/html`, and automatically refetch or fall back to the cached shell if an app route transiently receives a non-HTML response, preventing raw CSS/JS from rendering as page text.

## 0.6.93 — 2026-11-25

- Add an assertion in `shell-reserved-names.test.ts` verifying a one-to-one match between all built-in app manifests under `market/*` and `SHIPPED_APPS`.

## 0.6.92 — 2026-11-25

- Add `@pol/app-pod` (personal Pod) to the page startup module table.

## 0.6.91 — 2026-11-25

- Mount `data-health` onto fixed device-scoped persistent storage `pol-data:device:health`, decoupling it completely from `did:zu` account sign-in and sign-out; paint the current light/dark theme background on the first frame of non-root app deep links in `index.html` to eliminate blue-sky gradient flashes, and provide a dedicated `health.webmanifest` and home-screen title for `/health`.

## 0.6.90 — 2026-11-24

- Remove host-local `src/landing.ts` and import `@pol/landing` in `index.html` and `src/main.ts` (`@pol/landing/boot` to start the landing screen and `setBootProgress` to report startup progress), dropping the two `landing.ts` exemptions from `check-ui-exempt.json` (zumind 0170).
- Rename the startup performance mark from `sibian:boot` to `pol:boot`; update `shell-words.test.ts` to listen for `pol:l10n` and store language preferences under `pol.langs` (zumind 0170).
- Paint the active light/dark theme background on the first frame for identity flow subpages (`/new`, `/receive`, `/recover`, `/give`, `/link`, `/login`) and same-tab account switch/sign-out reloads (`pol:quiet-boot`), skipping the bamboo-dragonfly splash animation and fading out immediately once ready.

## 0.6.89 — 2026-11-24

- Resolve isolated local storage scopes per active account `did` before boot (`@pol/ui-identity/start`): each signed-in account mounts dedicated `pol-records:<did>`, `pol-files:<did>`, `pol-data:<did>`, `pol.apps:<did>`, and `pol.places:<did>` stores, while signed-out sessions run against clean in-memory stores to mirror a fresh user's default desk view.

## 0.6.88 — 2026-11-24

- Fix landing screen `run()` returning early without installing `watchExit` in environments lacking a 2D canvas context (such as test DOMs); defer graceful exit into `draw()` when no context is available.

## 0.6.87 — 2026-11-24

- Clean up non-null assertions and unused catch bindings in the landing script along with stale `@ts-expect-error` directives in tests.

## 0.6.86 — 2026-11-24

- Import the device module table from `@pol/bundle-device/modules` and update test paths accordingly; no behavior change.

## 0.6.85 — 2026-11-24

- Import locales, dictionaries, and permission copy from `@pol/locale`; no behavior change.

## 0.6.84 — 2026-11-22

- Paint paper background immediately when opening `/@handle` instead of briefly flashing sky and sea (via a one-line inline script in `index.html` ahead of all modules).

## 0.6.83 — 2026-11-22

- Skip the city landing animation when opening a personal site (`/@handle`), showing a solid paper backdrop that fades out once the site renders.

## 0.6.82 — 2026-11-22

- On the one-time handoff from V0.2, have the service worker immediately reload open tabs onto V0.3 (per lead approval on 2026-11-21 to refresh legacy pages immediately after cutover): detecting V0.2 version caches during activation identifies open V0.2 pages whose requests all receive HTTP 410 from the host and would otherwise never self-reload while in use; subsequent V0.3 updates continue reloading quietly during idle moments as usual.

## 0.6.81 — 2026-11-21

- Add city status design spec `design/city-status.html` (authored by Fable 5.2): covers how the top bar, sub-bar line, and desk city-name button communicate offline, syncing, sending, and last-updated timestamps, complete with interactive demos, per-state visuals, narrow/wide and light/dark variants, implementation notes, new strings, and open product questions. Reference-only; excluded from production builds.

## 0.6.80 — 2026-11-21

- Tests: include the Settings and Log plugin entries in `shell-reserved-names.test.ts` now that each registers its own routes.

## 0.6.79 — 2026-11-21

- Tests: move the two upgrade route tests to `packages/upgrade` (`test/client/page.test.tsx`), where those routes are now self-registered.

## 0.6.78 — 2026-11-21

- Rename the `"Homestead"` app to `"Garden"` (per lead decision on 2026-11-21) across UI copy, descriptions, and doc comments.

## 0.6.77 — 2026-11-21

- When `pol-city` does not respond and the device has no remembered city, retry until the host answers instead of falling back to a hardcoded dev city (`did:zu:q4cm…`, unregistered everywhere) before booting (`start.ts` in `@pol/ui-city`). During the 2026-11-21 rehearsal, visitors opening `/upgrade` during the one-second host import restart signed their upgrade link to that placeholder city and waited indefinitely for confirmation. Production builds now include a fallback city only when `VITE_CITY` is explicitly set.

## 0.6.76 — 2026-11-21

- Update the Workshop app prototype page (`design/market-ui.html`) to stop linking two removed `src/` stylesheets and instead import `@pol/ui-theme/tokens.css` and `@pol/ui`'s `src/tree/kit.css` from its module.
- Remove `src/city.css` (moved into `@pol/ui-city`): `src/` no longer contains any stylesheets and `index.html` links none, keeping only the inline landing-screen block with `line-height: 1.6` restored on the landing text line so pre-React appearance stays identical.
- Remove `src/kit.css`: third-party app view-tree styles now live in `@pol/ui`'s `src/tree/kit.css`, removing one stylesheet from `index.html`.
- Remove `src/desk.css`: shell page and top-bar styles live in `@pol/ui-kit/page-bar.css`, handwritten page wrappers in `@pol/ui`'s `dom-page.css`, and the recovery-key reminder card temporarily in `@pol/ui-desk`, removing one stylesheet from `index.html`.
- Remove `src/style.css`: base and per-page shell styles move to `@pol/ui-layout`, bottom sheets to `@pol/ui`, note lists to `@pol/ui-notes`, and Workshop design additions to `@pol/ui-kit` and `@pol/app-workshop`, while dead selectors (`.box`, `.sheet-dim`, legacy settings nav `.snav a`) are deleted, removing one stylesheet from `index.html`.
- Remove `src/kiln.css`: shared design classes move to `@pol/ui-kit/kiln.css`, Workshop- and Publish-only rules move into their own packages, and unused rules (screenshot strip, checkboxes, sample settings/select rows, `.count`, `.tag.gray`/`.yellow`, `.item.fold`, `textarea.code`, `.top h1`, and `.ok` shadowed by `style.css`) are deleted, removing one stylesheet from `index.html`.
- Move element-level base rules from `kiln.css` and `style.css` into `base.css` in `@pol/ui-layout`.
- Remove `src/tokens.css` along with `:root` custom properties, color-scheme rules, and font declarations from `kiln.css` and `style.css`: all now live in `@pol/ui-theme`'s `tokens.css` imported by its plugin entry, removing one stylesheet from `index.html`.
- Partition the remaining `src/` stylesheets in place into CSS cascade layers (`@layer tokens, base, v02, parts`) — design tokens in `tokens`, element defaults in `base`, and class rules in `parts` — while per-package stylesheets stay unlayered so they override base rules regardless of load order just as when `index.html` loaded first; verified zero computed-style diffs across 264 screenshots prior to package extraction. Keep the single `desk.css` card-clearance rule unlayered so its specificity still overrides desk spacing.
- Remove unused `src/passport.css` (1,511 lines; Passport now renders `.ppf` and `.pf-*` styled inside `@pol/app-passport`, with nothing rendering `.pp-*`) along with `.pp-*`-only rules in `style.css`, removing one stylesheet from `index.html`.

## 0.6.66 — 2026-11-21

- Update test locale imports after moving locale modules to `packages/ui/src/locale/`; switch `shell-words.test.ts` to listen for `sibian:l10n` (`onWords` in `@pol/ui` was removed) and drop the redundant re-selecting-same-locale no-op test. Change built locale chunk paths to `/locale/l10n/`. Delete the dev prototype `design/market-ui.{html,ts}`, which used kernel `renderView` on Workshop app trees now migrated to models (leaving only Health renderable there).

## 0.6.65 — 2026-11-21

- Remove `.net` rules from `city.css` now that network-dependent buttons read `useLink`, leaving only the record `"Unsent"` badge driven by `<html data-link>` and `data-held`.

## 0.6.63 — 2026-11-21

- Remove the two `.dom-page` rules (viewport fill and top-bar margin) from `desk.css` following removal of the transitional `DomPage` wrapper; React-rendered pages fill the viewport via `page-bar.css` in `@pol/ui-kit`.
- Update tests for the rewritten identity pages: `test/shell-words.test.ts` no longer renders handwritten identity pages (their English copy is tested in `@pol/ui-identity`'s `test/words.test.tsx`), and `test/upgrade-page.test.ts` drops two source-text checks against `pages.ts` (desk/login links to upgrade and recovery-key return to upgrade are now tested through the UI plugin in `@pol/ui-identity`'s `test/client.test.tsx`).

## 0.6.62 — 2026-11-21

- Move Workshop-only styles from `src/kiln.css` into `packages/app-workshop` and delete unused prototype rules (mockup window, screenshot strip, sample settings tables/cards, pending column, etc.); Workshop's page key is `workshop`.

## 0.6.61 — 2026-11-21

- Move desk-only rules from `desk.css` (top bar under `#desk`, tiles, `home.apps`, and `#app:has(… #desk)`) into `@pol/ui-desk` for self-import, retaining the recovery-key reminder card and shared V0.2 top-bar/frame rules still used by other pages; scope `--gap` and `--r` from `:root` onto `#desk`.

## 0.6.60 — 2026-11-21

- Drop Friends from the landing-screen app background map `COLORS`: Friends was discontinued on 2026-11-21 (zumind 0167), so `/friends` renders page-not-found without a custom app backdrop.

## 0.6.59 — 2026-11-21

- Trim `city.css` down to the record `"Unsent"` badge and `.net` rules (for unmigrated elements reading `<html data-link>`), setting `pointer-events: none` on `.net` buttons while offline in place of the removed global click interceptor; move city-specific styles into `src/client/city.css` in `@pol/ui-city`.

## 0.6.58 — 2026-11-21

- Move Publish styles from `src/push.css` into the `@pol/app-push` UI plugin (`src/client/push.css`, imported directly by the page) and stop loading it from `index.html`.

## 0.6.57 — 2026-11-21

- `city.css`: style `"Identity unregistered"` next to the city name and the matching row in the city sheet (`.city-sheet-note.held`) as interactive buttons, coloring the latter red as well.

## 0.6.56 — 2026-11-21

- `city.css`: add an error-red variant next to the city name (`.city-word.bad` for `"Identity unregistered"`), and show `"Unsent"` on record badges when `<html data-held>` is set just like when offline.

## 0.6.55 — 2026-11-21

- Remove `.welcome` overlay styles from `desk.css` along with `test/welcome-layer.test.ts`: signed-out visitors no longer see a full-page welcome overlay (`ui-identity` now prompts on demand). Update `test/upgrade-page.test.ts` to read `toUpgrade`.

## 0.6.54 — 2026-11-20

- Slim `src/main.ts` down to startup (~150 lines): lock down the environment, resolve the displayed city, start the `page` profile, and mount the renderer onto `<main id="app">` via `ctx.inject(["uiRenderer"], …mount(#app))` following `dsh`, turning the entire page into a single React tree (P1b, zumind 0160). Move handwritten shell DOM pages as-is into `packages/client/` packages — `ui-identity` (identity flows, keys, upgrade handoff, persistent storage), `ui-desk` (desk and tiles), `ui-notes` (notes and not-found page), and `ui-city` (city sheet, status, top bar, city list) — while Settings, Upgrade, Passport, Workshop, Publish, `/@handle`, and app view-tree pages move into `src/pages/` in `@pol/ui`, taking `identity/`, `shell/`, `city-status.ts`, `notes.ts`, `keys.ts`, and their tests along. Replace nine full-page redraws with targeted per-page re-renders.
- `desk.css`: update child selectors like `#app:has(> #desk)` to match `.dom-page` (the layout-neutral wrapper around handwritten pages) and `.dom-page > .v2bar`; mark wide pages via `.pol-page[data-wide]` in `style.css` and move `#app:focus` to `.pol-page:focus` with unchanged visuals.
- Drop `NOTE_TYPE` from `config.ts` (now in `ui-notes`). Update tests: `shell-reserved-names` reads registered routes from a running `page` profile, `upgrade-page` checks `/upgrade` and `/upgrade/key` via `ctx.layout.entriesAt`, and `shell-words` reads from the relocated files.

## 0.6.53 — 2026-11-20

- Stop relying solely on `requestAnimationFrame` to dismiss the loading screen: `watchExit` in `src/landing.ts` polls every 250 ms via `leaveByClock`, dismissing after 1 s without animation frames once the page has rendered (or `pol` reports startup failure), and capping remaining frame-driven exit time at 4 s while still letting active animation frames complete the landing smoothly. Background tabs, occluded windows, and embedded webviews (such as Claude's in-app browser, where switching cities rendered the desk in 2.7 s but left the landing screen suspended mid-air until the first frame arrived at 39 s) throttle animation frames while keeping timers running. Wire both `quiet` (solid backdrop) and `run` (landing animation) exit paths so whichever trigger fires first runs exactly once; covered by `test/landing-exit.test.ts`.

## 0.6.52 — 2026-11-20

- Place the signed-out welcome overlay underneath the loading screen by lowering `.welcome` in `desk.css` from `z-index: 45` to `35` (below the loading screen at `40`). Previously, the welcome card popped over the descending loading animation as soon as the desk rendered; now the loading screen lands and fades out first to reveal the welcome layer, matching `landing.ts`'s assumption. Remove the `html[data-landing-night="true"] .welcome` night-palette overrides so the welcome layer uses standard desk colors without shifting tint as the loading screen fades. Covered by `test/welcome-layer.test.ts`.

## 0.6.51 — 2026-11-20

- Rework `"Save to password manager"` to submit a real `<form>` (username = DID, password = recovery key) before advancing to the verification step: Safari, Chrome, and macOS Passwords reliably offer to save credentials on password-form submission plus navigation, whereas `navigator.credentials.store` in Chrome resolves silently without guaranteeing a prompt while the UI prematurely claimed `"Saved to password manager"`. Always store the DID (never the handle) as the password-manager username (per lead decision on 2026-11-20), and count the key as saved only after verification succeeds.

## 0.6.50 — 2026-11-20

- Add `@pol/bundle-page/modules` UI plugins to the module table (P0b).

## 0.6.49 — 2026-11-20

- Delegate URL routing from the shell to `ctx.layout`: register shell routes in `src/shell/own-pages.ts` (one key per page) and drive `route()` from `ctx.layout`'s reactive source; hand off `go()`, `here()`, same-origin link interception, `popstate`, legacy `#/…` and V0.2 URLs, `/app/<ID>` short-name rewriting, and city path prefixes to `ctx.layout`. Visuals and behavior stay unchanged — `main.ts` still renders handwritten DOM and manages document title, focus, live announcements, and back-navigation scroll restoration — while legacy and invite URLs now also resolve under foreign-city path prefixes. Move `routes.ts`, `shell/addresses.ts`, `shell/back.ts`, `shell/place.ts`, and their tests into `@pol/ui-layout`, move `icons.ts`, `art.ts`, and sprite injection into `@pol/ui-theme`, switch the module table to `pageModules` from `@pol/bundle-page/modules`, and read reserved-name test routes from `ctx.layout`.

## 0.6.47 — 2026-11-20

- Replace the shell upgrade page with the upgrade plugin's own view (`@pol/upgrade/client`): add `upgradePage` in `main.ts` (matching `hallPage` via `ui.surface("upgrade", …)`) along with routes `/upgrade` and `/upgrade/key`; redirect the welcome view to `/upgrade` when legacy keys exist in the keystore instead of rendering a custom continuity page (clicking `"Back to desk"` from there shows the normal welcome screen); add a third sign-in option `"I have a legacy recovery key / Migrate identity from an older version"` pointing to `/upgrade/key`; and return the three-step recovery-key flow back to `/upgrade` when entered from upgrade. The last three behaviors activate only when the upgrade plugin provides its view.
- Delete `identity/continue-page.ts` and its tests along with `continueWith` in `identity/wire.ts`, retiring `"Auto-admitted when applying in Passport"` and `"Go to Passport to join"` now that devices submit admission automatically; guarded by `test/upgrade-page.test.ts`.

- Pass the self-sealing key (`identityOf`) when handing an identity to the signing service, and configure the `roster` entry with the displayed city's app roster so installing, uninstalling, or disabling an app on one device syncs across the user's other devices (zumind 0163).

## 0.6.46 — 2026-11-20

- Move legacy identity discovery and routing logic (`identity/old.ts`, `identity/continuity.ts`, and tests) into `@pol/upgrade`, leaving `identity/wire.ts` solely to wire local identity dependencies (directory, origin keystore) and the app roster into the upgrade step runner. Switch the continuity flow (`continueWith`) to the step runner so post-upgrade admission requests, legacy short-name claims, and record re-signing run automatically in the background and resume across page loads (replacing `catchUpAll`). When the city has already linked the legacy identity to a different key's DID (`taken`), create nothing and show `"Already upgraded on another device… Sign in with your recovery key or link from a signed-in device"`; users without a name who cannot reclaim their legacy handle are routed to handle selection upon clicking `"Enter desk"`.

## 0.6.45 — 2026-11-20

- Start the `page` profile instead of manually injecting a `ui` entry, add `uiModules` from `@pol/ui/modules` to the module table, and expose the Settings identity section via `ctx.views.show` (renamed from `pol`'s former `slots` service).

## 0.6.44 — 2026-11-20

- Pass the displayed city directly in `sync`'s startup config rather than waiting for the city service to settle (the web counterpart to the `@pol/device` 0.3.26 fix).

## 0.6.43 — 2026-11-20

- Include Garden in `V02_DEFAULTS` to match `default` in its manifest.

## 0.6.42 — 2026-11-20

- Split sign-in into two Signal-style side-by-side options: `"I have access to a signed-in device"` (QR scan without revoking other devices) and `"I don't have access to a signed-in device"` (recovery key), with footer `"No identity yet? Create identity"`. Show three steps below `/receive/scan`, title `/recover` as `"Enter your recovery key"` while accepting city handles as the account identifier, and drop `"Sign in with an identity from another city…"` now that city switching happens in-place within one web origin (zumind 0157).
- Require choosing a city handle (`garden/name`, available to visitors as well; zumind 0161) during identity creation with live availability checks, signing the handle and awaiting host confirmation once the identity is created before entering the three-screen `/new/key` recovery-key backup flow (intro → reveal → paste full key to confirm, modeled after Signal); leaving mid-flow keeps the bottom reminder card on the desk.
- Redesign the sub-bar activity line: replace `"Loading x/y"` with `"Syncing"` accompanied by two light pulses traveling toward each other along a 2px line, a single pulse moving toward the city while records are in flight, a brief green flash that fades upon initial sync completion, and a static dashed line when offline.
- Simplify the welcome card to `"No identity on this device yet."` and display the last 6 characters of the DID in the avatar menu when no name is set (zumind 0156).

## 0.6.41 — 2026-11-20

- Render whichever city appears in the URL path (`/<handle>/…` or `/did:zu:…/…`), resolving its host via the directory; list remembered cities in the city sheet alongside the user's standing in each and unread activity dots, switching and re-landing in-place when selected; migrate the legacy `pol.cities` list into `places` (zumind 0157).

## 0.6.40 — 2026-11-20

- Render the new horizontal booklet Passport view on `/passport` through the React layer when present, falling back to the legacy page otherwise.

## 0.6.39 — 2026-11-20

- Require the full recovery key (autofilled, pasted, or typed, ignoring spaces and line breaks) when confirming backup, dropping `"last 6 characters"` matching and curve-prefix-less inputs (per lead decision on 2026-11-20). Unify verification between the desk reminder card and Settings → Identity with prompt `"Paste or enter your full recovery key"` and error `"Recovery key does not match"`.

## 0.6.38 — 2026-11-20

- Match V0.2 on the home desk by keeping only the `"Passport"` built-in shell tile and removing the `"Log"` and `"Publish"` tiles (record verification/export lives under Settings → Log, and app publishing is reached via `"Publish app"` inside Workshop). Dynamically add or remove role-gated tiles while the desk is open whenever coordinator, curator, or inviter appointments change.

## 0.6.37 — 2026-11-20

- Submit membership applications in a single tap on `"Apply to join"` inside the city sheet, updating to `"Application sent, awaiting coordinator admission"` to prevent duplicate submissions; show the city bio beneath the city name, and show `"No records yet"` when the log is empty.

## 0.6.36 — 2026-11-20

- Standardize timestamp formatting across the city sheet and shell UI without zero-padding hours (e.g., `Yesterday 9:05`).

## 0.6.35 — 2026-11-20

- Preserve in-progress draft text in Notes across page redraws by routing reads and writes through `notes.ts`. Immediately show `"App not installed"` when opening a link to an uninstalled app instead of waiting ~10+ seconds, returning to the original link once installed from Workshop. Standardize device-linking copy to `"Link new device"` across the avatar menu, Settings, and handoff screen, and add accessible labels to the avatar and back buttons.

## 0.6.34 — 2026-11-20

- Remove the border and background fill from the commemorative badge row in Passport.

## 0.6.33 — 2026-11-20

- Support searching cities by name in the city sheet (zumind 0153): typing a name queries the directory's city index (`<directory>/cities`, `:4103` in dev) and lists matching cities below with the current city badged for one-tap navigation, showing `"City not found"` when empty and silently hiding search results if the index is unreachable while keeping direct URL entry working as before.

## 0.6.32 — 2026-11-20

- Drive desk tile visibility from each app manifest's `for` and `desk` fields (`hasTile`, `forSome`, `tileFor` in `shell/tiles.ts`) rather than hardcoding officer-only or hidden apps, sharing `@pol/device`'s `forPerson` rule with Workshop.

## 0.6.31 — 2026-11-19

- Remove the `"Settings"` tile from the desk so Settings is accessed exclusively from the top-right avatar menu as in V0.2 (`desktop: false` in the City Hall manifest), and add gear and viewfinder icons (`i-gear`, `i-scan` in `src/icons.ts`) beside `"Settings"` and `"Scan QR"` in that menu.

## 0.6.30 — 2026-11-19

- Vertically align Workshop card titles with their icons when no description line is present.

## 0.6.29 — 2026-11-19

- Serve installed apps at their short-name URLs (`/health/add` instead of `/app/<ID>/add`; zumind 0151, per lead decision on 2026-11-19). Legacy `/app/<ID>/…` links still open and rewrite in place to the short-name URL while preserving subpaths, query strings, and hashes, and desk tiles link directly to short names; apps whose short name collides with `RESERVED_NAMES` in `@pol/device` remain under `/app/<ID>/…`.
- Resolve short-name collisions across two installed apps from different publishers on one device by preferring (1) apps shipped with `pol`, then (2) city default-installed apps, falling back to `/app/<ID>/…` for both if still tied.
- Add `shell-reserved-names.test.ts` verifying that first path segments of shell routes, React-rendered V0.2 pages, and non-SPA nginx host endpoints all appear in `RESERVED_NAMES`, and that no app under `market/` uses a reserved name.

## 0.6.28 — 2026-11-19

- Replace the permanent `"This device / Last synced / Queued"` rows and `"Connected"` label on the city card with silence when healthy and a single status line only while offline, connecting, or holding unsent records. Standardize connection and sync copy across the UI: `"Offline"`, `"Connecting…"`, `"Sending 2 items"`, `"2 unsent"`, `"Updated Today 21:24"`, and `"Loading 3/7"`; update per-record badges to `"Unsent / Sending / Refused"`, and change `"Cannot reach city"` to `"Unable to connect to this city"`.

## 0.6.27 — 2026-11-19

- Preserve typed text in the city-switcher URL input after reporting that the entered URL is not a valid city (fixing iOS keyboards that omit input events and had their field cleared on redraw).

## 0.6.26 — 2026-11-19

- Redesign the sheet opened by tapping the city name after V0.2's `"Switch city"` dialog: list the current city and the user's standing (`coordinator`, `curator`, `resident`, `visitor`), followed by other cities remembered on this device for one-tap navigation, a URL field for visiting another city (with validation feedback), an `"Apply to join"` link to Passport for visitors, and connection/sync status below.
- Treat each web origin as a city: switching navigates to the target city's site (where existing identities can sign in) and records the referring city from `?from=` in local browser storage scoped to that origin.

## 0.6.25 — 2026-11-19

- Include `cut: []` in fallback city sync status when `ctx.sync` is absent, matching `SyncStatus` in `@pol/device` 0.3.14.

## 0.6.24 — 2026-11-19

- Consolidate sign-in onto a single screen: `/receive` shows recovery-key entry above `"Scan with phone to sign in"`, immediately rendering a QR code with a 5-minute countdown, and `/recover` renders the same view. Scanning with the phone's native camera opens `/link` on the city (redirected from the relay URL by `@pol/host` 0.2.7), prompts `"Sign in new device as '…'?"`, and transfers keys only after tapping `"Allow"`, or explains how to reopen from the home-screen city app if the phone browser lacks an active identity.
- Provide a shell identity API (`src/identity/settings-api.ts`, `@pol/app-kit/views/identity`) to the Settings → Identity view: exposes name, DID, public key, recovery-key backup status (`unsaved`, `saved`, `elsewhere`), local key deletion plus `Held.saved` timestamp recording upon backup verification, and sign-out — without exposing signing keys to the view. Route both `/settings` and `/settings/hall/…` through `app-hall` views and redirect `/me` to Settings → Identity.
- Turn the avatar button into a menu sheet containing the identity card (linking to Identity settings), an unsaved recovery-key warning (linking to backup), Settings, and QR device linking.

## 0.6.23 — 2026-11-19

- Workshop: anchor mobile install and `"Accept and update"` sheets to the bottom of the viewport like modal dialogs in the design spec, fixing tall app headers pushing the confirmation card off-screen on iOS Simulator so tapping `"Install"` appeared unresponsive.

## 0.6.22 — 2026-11-19

- Proxy `/relay` WebSocket traffic in the dev server to the local `iroh` relay (`POL_RELAY`, defaulting to `127.0.0.1:3340`), mirroring production nginx so nearby transfer works locally.
- Add `public/near/` containing the prebuilt V0.2 `near.js` and `near_bg.wasm` local-network `iroh` endpoint artifacts plus a `README.md` documenting provenance and rebuild steps, loaded lazily on first nearby session.
- Skip precaching `/near/` (~2 MB WASM) during service worker installation so it is cached only when used, enforced by a dedicated test.

## 0.6.21 — 2026-11-19

- Style `"Sensitive"` badges in Workshop permission rows using the warning accent color.

## 0.6.20 — 2026-11-19

- Pass `/workshop/` subpaths, referrer context, and navigation/back helpers (`src/shell/workshop.ts`) to Workshop views so every Workshop screen has a distinct URL and browser Back restores list scroll position.
- Workshop styling: allow long identifiers and right-hand labels in service, permission, and installed rows to wrap without overflowing; add an expandable `"System components"` row under Installed; and place the mobile `"…"` overflow button after the primary action button in app headers.

## 0.6.19 — 2026-11-19

- Update the upgrade screen's `"Carried over / Not carried over"` summary to reflect current migration coverage: Archive images/files, audio recordings and transcripts, Social Layer settings, and user-installed apps are now migrated, while Q&A, rich articles, sentence translations, speaker names, and unclaimed invites are excluded, plus a note explaining that legacy posts by others remain visible with a `"Legacy"` badge.

## 0.6.18 — 2026-11-19

- Redirect `/app/<ID>` for uninstalled apps directly to `/workshop/app/<ID>` in Workshop (stripping inner app subpaths) so users can install them immediately, while non-app-ID paths continue showing not-installed.
- Point `"Edit in Garden"` on the Identity screen to `appId("pol", "garden")` so uninstalled devices route cleanly to Workshop instead of hitting broken `/workshop/app/garden`.

## 0.6.17 — 2026-11-19

- Hide desk tiles for Live, Recording, Hackathon, and Social Layer to match V0.2 (entered from Event pages or embedded in other apps) while keeping them installed, running, and openable from Workshop.
- Carry over user-installed built-in `pol` apps from V0.2 during upgrade without reinstalling default apps the user had removed, running at most once per legacy identity.

## 0.6.16 — 2026-11-19

- Enforce at least `16px` font size on shell inputs on touch devices to prevent iOS Safari from zooming the viewport on focus.
- Lay out the Workshop app facts bar in two columns on narrow viewports without stray leading divider lines on wrapped rows.
- Restrict Embassy, Curation, and Echo desk tiles to active officeholders as in V0.2 (Curation: coordinators and curators; Embassy: coordinators and resident inviters; Echo: coordinators) even when installed city-wide by default.
- Show the city's default apps (Events, Archive, Agora, Live) on the desk for signed-out visitors just like first launch in V0.2, rather than only Passport and `"Add apps"`.
- Add `test/words-hant.test.ts` failing CI whenever `pol` UI strings change without regenerating the Traditional Chinese locale bundle.

## 0.6.15 — 2026-11-19

- Explain why the city rejected a device's legacy key link (`LinkRefusal`) on the upgrade screen and how to resolve it (upgrade from the device where keys were rotated or share the code with a coordinator), instead of misleadingly showing `"Re-signed 0 records"`.

## 0.6.14 — 2026-11-19

- Localize app titles across desk tiles, app top bars, and document titles according to the user's selected language.

## 0.6.12 — 2026-11-19

- Localize shell UI copy dynamically via `t` from `@pol/ui/words` across the desk, top bar, identity screens, notes, onboarding, sign-in, device handoff, city status, and not-found pages — reusing existing V0.2 translation domains and phrasings (`"Sign in to existing account"`, `"Back to desk"`, `"Verify that the numbers match on both devices"`, `"Confirm"`) where available and placing new strings in `pol-shell` and `pol-identity` with English baselines.
- Re-render the active page in place at its current scroll offset whenever translations load or change in Settings → Language, updating `<html lang dir>` and formatting relative/calendar dates via `fmt`.
- Use localized manifest app titles (`appTitle`) while waiting for a V0.2 app route to finish installing.

- Delegate `/@handle` public profile rendering to the installed V0.2 Garden app when present on the device, falling back to the legacy view otherwise.
- Route settings subpages (`/settings/log`, `/settings/hall/…`) to their respective plugins and redirect V0.2 `/log` to Log.
- Hand URL invite codes off to Passport (`ctx.passport.joinWith`).

## 0.6.11 — 2026-11-19

- Keep each person as a single identity across V0.2 upgrades: query `v02/from` on the home city first to reuse an existing `did:zu` (verifying key liveness against the directory) if already upgraded under the same key on another device, creating a new genesis operation in the directory before persisting keys only when the city confirms none exists; pause creation with clear offline/pending instructions when unreachable or unverified, and stop relying on `pol.upgraded` so clearing local storage never forks a duplicate identity.
- Render one button per legacy identity on the welcome screen when multiple keys exist in the V0.2 keyring, ordering the previously active identity first.
- Sign bidirectional `upgrade.link` records after upgrading and re-sign legacy records under the new identity (`carryOver`), re-running on subsequent opens to catch records awaiting peers' upgrades, and clearly list what is and is not migrated.
- Move identity code under `src/identity/` and replace `src/upgrade.ts` with `@pol/upgrade/device`.
- Add `"Sign in with recovery key"` (`/recover` and welcome screen): accept an account (DID or handle) plus recovery key to sign a directory key-rotation operation for this device while revoking signing keys on prior devices, with explicit UI notice.
- Block sign-out while an unbacked-up recovery key remains on this device with V0.2's message `"Recovery key is not saved elsewhere — do not sign out on this device"`, enforced inside the key-forgetting step.
- Require autofilling the recovery key from a password manager or typing its last 6 characters in `"I have saved it"` before erasing the local copy, showing `"Recovery key does not match"` on mismatch and `"Can't find your recovery key?"` to reveal it again, alongside displaying the account DID for password managers.
- Align `"Hand off to another device"` and `"Sign in with existing identity → Another device"` with V0.2's `"Link new device"`: the new device displays/copies a QR code scanned or pasted on the existing device, both compute and show a 6-digit verification number from the QR and encapsulation public keys, and keys are accepted only after tapping `"Numbers match, sign in"`.
- Show the user's city handle (`/@handle` from Garden) on the Identity screen with an `"Edit in Garden"` button instead of duplicating handle registration outside Garden.

## 0.6.10 — 2026-11-19

- Render `/settings/<name>/…` plugin pages for `app-<name>` through the React layer: `/settings/log` maps to Log (`@pol/app-log`) and `/settings/hall/lang` plus `/settings/hall/data` map to Settings language and data (`@pol/app-hall`), adding both packages to the module table.

## 0.6.9 — 2026-11-19

- Route all legacy V0.2 URLs cleanly while preserving URL hashes: `/join/<city>#<invite-code>` and `/passport/join/<city>` open Passport's join flow with the invite code, `/visit/<city>` opens that city in Passport, app paths like `/events/<event>` rewrite to the installed app preserving subpaths, `/kiln`, `/hall`, `/identity`, `/log`, `/polis`, `/agora`, and `/link` map to their new paths, and `/passport/…` plus `/settings/…` open directly instead of falling back to the desk.
- Show `"Opening…"` while awaiting city default apps on a fresh device and swap in the app as soon as it arrives, or show `"App not installed"` with a link to Workshop if it does not; identify unmigratable V0.2 invite/proof URLs as legacy links, and show page-not-found with a link back to the desk for unknown paths.
- PWA installation support: reuse V0.2 manifest/icons at the same URLs, update document titles, request persistent origin storage once an identity exists, and apply app updates unobtrusively when idle (matching V0.2's `fresh.js`).
- Purge legacy V0.2 caches (`sibian-*` and `versions-v1`) on service worker activation while preserving `media-v1` and IndexedDB.
- Return to the referring in-app page from the top-bar Back button, falling back to the desk only on direct entry.
- Desk: keep failed apps visible with an `"Error"` badge as in V0.2 (showing `"Unable to open: …"` when tapped) instead of hiding them, and render red numeric action badges or unread dots on app tiles.

## 0.6.8 — 2026-11-19

- Build web workers as ES modules (matching V0.2) so Health OCR can dynamically import modules inside workers.
- Exclude large Health and document-viewer assets (WebAssembly, PDF fonts/CMaps, and their workers — 24.2 MB on-demand vs. 5.2 MB precached) from service worker precaching, caching them only when used on a device.

## 0.6.7 — 2026-11-19

- Expose the running device instance as `polDevice` in the browser console during development.

## 0.6.6 — 2026-11-19

- Record `sibian:boot` and `sibian:desk` performance marks on page open for the water-clock benchmark harness.

## 0.6.5 — 2026-11-19

- Place locale bundles under `assets/l10n/` and cache only the languages requested on a given device in the service worker rather than precaching all locales upfront.

## 0.6.4 — 2026-11-19

- Add the `@pol/ui` React layer (modeled on DeepSeek Harness slots and renderers; zumind 0144): installed apps that expose a built-in `pol` view render `/app/<id>` through React inside a shell container while remaining pages migrate incrementally.
- Route `/events/…` links inside V0.2 views to the installed Events app, or to Workshop when uninstalled.

## 0.6.3 — 2026-11-19

- Switch `/market/` requests (app manifests and bundles) in the service worker to network-first with a 3-second fallback timeout instead of cache-first, preventing newly deployed releases from serving stale manifests on first open.

## 0.6.2 — 2026-11-19

- Trigger a background app-manifest sync 2 seconds after startup (`followAfterMs: 2000`) so previously installed apps pick up V0.2 tile artwork without opening Workshop first.
- Automatically redraw desk tiles whenever the app roster changes (`apps/changed`).

## 0.6.1 — 2026-11-19

- Port all 24 V0.2 illustrations byte-for-byte into `art.ts` inside the page SVG sprite so desk tiles, top bars, and Workshop render each app's V0.2 artwork, background fill, and label color by name.
- Switch the Publish tile to V0.2's `"Workshop"` colonnade illustration (terracotta) and drop the custom jar icon; use V0.2 illustrations instead of line icons on Workshop-installed app tiles.
- Condense network status next to the city name (`city-status.ts`) — showing `"Offline"` when disconnected, `"Sending 2"` when records have been in flight past 1.5 s, and nothing otherwise — and remove the bottom status bar and sheet (`status.ts`).
- Open the city sheet (`This device`, `Last synced`, `Queued`) when tapping the city name instead of jumping to Passport (which has its own desk tile).
- Adopt V0.2 top bars across Workshop, Publish, Settings, and app screens: dark back button and mini app illustration on the left, city badge on the right, and sub-bar status (`"As of Today 21:24"` offline, `"Fetching · 3 / 7"` on initial load).
- Show only timestamps on Notes entries plus `"Unsent"`, `"Sending"`, or `"Refused"` badges when applicable, with no separate detail screen.
- Append `"… · Requires network"` and disable `.net` buttons while offline.

## 0.6.0 — 2026-11-18

- Treat the city-signed `pol/city` record as authoritative for the city name: render the host-reported name initially, then verify `pol/city` once the device starts and update plus cache the name locally if different.

## 0.5.1 — 2026-11-18

- Add a collapsible bottom status bar (`status.ts`) that stays hidden when healthy and surfaces concise notices when offline/unreachable, sending records, holding host-refused records, or freshly caught up, expanding with details plus `"Send again"`, `"Discard"`, and `"Sync now"` actions.
- Add a production-only service worker (`public/sw.js`) and build-generated `precache.json` so the page and all static assets work offline without intercepting `/.well-known/` or `/directory/`.
- Make Notes local-first via `ctx.store`: offline writes save locally with a pending badge and send automatically upon reconnect.
- Cache the home city's DID and name across launches, falling back to the remembered city if the host does not respond within 2.5 s so startup never hangs.

## 0.5.0 — 2026-11-18

- Update the browser tab title on navigation (`Page · City`, or just `City` on the desk).
- Move focus to `<main>` and announce the new page title to screen readers via a hidden `aria-live` region on navigation (skipping focus transfer on initial load).
- Scroll new pages to the top and restore prior scroll offsets on browser Back.
- Centralize routing helpers (`documentTitle`, `scrollOf`) in `src/routes.ts` with unit tests.

## 0.4.1 — 2026-11-18

- Read the city name dynamically from the host's `pol-city` endpoint instead of hardcoding it, defaulting to `"This city"` when unnamed.

## 0.4.0 — 2026-11-18

- Migrate URLs from hash fragments to clean History API paths (`/push`, `/workshop`, `/workshop/app/<ID>`, `/app/<ID>/…`, `/@handle`) without full page reloads and with working Back/Forward navigation.
- Intercept same-origin shell and app links for client-side navigation while letting the browser handle `/.well-known/`, `/directory/`, cross-origin URLs, new-tab targets, and modified clicks.
- Rewrite legacy `#/…` URLs to their path equivalents on open so shared links keep working.
- Extract route matching into `src/routes.ts` with unit tests.
- Remove underlines from button-styled links (`a.btn`).

## 0.3.3 — 2026-11-18

- Recognize `/@handle` and `/@handle/page` URLs to render public profile pages contributed to `person.page` by `garden`, viewable without signing in.

## 0.3.2 — 2026-11-18

- Pass the `/market/` catalog to Workshop instead of Publish.

## 0.3.1 — 2026-11-18

- Render desk icons for installed apps that open `#/app/<id>/…`.
- Add `kit.css` styling Workshop app UI primitives so apps carry no bundled stylesheets.
- Serve built-in `pol` app bundles under `/market/` for publishing via Publish.

## 0.3.0 — 2026-11-18

- Add the `"Publish"` desk icon (custom terracotta jar) and `#/push` route, plus `push` background color support on the loading screen.
- Route `#/workshop/<…>` subpaths to Workshop so Publish can deep-link to individual app pages.
- Add `i-up` and `i-file` icons and `src/push.css` covering the delta between `push-ui.html` and Workshop styles.
- Style confirmation dialog titles and item rows.
- Design mockups: remove the publish button from `kiln-ui.html` and add `push-ui.html`.
- Format `desk.css` with Biome and add an ignore directive for the `min-height` `svh` fallback.

## 0.2.0 — 2026-11-18

- Loading screen: port V0.2's landing animation (`src/landing.ts`), driven by `pol` boot progress, failure, and ready attributes on `<html>`.
- Replace the home screen with V0.2's desk: city and user in the top bar, Passport, Notes, Settings, and Add Apps tiles with V0.2 illustrations and palette, a welcome card when signed out, and a bottom reminder card when the recovery key is unsaved.
- Add `#/me` (Identity) and `#/notes` (Notes) screens, and apply V0.2 page top bars to create, sign-in, and handoff flows.
- Format note timestamps via `Intl` explicitly since `toLocaleString` ignores locale arguments after `lockdown()`.

## 0.1.0 — 2026-11-18

- Initial standalone release: browser shell for creating identities, storing keys, writing records, and signing in elsewhere; V0.2-to-`did:zu` identity upgrade module; and home-screen app slots.
