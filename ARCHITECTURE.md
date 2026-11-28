# Pol architecture

Read this map before changing `packages/` or `market/`. `pol` runs the Zu v0.3 protocol on two Cordis plugin trees: a Node.js host and a browser device.

## System shape

```text
Browser (device tree)                          Node.js (host tree)
React components (props only)                  HTTP router (ctx.http)
        ▲                                              │
        │ selector hooks (use<Name>)                   ├── /.well-known/zu-recs   (ctx.records)
@pol/ui renderer + dsh slot registry                   ├── /.well-known/zu-diff   (ctx.sync)
        ▲                                              ├── /.well-known/zu-live   (ctx.sync)
        │ Source<T> via ctx.views (model.<app>)        ├── /.well-known/zu-blob   (ctx.blobs)
Projection units + derive() (ctx.projections)          └── /.well-known/zu-svc    (ctx.svc)
        ▲                                                      │
        │ store/batch (one listener)                    Unified host.sqlite + blobs/
Local store (ctx.store, OPFS SQLite) ◀─ ctx.link ─▶ Host sync & verify (Ed25519 + DRISL)
```

- **Local-first.** The device holds the person's keys and primary record store. The host syncs, relays, and indexes public records. Device boot never waits on the network (`apps/cli/test/offline.test.ts`).
- **One truth.** Signed Zu records (`header` + DRISL `body`, addressed by CID) hold all durable state. Every view is a pure fold over records (`view = f(records)`).
- **One bridge.** The device talks to the host only through `ctx.link` over `/.well-known/zu-*`. Host services listed on `zu-svc` (re-read on a city `pol/svc` record) show up on the device as `ctx["svc.<name>"]`.
- **No special kernel.** Both trees load every part—kernel rows included—through Cordis plugins and layered config patches.

## Data path

```text
Signed records (ctx.store)
  ▼ store/batch
Projection registry (ctx.projections.register(unit))
  ▼ + ctx.city.source, ctx.clock.day
derive([sources], compute)
  ▼
Model door (ctx.views.show(name, { sources, actions }))
  ▼ provides service `model.<name>`
Interface plugin (src/client/ → ctx.slots.register)
  ▼ binds sources to `use<Name>(pick)`
React components (props only, no subscriptions)
```

- **Framework drives; domain computes.** Domain plugins supply record schemas, pure fold units (`Unit<S, V>`), write-only actions, and React components; never `store.watch`.
- **Order-invariant, path-retractable folding.** Units fold per `(by, type, key)` path with `latest()` and retract edited/removed paths via `retractPath` (`keyedUnit`), verified with `checkUnit(...)`. A fold is one batch under a `FoldDraft` (tables copied once); bursts coalesce per `settleMs`.
- **Write-only actions.** Actions check authority, call `store.write` or `store.remove`, and stop; `store/batch` drives units.
- **Per-unit error bounds.** A throwing unit sets only its own `source.status.error`.
- **Glitch-free topological turns.** `batch()` coalesces synchronous cell writes (`store/batch`, `keys/loaded`, projection `(value, status)` commits); `derive()` evaluates at most once per turn in topological level order, skips work when inputs match (`Object.is`), and preserves equal output references.

## Package kinds and import rules

`scripts/check-deps.ts` assigns every workspace package one of five kinds and checks every `src/` import:

| Kind | Packages | May import code from | May import types from |
|---|---|---|---|
| `base` | `@pol/zu`, `@pol/boot`, `@pol/contract` | `base` | `base` |
| `kit` | `@pol/app-kit`, `@pol/health-kit`, `@pol/landing`, `@pol/locale`, `@pol/qr`, `@pol/svc-kit`, `@pol/ui-kit`, `@pol/ui` | `base`, `kit` | `base`, `kit` |
| `framework` | `@pol/device`, `@pol/host`, `@pol/apps`, `@pol/places`, `@pol/pod`, `@pol/views`, `@pol/ui-layout`, `@pol/ui-theme`, `@pol/ui-tree` | `base`, `kit` | `base`, `kit`, `framework` |
| `domain` | `app-*`, `svc-*`, `ui-city`, `ui-desk`, `ui-identity`, `ui-notes`, `garden`, `names`, `near`, `upgrade`, `city-head`, `city-index`, `devdir`, `@pol-market/*` | `base`, `kit` | `base`, `kit`, `framework`, `domain` |
| `compose` | `bundle-*`, `page-testing`, `@pol/cli`, `@pol/web` | any | any |

