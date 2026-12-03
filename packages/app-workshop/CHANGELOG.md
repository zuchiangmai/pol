# @pol/app-workshop

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.2.56 — 2026-11-26

- Updated comments to match the city top bar: the right end of the bar now displays a status word rather than the city emblem (ui-city 0.1.32).

## 0.2.55 — 2026-11-25

- `readShipped` now reads `cid`, `grants`, `services`, `optional`, `types`, `fills`, and `hasTile` directly from precompiled `/market/index.json`, avoiding fetching and evaluating every `/market/<name>.js` bundle on initial load; falls back to fetching `<name>.js` when precompiled fields are absent.

## 0.2.54 — 2026-11-25

- Fixed an unexpected jump to an app (jumping to Health on zuchiangmai.com) after entering Workshop from "Add App" on the desk. Workshop's "came for a specific app, go back once installed" behavior now waits only when arriving from that app's URL onto its own Workshop detail page (`/workshop/app/<ID>` or `/workshop/<name>`, i.e., via "Go to Workshop"); opening the browse list, Installed tab, or another app's page waits for nothing and never calls `back()` on its own. Apps matched by ID can also wait.

## 0.2.53 — 2026-11-25

- Switched the on-demand app opening page (`workshop.opening`) top bar to `city.bar` with `goBack`, restoring the back button.

## 0.2.52 — 2026-11-25

- Exposed unique short-name apps in the current city from the Workshop UI plugin to `ctx.layout.knownListings` and triggered catalog loading when cold-starting onto an unknown short-name path, allowing resident-published third-party short-name apps to render the in-place on-demand opening card as well; added a secondary "Go to Workshop" link to the `OpeningPage` missing fallback.

## 0.2.51 — 2026-11-25

- Added an independent, orthogonal "Show on desk" toggle (`WorkshopModel.setDesk`, signing `app/desk` records) under Embassy's "City Apps", allowing city coordinators to override the default desk visibility from an app manifest and sync changes to the city desk in real time.

## 0.2.50 — 2026-11-25

- Skipped waiting for `followAfterMs` on the first post-boot manifest check when no default apps are installed locally yet, and parallelized built-in `catalog` fetching with local city record reads; removed bare "Opening..." text on the deep-link on-demand loading page (`workshop.opening`) in favor of a silent `<PageSkeleton>` and a centered `<EmptyState>` card.

## 0.2.49 — 2026-11-25

- Added seamless direct opening for deep links (`WorkshopModel.openForLink` and `main` slot entry `workshop.opening`): opening a deep link to an uninstalled app keeps the original URL intact, silently installs and mounts built-in apps and apps not requesting `keys` signing permissions before switching in place to the target subpage, and renders an in-place app card with a one-click "Open" button for resident third-party apps requesting `keys` signing permissions.

## 0.2.48 — 2026-11-24

- Replaced both transitional `allUnit` projections in `app-workshop` with pure incremental fold units `workshopListingsUnit` and `workshopWatchUnit` (`src/unit.ts`), and added `checkUnit` order-independence unit tests.

## 0.2.47 — 2026-11-24

- Removed the retired `v02` layer from `@layer` declarations.

## 0.2.46 — 2026-11-24

- Removed deprecated `feed` (podcast subscription) from service name mappings and screen test fixtures.

## 0.2.45 — 2026-11-24

- Removed legacy `projections.define` / `value` / `refresh` calls and switched to reading Workshop listings via `projections.register(allUnit(...))` and `settled()`.

## 0.2.44 — 2026-11-24

- Added `projections.register()` to screenshot test mock contexts to support Workshop projection subscriptions.

## 0.2.43 — 2026-11-24

- Reused the `embassy.apps` declaration from `SlotMap` and removed the `ctx.slots as unknown` type cast.

## 0.2.42 — 2026-11-24

- Registered debounced projection units on demand per currently browsed city in Workshop, removing direct `store/changed` listeners.

## 0.2.41 — 2026-11-24

- Replaced enlarged native checkboxes for "Install by default" and "Delist" in Embassy's "City Apps" with `<Switch>` from `@pol/ui-kit/switch`; added `art` (commemorative stamp illustration) and `shot` (web screenshot) to service labels in Workshop app details.

## 0.2.40 — 2026-11-24

- Imported app state and roster types from `@pol/apps`, and city and market shelf types from `@pol/contract/{city,market}`.

## 0.2.39 — 2026-11-24

