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
        │ Source<T> via model.<app>                    ├── /.well-known/zu-blob   (ctx.blobs)
Projection units + deriveKept() (ctx.projections)      └── /.well-known/zu-svc    (ctx.svc)
        ▲                                                      │
        │ store/batch (one listener)                    Unified host.sqlite + blobs/
Local store (ctx.store, OPFS SQLite) ◀─ ctx.link ─▶ Host sync & verify (Ed25519 + DRISL)
```

- **Local-first.** Keys and the primary record store live on the device; the host syncs, relays, and indexes public records. Device boot never waits on the network (`apps/cli/test/offline.test.ts`).
- **One truth.** Signed Zu records (`header` + DRISL `body`, addressed by CID) hold all durable state (`view = f(records)`).
- **One bridge.** The device talks to the host only through `ctx.link` over `/.well-known/zu-*`. Host services on `zu-svc` (re-read on `pol/svc`) appear on the device as `ctx["svc.<name>"]`.
- **No special kernel.** Both trees load every row through Cordis plugins and layered config patches.

## Data path

```text
Signed records (ctx.store)
  ▼ store/batch
Projection registry (ctx.projections.register(unit))
  ▼ + ctx.city.source, ctx.clock.day
deriveKept([sources], empty, compute)
  ▼
App facade (ctx.provide("model.<name>", { sources, ...actions }))
  ▼ provides service `model.<name>`
Interface plugin (src/client/ → ctx.slots.register)
  ▼ binds sources to `use<Name>(pick)`
