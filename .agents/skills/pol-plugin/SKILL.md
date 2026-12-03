---
name: pol-plugin
description: Build, migrate, or review a pol workshop app or client plugin following local-first projection and DeepSeek Harness rules. Use when asked to create a new plugin/app, refactor an existing market/* or app-* plugin, or fix plugin architecture/offline issues.
---

# Build or review a `pol` plugin (`pol-plugin`)

Follow [docs/plugin-guide.md](../../../docs/plugin-guide.md), [docs/frontend-standards.md](../../../docs/frontend-standards.md), and [ARCHITECTURE.md](../../../ARCHITECTURE.md) as the authoritative specification.

## 1. Architecture checklist before writing code

1. **Zero host code by default**: Business apps run on the device (`market/<name>/src/` behind the app facade + `src/client/` on the page tree). Add a host `svc-*` plugin only to hold third-party API secrets, proxy cross-origin fetches, or coordinate city-wide handles—and always inject `svc.*` under `inject.optional`.
2. **One projection data path**:
   - Shipped `pol` apps: declare pure order-invariant `Unit<S, V>` in `src/units.ts`, register with `ctx.projections.register(unit)`, derive snapshots synchronously with `deriveKept(...)` / `derive(...)`, expose `{ sources, ...actions }` via `ctx.provide("model.<name>", model)`, and register both `@pol-market/<name>` and `@pol-market/<name>/client` in `packages/bundle-page/src/modules.ts` with dsh `ctx.slots.inject("main", () => ctx.slots.register(...))` + `withSaid` (reference: `market/bulletin`, `market/clock`).
   - Third-party single-bundle apps (`publisher !== "pol"`): use projection-driven `definePage(ctx, { state, units, render })` from `@pol/app-kit/tree`.
3. **Never block readiness or actions on host sync**: Never call `<unit>.settled()` in `market/*/src/` (`check:explicit` `no-market-settled` blocks it because `settled()` awaits host `initialSync`). Use `await localReady(slice)` when an action needs local fold completion. Every source must reach its ready state while `city.refresh`, `garden`, `svc.*`, and `initialSync` hang forever (`hangHost: true`).
4. **Judge authority on read and inside write actions**: Filter records by `city.holders` / `city.residents` inside projections/derivations, check office inside write actions (`throw refusal("...")`), and never pre-block `me === ""` before `store.write` / `RecordType.put` so `store/no-identity` triggers login on demand.
5. **Strict entry export whitelist**:
   - `market/<name>/src/index.ts` exports runtime values only from `{ name, inject, grants, types, Config, apply }` (plus `export type`). Keep `RecordType` schemas in `src/records.ts`.
   - `src/client/index.ts` exports runtime values only from `{ name, inject, Config, apply }` (plus `export type`).
6. **Instant-Shell & Progressive UI/UX**:
   - Paint `city.bar`, `city.line`, and real navigation/header/tab chrome unconditionally on frame 1 with identical geometry across `loaded: false -> true` (`CLS < 0.01`).
   - Place slot-local `<SectionSkeleton variant="rows" | "cards" | "gallery" | "reader" />` (`@pol/ui-kit/page-state`, `100 ms` delay) inside unhydrated content panes—including settings sub-panels. Never `return null` from a page component or replace outer chrome with `<PageSkeleton />` (`check:ui`: `no-blank-page-gate`).
   - Keep role-gated workbenches in a safe read-only shell (no write buttons) while `!cityReady`, switching to `<EmptyState>` only after roles settle and deny access.
   - Never use `React.lazy` or `<Suspense>` in `src/client/` (`check:ui`: `no-client-lazy-suspense`). Register synchronous dsh slot components (or swap `ctx.slots.register` after background `import()`).

## 2. Required tests for every plugin

1. **`checkUnit` order-invariance**: Every exported or registered `Unit` in `src/` MUST be passed to `checkUnit(unit, records, unrelated)` in `test/` (`check:explicit` `unit-tested`).
2. **Offline, dead-host, & unauthorized signer tests**: Verify writes succeed with `offline: true` / `hangHost: true` (`pending: true`, never hanging on host sync) and records signed by an unprivileged DID are ignored.
3. **Client mount & clean unmount**: Verify mounting registers into `slots` and disposing the fiber clears all active units, views, and slot registrations.

## 3. Fast verification loop

```sh
node scripts/check-deps.ts --write
npx vitest run market/<name>/
node scripts/check-market.ts <name>
npm run check:explicit && npm run check:ui
```

Before opening a PR, run full `npm run verify`. Leave every package's `version` and `CHANGELOG.md` untouched: the repo owner updates them when cutting a release.