- Switched to importing the `NameService` type from `@pol/names` or device module tables from `@pol/bundle-device/modules`; behavior unchanged.

## 0.2.38 — 2026-11-24

- Switched language, dictionary, and permission copy imports to `@pol/locale`; behavior unchanged.

## 0.2.37 — 2026-11-24

- Imported catalog and city readers from `@pol/contract/market` and `@pol/contract/city`, removing device kernel imports; behavior unchanged.

## 0.2.36 — 2026-11-22

- Switched UI plugin tests to `framed` from the new `@pol/page-testing` package (replacing `@pol/ui-layout/testing`), added to `devDependencies`; test-only change.

## 0.2.35 — 2026-11-21

- Replaced the top bar on every Workshop page with the city top bar (`city.bar` and `city.line` from `ui-city`): back button, Workshop icon (stoa), and the city mark on the right showing offline, syncing, and sending states, with the city status line underneath. The "Workshop" heading remains below the top bar on the same row as city switching and "Publish App", removing the previous "Back to desk" link before the title.

## 0.2.34 — 2026-11-21

- Renamed "Homestead" to "Garden" (per maintainer decision on 2026-11-21) across UI copy, descriptions, and comments.

## 0.2.33 — 2026-11-21

- Moved design classes used exclusively by Workshop (toolbar, search, badges, Installed groups and rows, switches, popovers, install confirmation cards, etc.) from `apps/web/src/kiln.css` into the leading `parts` layer of `workshop.css`, along with shell-specific overrides (app detail left column, sigil inside avatars, locked switches, right-aligned install card). Pages now import `@pol/ui-kit/kiln.css` first.

## 0.2.32 — 2026-11-21

- Bundled Workshop's own pages via the `app-workshop-ui` entry in `pol-page` and deleted the P1b transitional page; added the back-to-desk button (`data-home`, previously supplied by the shell top bar) to the browse and Installed headers.
- Moved Workshop-only styles from `apps/web/src/kiln.css` (publisher line on app pages, update banner above Installed, Installed groups, and the "browsing another city" banner) into `client/workshop.css` imported directly by the UI; styles shared with Push and legacy views remain in `kiln.css`.

## 0.2.31 — 2026-11-21

- Rewrote into a single two-sided package in the dsh style (zumind 0160). Object layer `src/`: the model (`model.ts` for types, `workshop.ts`) exposes three sources (`cities`, `market`, `device`, preserving reference identity between changes) and actions (`open`, `visit`, `install`, `uninstall`, `setEnabled`, `update`, `setDefault`, `setDown`), provided as the `model.workshop` service. Re-reads triggered by record changes read only local storage and only after Workshop has been read once (devices that have never opened Workshop and do not set `followAfterMs` still do not read the market on their own); shipped app catalogs are fetched only when opening the page, switching cities, on the single post-boot check, and on `apps/carried`, until fetched. Install, uninstall, delist, default-install, and city-switching behavior and grants remain unchanged.
- UI `src/client/` (`@pol/app-workshop/client`, exporting only `inject` and `apply`): props-only `.tsx` components registered in `main` (key `workshop`), registering `/workshop` and `/workshop/…` with `ctx.layout`; back navigation on app pages and returning after installing a requested missing legacy app work as before. Deleted the data-tree page and `workshop.page`.
- Folded Embassy's "City Apps" view into this package (`client/city-apps.tsx`), registered into `embassy.apps` in the new style with unchanged slot name and host props; deleted `views/city-apps` from `packages/ui` and `@pol/app-kit/views/city-apps`.
- Intentional markup updates (updated alongside `test/screens/` in the same commit): all buttons set `type="button"`; interactive elements no longer use `div`, `span`, or `article` with `role="button"` — tabs are links to the two URLs, card titles are links covering the whole card, Installed rows are links, and back controls and toggles are buttons; the "Permissions" section on app pages and "System" under Installed are expanded inline rather than collapsible ("System" is now a peer group alongside "City defaults" and "Installed by you"); the city switcher uses the UI kit popover anchored to its trigger button; when the shipped app catalog cannot be fetched, the browse page reads "Unable to connect to this city. An internet connection is required for this step."

## 0.2.30 — 2026-11-21

