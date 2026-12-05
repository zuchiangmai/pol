# Plugin Development Guide

Canonical reference app: `market/bulletin/` (dual-surface object layer + dsh React UI). For UI rules see [docs/frontend-standards.md](frontend-standards.md).

## Core Invariants

1. **Local-first & dead-host readiness**: Devices hold authoritative state. Startup may fire at most one non-blocking `void ctx.city.refresh().catch(() => undefined)`. Never await host sync (`<unit>.settled()`); use `await localReady(slice)` when an action needs the local fold. Every model source must reach `loaded: true` and accept local writes (`pending: true`) even when `offline: true, hangHost: true` (verified by `node scripts/check-market.ts <name>`).
2. **Pure order-invariant `Unit<S, V>` folds**: Fold records per `(by, type, key)` path using `latest(state, record, ..., draft)` and `retractPath` so arrival order and retractions converge identically. Return the exact input `state` reference on unrelated records. Export every unit and verify it with `checkUnit(unit, records, unrelated)` in `test/`.
3. **Stable derived snapshots**: Compute model sources synchronously with `deriveKept(empty, deps, compute)` (or `keepFields` / `keepSame` / `sameData` from `@pol/app-kit`) so unchanged fields keep reference equality.
4. **Authority on both read and write**:
   - Filter records inside projections/derivations against current `view.holders` / `view.residents` so forged or unauthorized records never surface.
   - Check active role inside write actions and throw `refusal("...")` for unauthorized callers.
   - **Never pre-block `me === ""` / `me === undefined`** before writing to `ctx.store`: let the write hit `ctx.store` so `store/no-identity` triggers on-demand sign-in before rejecting with `auth`.
5. **Dual-surface vs third-party wiring**:
   - `pol`-shipped apps: `src/types.ts` (`declareTypes`), `src/records.ts` (`record` + `s.object`), `src/units.ts` (`Unit`), `src/model.ts` (types + `Context["model.<name>"]`), `src/index.ts` (exports only `name`, `inject`, `grants`, `types`, `Config`, `apply` + `export type`, calls `ctx.provide("model.<name>", model)`), `src/client/` (dsh UI plugin). Register both `"@pol-market/<name>"` and `"@pol-market/<name>/client"` in `packages/bundle-page/src/modules.ts` and sync `docs/feature-map.json` (`node scripts/check-features.ts --write`).
   - Third-party apps: single bundle using `definePage` from `@pol/app-kit/tree`.
6. **Optional host services only**: Declare any `svc.*` under `inject.optional` and access via `ctx.get("svc.<name>")` so the app works offline or with the service disabled.
7. **Zero ambient globals in `src/`**: Use `ctx.clock.now()`, `ctx.clock.pause`, `ctx.random`, and `newKey`—never `Date.now`, `Math.random`, `fetch`, `setTimeout`, `crypto`, `localStorage`, or `document`.
8. **Testing**: Cover `checkUnit`, read/write authority (including forged records and signed-out `me: ""`), offline/dead-host readiness (`offline: true, hangHost: true`), and clean fiber unmount (`test/client.test.tsx`).
