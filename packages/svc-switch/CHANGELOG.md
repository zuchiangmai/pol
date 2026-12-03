# @pol/svc-switch

This package manages its own semver independently of other packages.

## 0.1.0 — 2026-11-27

- Initial release of host service package `@pol/svc-switch` (row id `switch`, service name `switch`, zumind 0182): operators declare which host rows are delegated to city toggling along with their defaults in `offer` (`{ "offer": { "social": false, "ai": true } }`), failing at row load time if `offer` references a nonexistent row, a required core host row, or `switch` itself. Coordinators inspect offered rows and their live state via `switch/list` and toggle a row via `switch/set { id, on }`, causing the city to sign a `pol/svc` record (keyed by row id with `{ on, by }`) that starts or stops the target row immediately without restarting the host; startup and incoming `pol/svc` records apply the latest state or fall back to the configured default when none exists, while non-offered rows report `fixed` per the host profile. Access is restricted to coordinators (`zu-svc` lists it only for coordinators, enforced by both declarative wards and handler checks). Turning a row off unmounts its plugin without deleting on-disk keys, credentials, or scheduled jobs; if a signed toggle cannot be applied immediately, the call returns `busy` with details while keeping the signed record so the row converges on the next restart or record replay.
