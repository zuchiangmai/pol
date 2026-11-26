---
name: pol-plugin
description: Build, migrate, or review a pol workshop app or client plugin following local-first projection and DeepSeek Harness rules. Use when asked to create a new plugin/app, refactor an existing market/* or app-* plugin, or fix plugin architecture/offline issues (写插件、新增工坊应用、迁移应用模型).
---

# Build or review a `pol` plugin (`pol-plugin`)

Follow [docs/插件开发指南.md](../../../docs/插件开发指南.md), [docs/前端质量标准.md](../../../docs/前端质量标准.md), and [ARCHITECTURE.md](../../../ARCHITECTURE.md) as the authoritative specification.

## 1. Architecture checklist before writing code

1. **Zero host code by default**: Business apps run entirely on the device (`market/<name>/src/` inside an SES compartment + `src/client/` on the page tree). Never add a host `svc-*` plugin unless hiding third-party API secrets, proxying cross-origin fetches, or coordinating unique city handles—and always inject `svc.*` under `inject.optional`.
2. **One data path**:
   - Shipped `pol` apps: declare pure order-invariant `Unit<S, V>` in `src/units.ts`, wire the object layer with `defineApp` from `@pol/app-kit`, and wire standard `main` pages with `defineClient` from `@pol/ui/helpers`.
   - Resident data-tree apps: use projection-driven `definePage({ state, units, render })` from `@pol/app-kit/tree` (never imperative reload loops).
3. **Never block initial readiness on the network**: `derive(slices, env)` is synchronous and pure. Every source must become ready purely from local IndexedDB/memory records even when all host services (`svc.*`, `garden`, `city.refresh`) hang forever.
4. **Judge authority on read and inside write actions**: Filter records by `city.holders` / `city.residents` inside projections/derivations, and validate permissions inside each write action before `RecordType.put` / `remove`.
5. **Strict entry export whitelist**:
   - `market/<name>/src/index.ts` may only export runtime values from `{ name, inject, grants, types, Config, apply }` (plus `export type`). Keep `RecordType` schemas in `src/records.ts`.
   - `src/client/index.ts` may only export runtime values from `{ name, inject, Config, apply }` (plus `export type`).

## 2. Required tests for every plugin

1. **`checkUnit` order-invariance**: Every exported `Unit` in `src/` MUST be tested with `checkUnit(unit, records, unrelated)` in `test/` (`check:explicit` fails if any exported unit lacks `checkUnit`).
2. **Offline & unauthorized signer tests**: Verify writes succeed while `device.online(false)` (`pending: true`), and records signed by an unprivileged DID are ignored.
3. **Client mount & clean unmount**: Verify mounting registers into `slots` and disposing the app/client fiber removes all registrations.

## 3. Fast verification loop

```sh
node scripts/check-deps.ts --write
npx vitest run market/<name>/
node scripts/check-market.ts <name>
npm run check:explicit && npm run check:ui
```

Before opening a PR, bump the patch version (`0.x.Y`) in every touched package's `package.json`, add a top entry to its `CHANGELOG.md`, and run full `npm run verify`.