- Rewrote into a single two-sided package in the dsh style (zumind 0160). Object layer `src/`: the model (`model.ts` for types, `workshop.ts`) exposes three sources (`cities`, `market`, `device`, preserving reference identity between changes) and actions (`open`, `visit`, `install`, `uninstall`, `setEnabled`, `update`, `setDefault`, `setDown`), provided as the `model.workshop` service. Re-reads triggered by record changes read local storage only; shipped app catalogs are fetched only when opening the page, switching cities, on the single post-boot check, and on `apps/carried`, until fetched. Install, uninstall, delist, default-install, and city-switching behavior and grants remain unchanged; moved the 0.2.29 retirement of pol apps removed from the catalog into the model (`catalog.ts` returns listed catalog IDs and calls `ctx.apps.retire` after reading), and updated tests to drive the model.
- UI `src/client/` (`@pol/app-workshop/client`, exporting only `inject` and `apply`): props-only `.tsx` components registered in `main` (key `workshop`), registering `/workshop` and `/workshop/…` with `ctx.layout`; back navigation on app pages and returning after installing a requested missing legacy app work as before. Deleted the data-tree page and `workshop.page`.
- Folded Embassy's "City Apps" view into this package (`client/city-apps.tsx`), registered into `embassy.apps` in the new style with unchanged slot name and host props; deleted `views/city-apps` from `packages/ui` and `@pol/app-kit/views/city-apps`.
- Intentional markup updates (updated alongside `test/screens/` in the same commit): all buttons set `type="button"`; interactive elements no longer use `div`, `span`, or `article` with `role="button"` — tabs are links to the two URLs, card titles are links covering the whole card, Installed rows are links, and back controls and toggles are buttons; the "Permissions" section on app pages and "System" under Installed are expanded inline rather than collapsible ("System" is now a peer group alongside "City defaults" and "Installed by you"); the city switcher uses the UI kit popover anchored to its trigger button; when the shipped app catalog cannot be fetched, the browse page reads "Unable to connect to this city. An internet connection is required for this step."

## 0.2.29 — 2026-11-21

- After reading the page's app catalog, retired any installed pol-shipped apps no longer listed in the catalog via the roster (`ctx.apps.retire`, zumind 0167); leaves everything untouched when the catalog itself fails to load (network error, 404, or invalid JSON).

## 0.2.28 — 2026-11-20

- Marked app disabling caused by city delisting as non-user-initiated in the roster (third argument to `setEnabled`), preventing it from syncing across the user's other devices (zumind 0163).

## 0.2.27 — 2026-11-20

- Renamed pol's legacy slot service to `views`: updated `inject` and call sites to `ctx.views` (freeing root `slots` for dsh's slot registry), and updated the corresponding Installed row ID to `views`.

## 0.2.26 — 2026-11-20

- Shown a "Publish App" button next to the city name in the Workshop header for residents of the current city, linking to Push (matching its V0.2 placement); hidden for visitors and when browsing another city's Workshop.

## 0.2.25 — 2026-11-20

- Rewrote "System" component descriptions under "Installed" into plain language with translations; disambiguated duplicate "Logs" and "Data" entries into "Runtime Logs" and "Health Data", and added names and descriptions for the Garden and Upgrade modules.

## 0.2.24 — 2026-11-20

- Displayed publisher names on Workshop cards and Push previews (hiding raw DIDs when unnamed), and enabled searching by publisher name.

## 0.2.23 — 2026-11-20

- Counted only listed apps in "Installed", grouped by the current city's default-install state; displayed human-readable service labels (e.g., "Podcast subscription") instead of raw IDs on app pages, labeled built-in apps with "Source: Built-in app", and omitted empty service or permission sections.

## 0.2.22 — 2026-11-20

- Filtered visible apps by manifest `for` rules (`forPerson` from `@pol/device`) rather than hardcoding Embassy, Curate, and Echo; carried `for` and `desk` from the built-in catalog into listings.

## 0.2.21 — 2026-11-20

- Moved default-install and delisting controls for the current city into Embassy's "City Apps": Workshop supplies all city apps (including delisted ones) and both toggles there, replacing the coordinator's `⋯` menu on app pages with a "Manage in Embassy" link.

## 0.2.20 — 2026-11-20

- Removed category filter pills (All, Events, Records, AI, Spaces, Tools) from the browse view, listing all apps in a single clean list with search only (per maintainer decision on 2026-11-20). `category` in listing records is still preserved in storage but no longer displayed in Workshop.

## 0.2.19 — 2026-11-19

- Made clicking "Install" install immediately (zumind 0150): "Install" on browse cards no longer navigates to the app page, and "Install" on app pages no longer opens a permission confirmation card — both install on click with the requested grants and switch immediately to "Installed". Signing, read, write, file storage, and city service requirements remain listed under "Services" on the app page, and the "Approve and update" card when a new version requests extra permissions is unchanged. Intentional departure from the `kiln-ui.html` mockup per maintainer direction.