- No package imports another back (zero cycles).
- Plugins never import another plugin's runtime code. Behavior crosses packages via injected `ctx` services, UI via slots, and data via signed records.
- `base` and `kit` never import plugins—not even types.

## Boot, bundles, and profiles

Every process boots through one profile runner (`npm run check:entrypoints` blocks others):

| Profile | Bundles (layered in order) | Used by |
|---|---|---|
| `host` | `pol-base`, `pol-host` | Production city host (`pol --profile host`) |
| `dev` | `pol-base`, `pol-host`, `pol-dev` | Local directory + host (`npm run dev`) |
| `device` | `pol-base`, `pol-device` | CLI and headless kernel tests |
| `page` | `pol-base`, `pol-device`, `pol-page` | Browser app (`apps/web/src/main.ts`) |
| `health` | `pol-base`, `pol-health-page` | Standalone `/health` profile without device kernel or SES |

- Config layers stack in order: profile bundles → city patch → person patch → `--patch`. Later patches match rows by `id` and replace `config` or toggle `disabled`.
- Configs stay plain JSON objects (`vendor/cordis-loader` strips JS eval). Print the tree: `npm run pol -- --profile dev --dump`.
- `packages/boot/src/boot.ts` holds the `REQUIRED` row list per tree. A required row that is enabled and fails to start stops boot (`BootError`); other rows log a warning.

## Kernel and default plugins

### Host (`@pol/host` + defaults in `@pol/bundle-host`)

| Row / package | Key | Role |
|---|---|---|
| `@pol/host/http` | `ctx.http` | HTTP router for `/.well-known/*`, peer info, request abort signals |
| `@pol/host/records` | `ctx.records` | Unified `host.sqlite` (`heads`, `current` range indexes, `bodies`), `zu-recs`, timed hold-back release (`host/src/storage.ts`) |
| `@pol/host/sync` | `ctx.sync` | Range set diff (`zu-diff`, Negentropy v1) and live push (`zu-live`) |
| `@pol/host/blobs` | `ctx.blobs` | Content-addressed blob store (`zu-blob`, `rasl`) |
| `@pol/host/did` | `ctx.did` | `did:zu` and `did:web` lookup, cached on disk |
| `@pol/host/auth` | `ctx.auth` | Signed request auth and nonces |
| `@pol/host/cities` | `ctx.cities` | City keys, governance fold, residents/roles, `zu-did` handle lookup |
| `@pol/host/svc` | `ctx.svc` | Typed host service registry (`zu-svc`) |
| `@pol/near/host` | — | Nearby room directory, handshake mailbox, iroh relay tickets |
| `@pol/garden/host` | — | Resident `/@name` claims and storage quotas |
| `@pol/city-head` | — | SSR head tags from city card (`pol-head/`, zumind 0173) |
| `@pol/svc-*` | `ctx.svc` | City services (`ai`, `stt`, `link`, `shot`, `geo`, `sola`, `art`, `social`, `echo`): off until a layer turns one on, or `switch` lets coordinators (`pol/svc`) |

### Device (`@pol/device` + defaults in `@pol/bundle-device`)

