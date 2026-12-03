# @pol/svc-stt

This package manages its own semver independently of other packages.

## 0.1.1 — 2026-11-24

- Declare explicit call-level permission wards via `keyWards(is)` for `state` and `key` RPC calls.

## 0.1.0 — 2026-11-24

- Extract standalone host service package `@pol/svc-stt` from `@pol/host`, keeping row id `stt` and the `ctx.svc` service name unchanged.
