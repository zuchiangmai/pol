# @pol/near

This package manages its own semver independently of other packages.

## 0.1.1 — 2026-11-24

- Replace `as unknown` casts in signaling SDP parsing and peer card validation with type guards and `isValueMap`.

## 0.1.0 — 2026-11-24

- New package (decision 0171): extract both the device side (`@pol/near/device`, `ctx.near`) and host side (`@pol/near/host`) of local-network peer transfer (`near`) from the kernel into a single dual-sided plugin package, keeping row IDs, default config, and behavior unchanged.