## 0.2.18 — 2026-11-19

- Deduplicated app detail metadata so each fact appears once: author and "Shipped with pol" appear only under "Author"; "Updated" appears only when a timestamp exists; "Version history" appears only when two or more versions exist; shipped app cards no longer repeat "Shipped with pol · 0.1.x"; and opening the install card hides the page-level "Install" button so only one primary CTA is visible at a time.

## 0.2.17 — 2026-11-19

- Restricted Embassy, Curate, and Echo visibility to active officeholders (matching V0.2: Embassy for coordinators and inviters, Curate for curators and coordinators, Echo for coordinators), hiding them from others in both Browse and Installed. Previously, visitors saw them marked "Installed" with no desk tile, or saw "Install" on Echo despite its "Coordinators only" description.

## 0.2.16 — 2026-11-19

- Rendered one permission line per `near.topics` grant on install and update cards ("Local network `local`: discover devices on the same network or nearby with end-to-end encrypted transfer"), reusing V0.2's translated copy across locales, and aligned the "Local network" system component name with V0.2.

## 0.2.15 — 2026-11-19

- Summarized record types signed under the user's identity on app pages, install cards, and "Approve and update" cards into plain-language V0.2 descriptions (`lib/perm.js` with existing translations), merging identical descriptions onto a single line with record types in small print and sorting sensitive items first with a "Sensitive" badge; aligned the "sensitive" count in the summary header with V0.2 (writing publicly under your name or reading who you met and where you went) instead of counting every signed record type as sensitive.

## 0.2.14 — 2026-11-19