React components (props only, no subscriptions)
```

- **Framework drives; domain computes.** Domain plugins supply schemas, pure fold units (`Unit<S, V>`), write-only actions, and React components; never `store.watch`.
- **Order-invariant, path-retractable folding.** Units fold per `(by, type, key)` via `latest()` and retract paths via `retractPath` (`keyedUnit`), verified with `checkUnit(...)`. Folds run once per batch under `FoldDraft` and coalesce bursts per `settleMs`.
- **Write-only actions.** Actions check authority, call `store.write` or `store.remove`, and stop; `store/batch` drives units.
- **Per-unit error bounds.** A throwing unit sets only its own `source.status.error`.
- **Glitch-free topological turns.** `batch()` coalesces synchronous writes; `derive()` runs at most once per turn topologically, skipping equal inputs (`Object.is`) and preserving equal output refs.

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
| `health` | `pol-base`, `pol-health-page` | Standalone `/health` profile without device kernel |

- Config layers stack in order: profile bundles → city patch → person patch → `--patch`. Later patches match rows by `id` and replace `config` or toggle `disabled`.
- Configs stay plain JSON (`vendor/cordis-loader` strips JS eval). Print the tree: `npm run pol -- --profile dev --dump`.
- `packages/boot/src/boot.ts` lists `REQUIRED` rows per tree; enabled required failures stop boot (`BootError`), others warn.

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
| `@pol/svc-*` | `ctx.svc` | City services (`ai`, `stt`, `link`, `live`, `shot`, `geo`, `sola`, `art`, `social`, `echo`, `zutalk`): off until enabled or toggled via `switch` (`pol/svc`) |

### Device (`@pol/device` + defaults in `@pol/bundle-device`)

| Row / package | Key | Role |
|---|---|---|
| `@pol/device/keys` | `ctx.keys` | Ed25519 identity, sync `pol.keyring.did` boot hint, signing, `me/box` self-sealing (only signer on device) |
| `@pol/device/link` | `ctx.link` | Single HTTP gate to the city host: timeouts, retry, `up`/`retrying`/`down` |
| `@pol/device/store` | `ctx.store` | OPFS SQLite Worker RPC, `current` range index, `local_seq` delta fanout, `freeze` handover, disposable `views.db`, sigs, `store/batch`, `sealed` |
| `@pol/device/sync` | `ctx.sync` | Per-`(account, city)` Web Locks leader, follower forwarding, paging, `zu-diff`, `zu-live`, write queue |
| `@pol/device/files` | `ctx.files` | Local-first blob cache, upload queue, CID lookup |
| `@pol/device/projections` | `ctx.projections` | `store/batch` unit folds; `<= 2 MiB` `views.db` snapshots + OPFS pre-WASM checkpoints, immediate local-write flush, soft idle TTL eviction |
| `@pol/device/city` | `ctx.city` | City governance fold and `closed` card (`now`, `refresh`, `settled`, `source`); folds locally on boot before host sync |
| `@pol/device/clock`, `random` | `ctx.clock`, `ctx.random` | Time (`now`, `zone`, `day`, `pause`), single-alarm kernel `EventQueue` (`scheduleAt`, `advanceBy`), and random bytes for compartments |
| `@pol/device/data` | `ctx.data` | Encrypted device-only key/value store (isolated per group, e.g. `health`) |
| `@pol/device/services`, `env`, `host-link`, `confirm`, `registration` | `ctx.*` | Service bridge table, local env vars, host service discovery, sign confirm, PLC re-registration |
| `@pol/apps` (`apps`, `roster`) | `ctx.apps` | Installed app roster, primary-route boot mount, SW idle pre-mount, permission cover check, cross-device `me/box` sync |
| `@pol/views` | `ctx.views` | Declarative data-tree slot host for third-party Worker plugins (`app.page` and granted companion slots) |
| `@pol/places` | `ctx.places` | Multi-city DID list, background isolated city sync groups, route prefixes |
| `@pol/pod` | `ctx.pod` | Personal Pod `SortedBTree` table driver (`defineTable`), first-city anchor, `.car`/disk portability |
| `@pol/names` | `ctx.names` | Display names and avatars from cards, V0.2 archive, and garden names |
| `@pol/near/device` | `ctx.near` | Nearby device list and encrypted iroh transfer |

### Page layer (`@pol/bundle-page`)

- `@pol/ui/renderer` mounts `ctx.slots`, React (`ctx.uiRenderer`), `.ui-portals`, and root hooks (`me`, `apps`, `link`, `name`, `file`, `tile`).
- `@pol/locale` provides `ctx.locale` translation packs and lookup (zero React/dsh dependency).
- `@pol/ui-theme` owns tokens (`tokens.css`), light/dark state, and SVG sprites; `@pol/ui-layout` owns `root` (`main`, `shell.overlay`), routes (`ctx.layout.page`), History navigation, and toasts.
- `@pol/ui-city` owns the active city scope, city bar, sync line, and picker; `@pol/ui-desk`, `@pol/ui-identity`, `@pol/ui-notes`, `@pol/ui-tree`, and `app-*/client` plugins (`hall`, `log`, `passport`, `push`, `services`, `vault`, `workshop`) register into `main`.

## Device and host sync

- **Reads.** `ctx.store.query` answers locally; first reads fetch page 1 (up to `firstReadMs`) and page the rest behind, returning local data offline.
- **Writes.** `ctx.store.write` signs locally, saves with `pending: true`, emits `store/batch`, and queues delivery (`deliverLimit` 100 / `deliverBytes` 512 KiB per `POST zu-recs`). `city/role` and `confirmed: true` writes await host acceptance and fail offline.
- **Sync.** `ctx.sync` diffs ranges via `zu-diff` (`bootKickMs` delay on boot), pulls missing CIDs via `rasl` or `zu-recs`, verifies sigs locally, and commits per batch; `zu-live` carries records or wakes fetches.
- **Errors.** Host/link errors carry `word` (`busy`, `offline`, `timeout`, `stale`, `full`, `big`, `auth`, `deny`, `bad`, `none`, `broken`, `closed`) and `step` (`wait`, `again`, `you`, `no`, `bug`).
- **Private sync.** `me/box` slots seal under `VaultKeyring` (`kv` + naming secret) wrapped via `age` (`keychain`) to `#zu-*` and recovery keys; hosts gate `me/*` reads to the owner.
- **Aux storage failover & hints.** `OpfsAuxClient` (`keys`, `data`, `files`, `did`) elects one Web Locks leader per store and fails over to IndexedDB on frozen-tab lock timeout; mutable stores reconcile dirty IndexedDB writes (`idb_dirty`) atomically before Worker `ready`, and `localStorage` negative-cache hints (`pol.keyring.hint`) are never written on thrown or `degraded()` reads.

## Sandboxes and grants

