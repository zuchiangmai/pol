# @pol/landing

This package manages its own semver independently of other packages.

## 0.1.9 — 2026-11-27

- Align with `@pol/locale` so first-time visitors who have not chosen a language see English by default (per product direction on 2026-11-27: English as primary product language and default UI language) instead of matching browser locale; browser locale is consulted only when `pol.langs` is an empty array ("Follow browser"), while legacy V0.2 `sibian-os:lang` set to `zh` still resolves to Chinese. Explicit language selections work as before.
- Bundle the 8 English boot strings (`BOOT_DICTS`, verified by tests to match the English locale dictionary verbatim) inside the landing script so first-time visits with no cached translations render the landing copy, document title, and home-screen name in English from frame one instead of flashing Chinese, and fall back along the locale chain to English when the selected locale is not cached in the landing layer.

## 0.1.8 — 2026-11-26

- Remove `watchEntryScripts`: it listened for `error` events on entry scripts to trigger a one-time reload, but in production builds the landing script shares the same module graph as the entry point and never executes if an entry chunk fails to load. Move that guard into the inline page script (`apps/web/index.html`, `@pol/web` 0.6.101) sharing the `pol.boot-retry` marker; keep the post-boot failure reload guard (`createRetryGuard`) unchanged.

## 0.1.7 — 2026-11-26

- Leave `document.title` untouched during landing when the host has already populated the page `<head>` from the city card (`<meta property="og:site_name">` is present with the city name, `@pol/city-head`, zumind 0173), preserving the city name from the very first byte while still setting `apple-mobile-web-app-title` to the app name; read this via `siteNameOf(doc)` in `l10n.ts`.
- When `<head>` was not pre-populated (host unreachable, nginx static fallback, or local dev), set `document.title` to the app name as before, but on `pol:l10n` only overwrite the title if it still matches the string previously written by landing so titles already set by the layout (city name or "This City") are never clobbered. Instances that never wrote a title (such as city-switching `flyLanding`) also leave `document.title` untouched on `pol:l10n`.

## 0.1.6 — 2026-11-26

- Skip the landing animation and render a solid theme backdrop immediately on `/join` and `/visit` invite/visit deep links as well as `/upgrade`, including city-prefixed URLs (`/<city>/join/…`): `routeSegment` strips any leading city prefix (`did:…` or dotted handle) before reading the route segment.
- Shorten the first daily visit to `/`: minimum dwell `1600ms → 650ms` and settle duration `1100 + 300 × height → 620 + 180 × height` ms, keeping the descent animation and landing ripple intact; repeat visits on the same day keep their existing timing.

## 0.1.5 — 2026-11-25

- Update the backdrop color when opening Health to match the new icon red #EE6656.

## 0.1.4 — 2026-11-25

- Cap landing canvas DPR at `1.5`, shorten same-day revisit `minShow` and settle durations, and enable `pointer-events: none` the instant the underlying page signals readiness (`data-pol-ready`) so the first click reaches home-screen controls directly.

## 0.1.3 — 2026-11-25

- Add the `/podcast` direct route to the app backdrop color table in `palette.ts`.

## 0.1.2 — 2026-11-25

- Add the `/spaces` and `/post` direct routes to the app backdrop color table in `palette.ts`.

## 0.1.1 — 2026-11-25

- Route all non-home direct app paths and `/app/<ID>/…` deep links through a zero-dwell silent theme-color backdrop (skipping the bamboo-dragonfly descent animation), and preserve the standalone manifest home-screen title when `/health` is active.

## 0.1.0 — 2026-11-24

- New package: extract the landing descent animation from `apps/web/src/landing.ts` and rewrite it to standard as Pol's standalone framework-free boot layer (zumind 0170).
- Preserve the full visual and interactive experience: bamboo-dragonfly descent, progressive illumination of the twelve altars and city window lights, landing ripple and fade-out, sky palette switching by local time of day and dark mode, app backdrop colors and `/@name` paper-toned first frame, slow-network hint, yield-on-failure, 1-second frame-starvation timer fallback, `prefers-reduced-motion` static mode, and graceful exit in environments without 2D canvas.
- Remove V0.2 remnants: drop dead account-creation page code, V0.2 doorway and `/visit/` city-detection logic, `globalThis.sibianFly`, and `__sibianLanding`; update the app backdrop palette to Pol's own apps and shell routes; migrate storage keys and event names to `pol.*` / `pol:*` with a one-time fallback read from legacy `sibian-os:*` keys on startup to preserve existing language and visit history.
- Read the compact translation cache from `pol.l10n-os` (matching `@pol/locale`) and rename performance marks to `pol:landing` and `pol:landed`.
- Add `README.md` (entry points, storage keys and events, and why handwritten DOM lives in `packages/landing` rather than `packages/client`) and `test/landing.test.ts` (legacy key fallback, dictionary parity, sky colors, backdrop palette, and visit counter).