- Auto-closed the coordinator `⋯` menu after clicking actions like "Delist" or "Remove from default install" (previously it stayed open while the layout shifted, causing a second click to land on the toggled item and undo it).
- Made shipped apps marked `default` in the catalog (Archive, Curate, Embassy, Events, Live, Plaza — matching V0.2's default roster) install by default in every city without signing records, unless turned off by a city coordinator. Previously, fresh cities without V0.2 imports had zero default apps and newcomers only saw Passport on their desk.
- Gave every Workshop view its own route: Installed at `/workshop/installed`, shipped apps at `/workshop/<short-name>` (with V0.2 `/kiln/<short-name>` redirecting there), other apps at `/workshop/app/<ID>`, and shipped system components at `/workshop/installed/<row-id>`. Views render from the shell route and push shell history on navigation: browser Back and the in-page "Workshop" link both return to the browse list at its previous scroll position (or open the browse list when entered directly), while unknown app URLs show "App not found in Workshop".
- Added a summary line at the top of the app page "Services" section following V0.2 ("Reads/writes n record types · m sensitive", plus "Stores n file types" when applicable), collapsing individual sign, read, write, and file lines underneath until expanded; city services (including optional ones) remain expanded, as do install and "Approve and update" cards.
- Added a space between permission verbs and code tokens (e.g., "Sign `arc/item`") and enabled line wrapping for long code tokens (such as MIME types) to prevent horizontal overflow on mobile.
- Grouped the ~30 shipped system components in Installed under a single collapsible "System components" row with a count badge, showing "Not running" on the summary row if any component is stopped; localized component names (reusing existing translations for Logs, Passport, Garden, Push, etc., and adding `pol-workshop` English/Chinese strings for the rest), falling back to monospace package names and monospace row IDs.
- Inserted a space between Latin/numeric-ending city names and adjacent words in Workshop titles and banners.
- Placed the coordinator `⋯` button after "Open", "Uninstall", and "Install" in the mobile app detail header.
- Removed the redundant "Description" section on app pages since listing records carry only a one-line summary already shown under the title, and displayed per-version release notes under "Version history".

## 0.2.13 — 2026-11-19

- Re-read listing records upon receiving `apps/carried` so apps carried over from a V0.2 upgrade are installed automatically.

## 0.2.12 — 2026-11-19

- Localized Workshop into the viewer's language across browse lists, app pages, install and "Approve and update" cards, Installed, and coordinator delist/default-install controls (previously hardcoded in Simplified Chinese). Reused V0.2 domains (`kiln`, `embassy`, `os`, etc.) and language packs where matching copy existed, and placed Workshop-specific strings with English translations in `pol-workshop`.
- Formatted relative timestamps with `fmt.ago` in the viewer's language ("5m ago", "yesterday", "3mo ago"), keeping "just now" under one minute, omitting timestamps for shipped apps (`at === 0`), and replacing week units with days ("14d ago").
- Used translated names from V0.2 language packs for shipped apps and localized descriptions that match V0.2 (Friends, Hackathon, Health Desk, Live), while keeping resident-published app copy verbatim.
- Kept stored category values canonical while localizing their display labels.
- Aligned several UI labels with V0.2: unified city delisting notices to "Delisted in this city", changed "Creator" to "Author", "Changelog" to "Version history", and split empty copy into "No apps yet" (when empty) vs. "Not found" (when filtered).
- Re-rendered pages automatically when switching languages or when language packs finish loading.

## 0.2.11 — 2026-11-19

- Added a primary "Open" button on detail pages of installed apps (matching V0.2 Workshop) so users can launch them without returning to the desk.

## 0.2.10 — 2026-11-19

- Fixed shipped apps (which have no signing timestamp) showing "693 months ago" (counted from the 1970 epoch) under "Updated": they now display "Shipped with pol" and omit timestamps in version history.
- Reset scroll position to the top when navigating from the browse list into an app page, fixing mobile navigation landing mid-page when tapping an app near the bottom of the list.

## 0.2.9 — 2026-11-19

- Listed file-storage permissions (`grants.files.write`) on install and "Approve and update" cards, which previously only listed signing and local data grants and appeared blank when an update requested file storage alone.

## 0.2.8 — 2026-11-19

- Added an "Approve and update" card on app pages when a new version requests additional permissions ("Version x requests additional permissions"), listing only newly added signing, data, file, and service grants above an "Approve and update" button, along with a top banner on the Installed tab ("New version" badge, "x requests new permissions and awaits your approval", "View" link) without auto-popping modals.
- Stopped blocking installation when city services listed under `inject.optional` (parsed from bundle code just like Push manifest inspection) are not loaded on the city: apps still install cleanly, install cards omit "Not loaded in this city", and the Services section labels them "Optional service".

## 0.2.7 — 2026-11-19

- Added `followAfterMs` configuration to read the market once in the background after boot so installed apps pick up publisher updates and new icons without waiting for someone to open Workshop; defaults to `0` (disabled).
- Stopped caching failed catalog fetches as empty catalogs so subsequent reads retry properly.

## 0.2.6 — 2026-11-19

- Rendered city-hosted image icons (`p-`) alongside their custom background color.

## 0.2.5 — 2026-11-18

- Automatically re-read and re-rendered on local changes to the current city's `app/*` and `city/*` records (written locally or synced from the host); fell back to locally stored listings instead of showing a full-page error when the host is unreachable.

## 0.2.4 — 2026-11-18

- Recognized `/workshop/app/<ID>` links from Push.
- Changed "Open" on shipped plugin detail pages to a direct link to the plugin's route instead of mutating `location.hash`.

## 0.2.3 — 2026-11-18

- Listed apps shipped with pol (bundles in the page catalog) directly in Workshop without requiring manual publishing first, attributing their author as "Shipped with pol" while still allowing cities to delist them by app ID; added the `catalog` config option.

## 0.2.2 — 2026-11-18

- Shown each plugin's display name, version, and row name under Installed's "Shipped with pol" section, linking to a detail page with its version, package, status, injected services, signable record types, and an "Open" link when it has a page.
- Added `about` metadata for Workshop itself.

## 0.2.1 — 2026-11-18

- Added a read-only "Shipped with pol" group under Installed listing kernel services and boot-group apps with the record types each can sign (cannot be disabled or uninstalled).

## 0.2.0 — 2026-11-18

- Removed the "Publish" button and listing form: publishing moved to Push (`@pol/app-push`, zumind 0133, 0135). Workshop now only reads `app/*` records and no longer signs `app/listing`.
- Hid author-withdrawn apps (`app/withdrawal`) from Workshop browse lists while keeping already-installed copies usable.
- Picked up locally written `app/*` records for the current city on the next render.
- Recognized `#/workshop/app/<ID>` so Push's "View in Workshop" opens the app's detail page directly.
- Prevented late async reads from triggering re-renders after plugin unload.

## 0.1.0 — 2026-11-18

- Initial standalone release of Workshop: browse list, app detail page, install confirmation, Installed tab, city switcher, and app listing following the `kiln-ui` mockup, with delisted apps disabled on installed devices.
