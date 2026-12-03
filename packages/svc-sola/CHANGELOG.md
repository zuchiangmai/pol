# @pol/svc-sola

This package manages its own semver independently of other packages.

## 0.1.2 — 2026-11-26

- Test-only fix: "the job runs a round at once and then on its timer" previously slept a fixed 70 ms expecting a 20 ms timer to complete two rounds, flaking under heavy CPU load (failing 2 out of 3 runs on a 10-core machine at ~188 load on 2026-11-26 and blocking the `deploy/zuchiangmai.com/deploy.sh` gate). Wait until the second round actually completes (up to 10 s) before stopping, while still verifying no further rounds fire after stop.

## 0.1.1 — 2026-11-24

- Replace 6 inline `need()` role checks inside handlers with a declarative `provider(..., wards)` permission table.

## 0.1.0 — 2026-11-24

- Extract standalone host service package `@pol/svc-sola` from `@pol/host`, keeping row id `sola` and the `ctx.svc` service name unchanged.
