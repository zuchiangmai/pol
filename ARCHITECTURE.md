# Architecture

`pol` splits into three Cordis plugin trees over one shared Zu record protocol:

1. **Host tree (`packages/host`, `packages/svc-*`)**: stateless relay, record sync, DID directory, and optional city services (`svc.*`). New business apps add no host code unless they hold third-party API secrets, proxy cross-origin fetches, or coordinate city-wide handles. City services count use through `ctx.quota` (`@pol/host/quota`: one ledger per city, coordinators' limits and grants).
2. **Device tree (`packages/device`, `packages/apps`, `packages/app-*`, `market/*/src/`)**: authoritative local-first replica holding the signed record store (`ctx.store`), city governance fold (`ctx.city`), clock (`ctx.clock`), and pure projection engine (`ctx.projections`).
3. **Page UI tree (`packages/ui`, `packages/client/ui-*`, `market/*/src/client/`)**: DeepSeek Harness (dsh) React slot renderer mounting props-only views fed by `model.<name>` services.

## Package Kinds & Boundaries

Every workspace package (except boot carriers under `apps/`) belongs to one of five acyclic kinds in `scripts/check-deps.ts` (`base` -> `kit` -> `framework` -> `domain` -> `compose`).

- `apps/` (`cli`, `web`): thin profile boot carriers with zero domain logic.
- `packages/boot`: `PolLoader` (plain-JSON configs only; JS expressions are disabled in `vendor/cordis-loader` V2) and Worker sandbox evaluator.
- `packages/contract`: shared protocol, service (`packages/contract/src/svc/`), and `AppContext` contracts.
- `packages/app-kit`: record schemas (`record`, `s`), projection helpers (`Unit`, `latest`, `deriveKept`, `localReady`, `checkUnit`), shared cross-app record kinds (`@pol/app-kit/kinds`), third-party `definePage` (`@pol/app-kit/tree`), and the `start()` test harness.
- `market/*`: workshop apps (`@pol-market/<name>`). Domain packages never import runtime code from each other (`import type` only); cross-app collaboration uses shared signed records.

## Extension Seams

- **Single projection path**: `ctx.store` -> `ctx.projections.register(unit)` -> `deriveKept(...)` -> `ctx.provide("model.<name>", model)` -> dsh slot UI.
- **Registration as an effect**: register every contribution via `ctx.effect()` or `ctx.on()` so fiber disposal removes it cleanly.
- **Explicit state ownership**: attach mutable state to service/plugin instances or `defineStore` stores—never module-level mutable singletons or `globalThis`.
- **Two delivery tiers**: `pol`-shipped apps register both `@pol-market/<name>` and `@pol-market/<name>/client` in `packages/bundle-page/src/modules.ts`; third-party apps run object-layer-only in Worker sandboxes via `definePage` and `appSurface`/`grantOf`.
- **Fail fast on bad config**: validate deployment config at load time; protocol constants and security rules stay hardcoded.