| Row / package | Key | Role |
|---|---|---|
| `@pol/device/keys` | `ctx.keys` | Ed25519 identity, signing, `me/box` self-sealing (only signer on device) |
| `@pol/device/link` | `ctx.link` | Single HTTP gate to the city host: timeouts, retry, `up`/`retrying`/`down` |
| `@pol/device/store` | `ctx.store` | Local store (`current` range index + shadow headers), sig checks (shared DID resolver), `store/batch`, timed release of future-dated held-back records, `sealed(slot)` |
| `@pol/device/sync` | `ctx.sync` | Initial paging, `zu-diff` sync, `zu-live` fetch, write queue delivery |
| `@pol/device/files` | `ctx.files` | Local-first blob cache, upload queue, CID lookup |
| `@pol/device/projections` | `ctx.projections` | Unit fold registry driven by `store/batch`; initial local fold runs before `store.want` |
| `@pol/device/city` | `ctx.city` | City governance fold and `closed` card (`now`, `refresh`, `settled`, `source`); folds locally on boot before host sync |
| `@pol/device/clock`, `random` | `ctx.clock`, `ctx.random` | Time (`now`, `zone`, `day`, `pause`), single-alarm kernel `EventQueue` (`scheduleAt`, `advanceBy`), and random bytes for compartments |
| `@pol/device/data` | `ctx.data` | Encrypted device-only key/value store (isolated per group, e.g. `health`) |
| `@pol/device/services`, `env`, `host-link`, `confirm`, `registration` | `ctx.*` | Service bridge table, local env vars, host service discovery, sign confirm, PLC re-registration |
| `@pol/apps` (`apps`, `roster`) | `ctx.apps` | Installed app roster, permission cover check, cross-device `me/box` sync |
| `@pol/views` | `ctx.views` | Model door (`model.<app>`) and data-tree slot door |
| `@pol/places` | `ctx.places` | Multi-city DID list, background isolated city sync groups, route prefixes |
| `@pol/pod` | `ctx.pod` | Personal Pod table driver (`defineTable`), first-city anchor, `.car`/disk portability |
| `@pol/names` | `ctx.names` | Display names and avatars from cards, V0.2 archive, and garden names |
| `@pol/near/device` | `ctx.near` | Nearby device list and encrypted iroh transfer |

### Page layer (`@pol/bundle-page`)

- `@pol/ui/renderer` mounts the dsh slot registry (`ctx.slots`) and React renderer (`ctx.uiRenderer`).
- `@pol/locale` provides `ctx.locale` translation packs and domain lookup (zero React/dsh dependency).
- `@pol/ui-theme` owns design tokens (`tokens.css`), light/dark state, and SVG icon sprites.
- `@pol/ui-layout` owns the `root` slot (`main`, `shell.overlay`), route table (`ctx.layout.page`), History API navigation, and toasts.
- `@pol/ui-city` installs the dsh session scope for the active city and renders the city bar, sync line, and city picker.
- `@pol/ui-desk`, `@pol/ui-identity`, `@pol/ui-notes`, `@pol/ui-tree`, and core `app-*/client` plugins (`hall`, `log`, `passport`, `push`, `services`, `vault`, `workshop`) register pages into `main`.

## Device and host sync

- **Reads.** `ctx.store.query` answers locally. First reads of `(by, to, type)` or `[since, until)` fetch page 1 (up to `firstReadMs`) and page the rest behind; offline reads return local data cleanly.
- **Writes.** `ctx.store.write` signs locally, saves with `pending: true`, emits `store/batch`, and queues delivery (`deliverLimit` 100 / `deliverBytes` 512 KiB per `POST zu-recs`, settled per IndexedDB tx). `city/role` and `confirmed: true` writes await host acceptance and fail offline.
- **Sync.** `ctx.sync` diffs ranges via `zu-diff` (deferred by `bootKickMs` on browser startup so initial local folds run uncontended), pulls missing CIDs via `rasl` or pages `zu-recs`, verifies signatures locally, and commits per batch. `zu-live` carries records (asked) or wakes CID fetches.
- **Errors.** Host/link errors carry a `word` (`busy`, `offline`, `timeout`, `stale`, `full`, `big`, `auth`, `deny`, `bad`, `none`, `broken`, `closed`) and `step` (`wait`, `again`, `you`, `no`, `bug`).
- **Private sync.** Self-sealed slots (`me/box`) encrypt payloads under a decoupled `VaultKeyring` (`kv` generations + stable slot-naming secret) wrapped via multi-recipient `age` (`keychain`) to current `#zu-*` device keys and recovery key; hosts gate `me/*` reads to authenticated owner statements.

## Sandboxes and grants

- **Roles decide isolation.** Kernel/boot rows get real `ctx`. Workshop apps run in `lockdown()` SES compartments (no `fetch`, `document`, `indexedDB`, `crypto`, or clock) and import only hardened `MARKET_SHARED` (`@pol/contract/source`, `@pol/view`), sharing one topological `ReactionQueue` with host projections.
- **Explicit facade.** `boot/src/sandbox/facade.ts` exposes only `effect`, `on`/`once` (`APP_EVENTS`), and `inject` services via `[appSurface]`, blocking `Context`/`Fiber`/`Service`/`CryptoKey` leaks.
- **Row-level grants.** Permissions live on `intercept` (`keys.types`, `data.read/write`, `files.write`, `near.topics`), checked inside operations via `grantOf(this.ctx, service)`.
- **Auto-update gate.** `@pol/apps` updates silently only when agreed grants cover the new listing (`covers.ts`), else keeps the running version (`waiting`).
- **Single-circle plugins.** Only `pol`-published apps bind bundled `src/client/` UI via `ctx.views.show`; third-party apps render checked data trees into `app.page` (`@pol/ui-kit/tree`).

