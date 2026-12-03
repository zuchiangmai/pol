# Clock

## 0.1.17 — 2026-11-26

- Extract browser measurement and export helpers into `src/client/measure.ts`, tightening `src/client/index.ts` to export only `inject` and `apply`.

## 0.1.16 — 2026-11-26

- Remove `.v02` legacy class dependencies from the clear-confirmation and export/copy portal sheets, replacing them with `@pol/ui-kit` `Button` and self-contained `.ck-*` styles.

## 0.1.15 — 2026-11-25

- Wire the top-left bar action into the shell `city.switcher` app switcher (retaining the back button as a shell-less fallback).

## 0.1.14 — 2026-11-24

- Resolve all Biome React rule suppressions (complete hook dependency arrays, replace array-index keys, and hoist nested components/hooks out of render functions) with no visual or behavioral changes.

## 0.1.13 — 2026-11-24

- Switch performance mark reads from `sibian:*` to `pol:*` (`pol:landing`, `pol:boot`, `pol:desk`, `pol:landed`, etc.); read visit count from `pol.visits` with fallback to V0.2 `sibian-os:visits` (zumind 0170).

## 0.1.12 — 2026-11-24

- Replace remaining `as unknown` casts in client `index`, `page`, and `perf` with explicit types and narrowing.

## 0.1.11 — 2026-11-24

- Import locale, dictionary, and permission strings from `@pol/locale`; no behavior change.

## 0.1.10 — 2026-11-22

- Switch UI plugin tests to `framed` from the new `@pol/page-testing` package (replacing `@pol/ui-layout/testing`) and add it to `devDependencies`; test-only change.

## 0.1.9 — 2026-11-22

- Declare direct dependencies `cordis` and `react` in `package.json` that were already used in code (previously pulled in transitively; installed packages unchanged).
- Temporarily exempt this package in `biome.json` from the 3 React lint rules automatically activated once `react` is listed in `package.json` (incomplete/extra effect dependencies and array-index keys, matching prior behavior), to be removed one by one as each violation is fixed.

## 0.1.8 — 2026-11-21

- Import `@pol/ui-kit/kiln.css` directly in the page for Workshop `.btn` and `.field` input styles (previously loaded globally on every page from `apps/web`'s `kiln.css`).

## 0.1.7 — 2026-11-21

- Declare package-owned record types (`src/types.ts`, zumind 0168).

## 0.1.6 — 2026-11-20

- Flatten the "Details" and "Data" collapsible sections into two open sections; add explicit `type="button"` to the Export and Clear buttons; import `Chevron` from `@pol/ui-kit/chevron` and `fmt`, `PAGE_VERSION` from `@pol/ui/helpers`.

## 0.1.5 — 2026-11-20

- Rewrite as a dual-sided dsh package: model (`src/log.ts`) and client UI plugin (`src/client/`, handling open logging, network probes, export, and clipboard copy inside `apply` using `Sheet` from the UI kit); port V0.2 `perf.js` measurements into `src/client/perf.ts`; remove the `definePage` data page and `clock/open` (P0b, zumind 0160).

## 0.1.4 — 2026-11-20

- Switch to `ctx.views` after Pol renamed its slot service to `views`. Bundles built against older Pol versions no longer run on newer Pol and require this release.

## 0.1.3 — 2026-11-19

- Restore the V0.2 Workshop description ("Logs startup timing and data transfer locally on this device") with translations across all locales, fixing the Simplified-Chinese-only string shown on Traditional Chinese and English pages.

## 0.1.2 — 2026-11-19

- Restore the V0.2 Clock UI on view-capable pages: startup duration and transfer size for each city open (recording the current session when Clock opens), on-demand network probe, JSON/CSV export, and log clearing. Page timing, network probes, and exports run on the view side while the app stores up to 400 entries locally in `ctx.data` under `clock/log`.
- Probe Pol endpoints during network tests: round-trip latency via `/.well-known/pol-city` and bulletin fetch via city `notice/post` records from `/.well-known/zu-recs`. Since Pol pages have no build number, "Version" reports the active locale.

## 0.1.1 — 2026-11-19

- Update the tile to use the V0.2 icon artwork and background color (referencing the icon name in manifest `icon`).

## 0.1.0

- Initial release: log each app open locally on the device and display counts for today, the past 7 days, all time, and daily totals over the past 14 days.
