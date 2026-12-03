# Bulletin

## 0.1.20 — 2026-11-26

- Remove dependency on `defineApp` and `defineClient`: use `projections.register(bulletinUnit)`, `derive`, `keepFields`, `localReady`, and `refusal` directly in the model layer, and native dsh `ctx.slots.register` in the UI layer.

## 0.1.19 — 2026-11-26

- Migrate the model layer and UI plugin to the standard `defineApp` and `defineClient` helpers as the repository-wide reference template; extract record schemas into `src/records.ts` (`./records`) and tighten the `src/index.ts` export allowlist.

## 0.1.18 — 2026-11-24

- Wire the top bar into the shell factory slots `city.bar` and `city.line` (with a `PageBar` fallback), remove the custom back-to-home button and city name badge, and update screen snapshots accordingly.

## 0.1.17 — 2026-11-24

- Migrate `board.ts` to `ctx.projections.register(bulletinUnit)` + `derive([slice, slice.status, ctx.city.source, day])` as the unified projection-path reference; remove manual `store.watch`, re-entrancy locks, and manual post-action `load()` calls, and add `checkUnit` order-independence tests.

## 0.1.16 — 2026-11-24

- Import locale, dictionary, and permission strings from `@pol/locale`; no behavior change.

## 0.1.15 — 2026-11-22

- Switch UI plugin tests to `framed` from the new `@pol/page-testing` package (replacing `@pol/ui-layout/testing`) and add it to `devDependencies`; test-only change.

## 0.1.14 — 2026-11-22

- Declare direct dependencies `cordis` and `react` in `package.json` that were already used in code (previously pulled in transitively; installed packages unchanged).

## 0.1.13 — 2026-11-22

- Throttle consecutive reloads by 200 ms (via clock `pause`) when city records arrive in batches and change again mid-read, keeping the page responsive to clicks.

## 0.1.12 — 2026-11-21

- Update screen snapshots to match the new city indicator style: "Unsent" and "Sending" labels on records are now prefixed with the city signpost icon (`Unsent` from `@pol/ui-kit`).

## 0.1.11 — 2026-11-21

- Declare package-owned record types (`src/types.ts`, zumind 0168).

## 0.1.10 — 2026-11-20

- Stop labeling notices carried over from V0.2 as "Legacy" (zumind 0165).

## 0.1.9 — 2026-11-20

- Import `Chevron` from `@pol/ui-kit/chevron` and `fmt`, `withSaid` from `@pol/ui/helpers`; keep comments focused solely on Bulletin's own behavior without V0.2 comparisons.

## 0.1.8 — 2026-11-20

- Rewrite as a dual-sided dsh package: model (`src/board.ts`, source plus actions, reading exclusively from local storage on reload) and client UI plugin (`src/client/`, registered into `main`) rendering screens verbatim to the V0.2 view; remove the `definePage` data page (P0b, zumind 0160).

## 0.1.7 — 2026-11-20

- Switch to `ctx.views` after Pol renamed its slot service to `views`. Bundles built against older Pol versions no longer run on newer Pol and require this release.

## 0.1.6 — 2026-11-20

- Narrow V0.2 carryover queries to notice and event record types (`v02-notice/post`, `v02-ev/*`, zumind 0159) instead of fetching profiles and recording transcripts as well.

## 0.1.5 — 2026-11-20

- Include each event's time zone in today's events on Bulletin.

## 0.1.4 — 2026-11-19

- Restore the V0.2 Workshop description ("City notices, resident count, and today's activity") with translations across all locales, fixing the Simplified-Chinese-only string shown on Traditional Chinese and English pages.

## 0.1.3 — 2026-11-19

- Keep notices previously displayed in V0.2 (`v02/as` records signed by the city on behalf of coordinators who have not upgraded yet), labeled "Legacy" without a retract action, until superseded once the coordinator upgrades and re-signs them.

## 0.1.2 — 2026-11-19

- Restore the V0.2 Bulletin UI: three top counters (residents, joined today, notices today) and today's events above notice cards; coordinators get a compose box and a confirmation prompt before retracting. Rendering uses the view shipped with Pol (`packages/ui`), while the app handles records: `board.ts` loads the city, notices, and today's summary into memory and passes them via `ctx.slots.show`.
- Make notice titles optional (the V0.2 board only had body text); existing notices with a title render it on a line above the body.
- Preserve the fallback data page in environments that do not render views (test harnesses, alternative shells).

## 0.1.1 — 2026-11-19

- Update the tile artwork to the V0.2 illustration: notice board in front of the hero statue on a dark green background.
- Show "Unsent" or "Sending" next to the timestamp on self-authored notices not yet delivered to the city.

## 0.1.0

- Initial release: coordinators compose, pin, and retract notices; everyone can read. Only notices signed by active coordinators are shown.
