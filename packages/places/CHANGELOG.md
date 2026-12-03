# @pol/places

This package manages its own semver independently of other packages.

## 0.1.3 — 2026-11-26

- Add primary-city sync `anchor` configuration and `setAnchor(did)`: route unaddressed personal portable records (`me/box` slot) consistently to the account's anchor city host on both reads and writes, keep the anchor city's background sync group online while browsing other cities to eliminate split-brain reads/writes across city switches, and protect `anchor` in `remove(did)` while notifying `ctx.pod` when leaving a city.

## 0.1.2 — 2026-11-24

- Skip `localStorage` persistence when `key` is an empty string (signed-out guest view) so signing out returns cleanly to a fresh guest state.

## 0.1.1 — 2026-11-24

- Remove unused imports to clear Biome warnings.

## 0.1.0 — 2026-11-24

- New package (decision 0171): extract multi-city `PlacesService` (`ctx.places`, keeping row id `places`) from `@pol/device`, installed by default via `@pol/bundle-device` with no behavior change, plus tests verifying local city record reads, writes, and sync continue working when `places` is disabled or unmounted.
