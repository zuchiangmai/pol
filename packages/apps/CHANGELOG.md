# @pol/apps

This package manages its own semver independently of other packages.

## 0.1.9 — 2026-11-26

- Pre-cache enabled Workshop app bundles for the current user (including city default apps visible to the current identity) in the background during post-first-paint idle time (`/market/<name>.js` keyed by `listing` CID in `pol-app-code-v1`) along with their client UI chunks (`@pol-market/<name>/client`), with concurrency capped at `2`, offline skipping, and triggers wired into `follow` pruning and `setEnabled` so every visible home-screen tile opens 100% offline without pre-fetching disabled or role-restricted apps.

## 0.1.8 — 2026-11-26

- Test-only fix: `roster.test.ts` scanned bytes sent to the host for plaintext substrings including the three-letter word `"llm"`, which collided with base32-encoded hashes roughly 1 in 1,000 runs. Rename the fixture service to `"aide/llm"` and switch both assertions to `unreadable`, which enforces a minimum target length of 8 characters while still failing immediately if sealing is removed.

## 0.1.7 — 2026-11-25

- Persist app bundles by `listing` CID in browser `Cache Storage` (`pol-app-code-v1`) and silently pre-populate installed apps during idle time so opening an app incurs zero network wait and works offline or across host restarts; fix `ensureMounted` leaving a dead row after a transient initial fetch failure (such as `502` or offline) that permanently wedged subsequent clicks on "Unable to open" (automatically unmounting dead rows and remounting on retry or `link/state` recovery); guard `localStorage` writes against quota overflow.

## 0.1.6 — 2026-11-25

- Activate precompiled catalog apps on demand in browser sessions: fetch zero `.js` bundles and preload zero client stylesheets on the home screen (`/`), return precompiled declared types immediately from `types()`, mount target apps and slot companion apps (`fills`) automatically on route entry or `activate`, defer warming to `hasTile` model layers only when signed in on the home screen, support `warm` / `warmByName` prefetching on hover/focus, and slim existing `localStorage` rosters down to `codeUrl` references.

## 0.1.5 — 2026-11-25

- Stop home-screen tile jumping during sync (decision 0172): replace upgraded apps, reloaded default apps, and newly adopted remote consents in place rather than moving them to the end of the roster; only newly installed apps append to the end or take their reserved slot in the user's saved arrangement.
- Coalesce roster updates within a `follow`, `applyDefaults`, or `adopt` pass into a single `apps/changed` event: wait for the last concurrent pass to finish before emitting, while still emitting an intermediate update if a pass exceeds 800 ms. Direct local user actions continue to emit immediately.
- Record the user's home-screen tile order (`Arranged`: ordered app IDs and timestamp) in the roster: snapshot the current order on every local user choice, expose `arrange(order)` for future drag-and-drop reordering, and adopt newer arrangements from other devices in `adopt`. `roster.ts` seals the arrangement alongside app choices inside the same encrypted box record (`desk`, scoped by city DID) using last-write-wins for the whole arrangement.

## 0.1.4 — 2026-11-25

- Align `test/retire.test.ts` with the republished `market/podcast` catalog entry: assert retirement only for `hack` and `aide` while keeping `podcast` in the catalog.

## 0.1.3 — 2026-11-25

- Add the `types()` runtime record-type registry to `AppsService` (decision 0168), merging `POL_TYPES` with `types` declarations exported by loaded Workshop app bundles and removing them automatically on unmount.

## 0.1.2 — 2026-11-24

- Keep `AppsService` purely in memory without reading or writing `localStorage` when `key` is empty (signed-out guest view) so signing out always shows a clean set of city default apps; pin `roster` to the first unlocked account `did` to prevent cross-account choice bleed before multi-account switching completes.

## 0.1.1 — 2026-11-24

- Build `ValueMap` explicitly when writing roster records instead of casting via `as unknown`.

## 0.1.0 — 2026-11-24

- New package (decision 0171): extract `AppsService` (`ctx.apps`, keeping row id `apps`), `roster` (keeping row id `roster`), and permission coverage helper `covers` from `@pol/device` into `@pol/apps`, installed by default via `@pol/bundle-device` with no behavior change.
