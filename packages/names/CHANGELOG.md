# @pol/names

This package follows independent semver versioning.

## 0.1.3 — 2026-11-24

- Remove `readV02` calls so both the `readCardbook` fallback path and `namesUnit` share the pure `foldCardbook` function (backed by `v02FromHeld`).

## 0.1.2 — 2026-11-24

- Add pure projection unit `namesUnit` to fold profile cards and legacy links directly, replacing the transitional `sliceUnit` and adding `checkUnit` order-independence tests.

## 0.1.1 — 2026-11-24

- Drive name table refreshes via `ctx.projections.register`, removing direct `store.watch` subscriptions.

## 0.1.0 — 2026-11-24

- Initial package (zumind 0171): extract `NameService` (`ctx.names`, row id `names`) out of `@pol/device` as a default-installed plugin in `@pol/bundle-device` with no behavioral changes.