- **Two-tier isolation (no SES).** Kernel rows get real `ctx`. `pol`-shipped apps load as dynamic ES modules via `bundle-page/src/modules.ts` under `[no-market-ambient]` AST gates; third-party apps run in Worker sandboxes over `MessagePort` with preemptive `terminate()`.
- **Explicit facade.** `boot/src/sandbox/facade.ts` exposes `effect`, `on`/`once` (`APP_EVENTS`), `provide("model.<ownName>", …)` (`pol` apps), `provide("domain.<name>", …)`, and `inject` services via `[appSurface]`, blocking `Context`/`Fiber`/`Service`/`CryptoKey` leaks.
- **Row-level grants.** Permissions live on `intercept` (`keys.types`, `data.read/write`, `files.write`, `near.topics`, `slots`), checked via `grantOf(this.ctx, service)`.
- **Auto-update gate.** `@pol/apps` updates silently only when agreed grants cover the new listing (`covers.ts`), else stays on `waiting`.
- **Single-circle plugins.** Only `pol` apps provide `model.<name>` and `src/client/` UI; third-party apps emit data trees into `app.page` and granted companion slots (`@pol/ui-kit/tree`, bridged by `@pol/ui-tree`).

## UI slots and styles

- **Dsh bridge.** Only `@pol/ui` imports `@deepseek-ai/dsh-client-*`. Slot types merge into dsh's `SlotMap`. Client slot entries stay synchronous (no `React.lazy`/`Suspense`); deferred modules swap registrations after background `import()`.
- **Instant-Shell & App-Shell-First.** Non-root routes dismiss `#landing` at `0 ms`. `@pol/apps` mounts the primary route app during boot (`app-<id>-ui`, `inject: ["model.<name>"]`) and pre-mounts installed desktop apps on idle under SW; first-party pages paint `city.bar`, `city.line`, and navigation chrome on frame 1 with `<SectionSkeleton>` inside unhydrated panes.
- **CSS layers.** Packages import their own CSS (`apps/web` holds no page stylesheets). Shared layers declare `@layer tokens, base, v02, parts;`; package CSS stays unlayered to win regardless of chunk order.

## Extension seams

| Goal | Hook |
|---|---|
| `pol`-shipped workshop app | `market/<name>/` manifest, `src/index.ts` (`ctx.provide("model.<name>", …)`), `src/client/` (`slots.register`), `bundle-page/src/modules.ts` entries |
| Third-party workshop app | `market/<name>/` manifest, `src/index.ts` (`views.register("app.page", …)` via `@pol/app-kit/tree`; see `market/README.md`) |
| Durable state | Record schema in `src/` (or `app-kit/src/kinds/` if shared) + pure projection `Unit` |
| Host service | Contract in `packages/contract/src/svc/<name>.ts`, `ctx.svc.provide` on host, `svc.<name>` on device |
| Device capability | Device plugin exposing `[appSurface]` and checking `grantOf(this.ctx, name)` |
| Page or overlay | Register in `main` or `shell.overlay` (`ctx.slots.register`) and claim route via `ctx.layout.page` |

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
| `npm run check:features` | `docs/feature-map.json` matches shell `layout.page` routes, `market/*` apps, and `pageModules` |
| `npm run check:docs` | Relative links, repo paths, tombstone terms, `CLAUDE.md` pointer, skill frontmatter, and gate/skill doc sync |
| `npm run check:commits` | English-only commit messages |
| `npm run check:market` | Workshop apps bundle, load in sandbox, pass dead-host readiness, and dispose cleanly |
| `npm test` | All unit and integration tests |

## Where detail lives

- Protocol specs (records, sync, auth, blobs, cities): [zuchiangmai/zu](https://github.com/zuchiangmai/zu) (`specs/`, or local `../zu/specs/`)
- Plugin architecture, projection & slot patterns, and gates: [docs/plugin-guide.md](docs/plugin-guide.md)
- Host service contracts and quotas: [packages/host/SERVICES.md](packages/host/SERVICES.md)
- Writing a dsh-style app UI: [packages/ui/README.md](packages/ui/README.md) (reference apps: `market/bulletin`, `market/clock`)
- Workshop manifest and resident data-tree reference: [market/README.md](market/README.md)
- Frontend quality checklist: [docs/frontend-standards.md](docs/frontend-standards.md)
- Vendor forks and local patches: [vendor/cordis/README.md](vendor/cordis/README.md), [vendor/cordis-loader/README.md](vendor/cordis-loader/README.md)