## UI slots and styles

- **Dsh bridge.** Only `@pol/ui` imports `@deepseek-ai/dsh-client-*`. Slot types merge into dsh's `SlotMap`, so the compiler checks slot names, child slots, injected hooks, and component props.
- **Lazy app UI.** `@pol/apps` inserts row `app-<id>-ui` (`@pol-market/<name>/client`, `inject: ["model.<name>"]`) only when the app is installed and present in `pageModules`. Dropping the app removes `model.<name>` and its UI row.
- **CSS layers.** Each package imports its own CSS; `apps/web` holds no page stylesheets. Shared rules live in explicit cascade layers: `@layer tokens, base, v02, parts;`. Package CSS stays unlayered so it wins regardless of chunk load order.

## Extension seams

| Goal | Hook |
|---|---|
| Add a `pol`-shipped workshop app | Create `market/<name>/` with `pol` manifest, `src/index.ts` (`views.show`), `src/client/` (`slots.register`), and `bundle-page/src/modules.ts` entry |
| Add a third-party workshop app | Create `market/<name>/` with `pol` manifest and `src/index.ts` (`views.register("app.page", …)` via `@pol/app-kit/tree`; see `market/README.md`) |
| Add durable state | Define a record schema in `src/` (or `app-kit/src/kinds/` if shared) and a pure projection `Unit` |
| Add a host service | Define its typed contract in `packages/contract/src/svc/<name>.ts`, implement `ctx.svc.provide` on host, inject `svc.<name>` in apps |
| Add a hardware/device capability | Add a device plugin exposing `[appSurface]` and checking `grantOf(this.ctx, name)` |
| Add a page or overlay | Register into `main` or `shell.overlay` via `ctx.slots.register` and claim routes via `ctx.layout.page` |

## Automated gates

`npm run verify` runs every gate:

| Command | Enforces |
|---|---|
| `npm run check` | Biome formatting and lint rules |
| `npm run typecheck` | Strict TypeScript across all workspaces |
| `npm run check:entrypoints` | Only profile runners boot `pol` |
| `npm run check:deps` | Full `package.json` deps, zero cycles, five-kind import rules |
| `npm run check:ui` | Component rules: no DOM queries, no `fetch`/storage in components, no `useEffect` subscriptions, no CSS in `apps/web` |
| `npm run check:explicit` | No domain `store.watch`, plugin export whitelist, `checkUnit` coverage, zero `as unknown`/`as any`/`as never`, no `globalThis` writes, doc budgets |
| `npm run check:comments` | Zero `//` or `/* */` implementation comments (exported contract `/** */` and tool directives only; legacy ratcheted) |
| `npm run check:garden` | No broken `package.json` exports, orphaned `src/` modules, or dead internal exports |
| `npm run check:features` | `docs/feature-map.json` matches all `layout.page` shell routes, `market/*` apps, and `pageModules` |
| `npm run check:commits` | English-only commit messages |
| `npm run check:market` | Every workshop app bundles, runs in SES, passes dead-host offline readiness, and disposes cleanly |
| `npm test` | All unit and integration tests |

## Where detail lives

- Protocol specs (records, sync, auth, blobs, cities): [zuchiangmai/zu](https://github.com/zuchiangmai/zu) (`specs/`, or local `../zu/specs/`)
- Plugin architecture, projection & slot patterns, and gates: [docs/插件开发指南.md](docs/插件开发指南.md)
- Host service contracts and quotas: [packages/host/SERVICES.md](packages/host/SERVICES.md)
- Writing a dsh-style app UI: [packages/ui/README.md](packages/ui/README.md) (reference apps: `market/bulletin`, `market/clock`)
- Workshop manifest and resident data-tree reference: [market/README.md](market/README.md)
- Frontend quality checklist: [docs/前端质量标准.md](docs/前端质量标准.md)
- Vendor forks and local patches: [vendor/cordis/README.md](vendor/cordis/README.md), [vendor/cordis-loader/README.md](vendor/cordis-loader/README.md)
