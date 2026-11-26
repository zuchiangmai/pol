# Pol architecture

Read this map before changing `packages/` or `market/`. `pol` runs the Zu v0.3 protocol on two Cordis plugin trees: a Node.js host and a browser device.

## System shape

```text
Browser (device tree)                          Node.js (host tree)
─────────────────────                          ───────────────────
React components (props only)                  HTTP router (ctx.http)
        ▲                                              │
        │ selector hooks (use<Name>)                   ├── /.well-known/zu-recs   (ctx.records)
@pol/ui renderer + dsh slot registry                   ├── /.well-known/zu-diff   (ctx.sync)
        ▲                                              ├── /.well-known/zu-live   (ctx.sync)
        │ Source<T> via ctx.views (model.<app>)        ├── /.well-known/zu-blob   (ctx.blobs)
Projection units + derive() (ctx.projections)          └── /.well-known/zu-svc    (ctx.svc)
        ▲                                                      │
        │ store/batch (one listener)                    Per-DID SQLite + city catalog.sqlite
Local store (ctx.store, IndexedDB) ◀── ctx.link ──▶ Host sync & verify (Ed25519 + DRISL)
```

- **Local-first.** The device holds the person's keys and primary record store. The host syncs, relays, and indexes public records. Device boot never waits on the network (`apps/cli/test/offline.test.ts`).
- **One truth.** Signed Zu records (`header` + DRISL `body`, addressed by CID) hold all durable state. Every view is a pure fold over records (`view = f(records)`).
- **One bridge.** The device talks to the host only through `ctx.link` over `/.well-known/zu-*`. Host services listed on `zu-svc` show up on the device as `ctx["svc.<name>"]`.
- **No special kernel.** Both trees load every part—kernel rows included—through Cordis plugins and layered config patches.

## Data path

```text
Signed records (ctx.store)
   ──store/batch──▶ Projection registry (ctx.projections.register(unit))
                         │
                         ├── + ctx.city.source, ctx.clock.day
                         ▼
                    derive([sources], compute)
                         │
                         ▼
                    Model door (ctx.views.show(name, { sources, actions }))
                         │  provides service `model.<name>`
                         ▼
                    Interface plugin (src/client/ → ctx.slots.register)
                         │  binds sources to `use<Name>(pick)`
                         ▼
                    React components (props only, no subscriptions)
```

- **Framework drives; domain computes.** A domain plugin supplies four things: record schemas, pure fold units (`Unit<S, V>`), write-only actions, and React components. It never subscribes to `store.watch` or schedules its own reloads.
- **Order-invariant folding.** Records reach devices in any order. Units fold per `(by, type, key)` path with `latest()` (highest `(at, cid)` wins; tombstones stay as empty winners). Test every unit with `checkUnit(unit, records, unrelated)` from `@pol/app-kit`.
- **Write-only actions.** An action checks authority, calls `store.write` or `store.remove`, and stops. `store/batch` drives the unit and redraws the view.
- **Per-unit error bounds.** A unit that throws sets only its own `source.status.error`; other units keep running.
- **Reference stability.** `derive()` skips work when upstream snapshots match (`Object.is`) and holds the old reference when the output matches.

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

Every process boots through one profile runner (`npm run check:entrypoints` blocks alternate entrypoints):

| Profile | Bundles (layered in order) | Used by |
|---|---|---|
| `host` | `pol-base`, `pol-host` | Production city host (`pol --profile host`) |
| `dev` | `pol-base`, `pol-host`, `pol-dev` | Local directory + host (`npm run dev`) |
| `device` | `pol-base`, `pol-device` | CLI and headless kernel tests |
| `page` | `pol-base`, `pol-device`, `pol-page` | Browser app (`apps/web/src/main.ts`) |

- Config layers stack in order: profile bundles → city patch → person patch → `--patch`. Later patches match rows by `id` and replace `config` or toggle `disabled`.
- Configs stay plain JSON objects (`vendor/cordis-loader` strips JS eval). Print any resolved tree with `npm run pol -- --profile dev --dump`.
- `packages/boot/src/boot.ts` holds the `REQUIRED` row list per tree. If a required row is enabled and fails to start, boot stops and throws `BootError`. Optional rows log a warning and leave the rest up.

## Kernel and default plugins

### Host (`@pol/host` + defaults in `@pol/bundle-host`)

| Row / package | Key | Role |
|---|---|---|
| `@pol/host/http` | `ctx.http` | HTTP router for `/.well-known/*`, peer info, request abort signals |
| `@pol/host/records` | `ctx.records` | Per-DID SQLite (`actors/<did>/store.sqlite`), city index (`catalog.sqlite`), `zu-recs` |
| `@pol/host/sync` | `ctx.sync` | Range set diff (`zu-diff`, Negentropy v1) and live push (`zu-live`) |
| `@pol/host/blobs` | `ctx.blobs` | Content-addressed blob store (`zu-blob`, `rasl`) |
| `@pol/host/did` | `ctx.did` | `did:zu` and `did:web` lookup and caching |
| `@pol/host/auth` | `ctx.auth` | Signed request auth and nonces |
| `@pol/host/cities` | `ctx.cities` | City keys, governance fold, residents/roles, `zu-did` handle lookup |
| `@pol/host/svc` | `ctx.svc` | Typed host service registry (`zu-svc`) |
| `@pol/near/host` | — | Nearby room directory, handshake mailbox, iroh relay tickets |
| `@pol/garden/host` | — | Resident `/@name` claims and storage quotas |
| `@pol/city-head` | — | The page's head from the city's card for search engines and link previews (`pol-head/`, zumind 0173) |
| `@pol/svc-*` | `ctx.svc` | City services (`ai`, `stt`, `link`, `shot`, `geo`, `sola`, `art`, `social`, `echo`), off until city patch enables them |

### Device (`@pol/device` + defaults in `@pol/bundle-device`)

| Row / package | Key | Role |
|---|---|---|
| `@pol/device/keys` | `ctx.keys` | Ed25519 identity, signing, `me/box` self-sealing (only signer on device) |
| `@pol/device/link` | `ctx.link` | Single HTTP gate to the city host: timeouts, retry, `up`/`retrying`/`down` |
| `@pol/device/store` | `ctx.store` | Local IndexedDB store read by indexed part, signature checks, `store/batch`, `ctx.store.sealed(slot)` |
| `@pol/device/sync` | `ctx.sync` | Initial paging, `zu-diff` sync, `zu-live` fetch, write queue delivery |
| `@pol/device/files` | `ctx.files` | Local-first blob cache, upload queue, CID lookup |
| `@pol/device/projections` | `ctx.projections` | Unit fold registry driven by `store/batch` |
| `@pol/device/city` | `ctx.city` | City governance fold (`now`, `refresh`, `settled`, `source`) |
| `@pol/device/clock`, `random` | `ctx.clock`, `ctx.random` | Time (`now`, `zone`, `day`, `pause`) and random bytes for compartments |
| `@pol/device/data` | `ctx.data` | Encrypted device-only key/value store (isolated per group, e.g. `health`) |
| `@pol/device/services`, `env`, `host-link`, `confirm`, `registration` | `ctx.*` | Service bridge table, local env vars, host service discovery, sign confirm, PLC re-registration |
| `@pol/apps` (`apps`, `roster`) | `ctx.apps` | Installed app roster, permission cover check, cross-device `me/box` sync |
| `@pol/views` | `ctx.views` | Model door (`model.<app>`) and data-tree slot door |
| `@pol/places` | `ctx.places` | Multi-city DID list, background isolated city sync groups, route prefixes |
| `@pol/pod` | `ctx.pod` | Personal Pod middle layer, first-city sync anchor, `.car`/disk portability |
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

- **Reads.** `ctx.store.query` answers from local storage. On the first read of a slice `(by, to, type)`, `ctx.sync` fetches the first page (up to `firstReadMs`) and pages the rest in the background; offline reads return local data with no error.
- **Writes.** `ctx.store.write` signs locally, saves with `pending: true`, emits `store/batch`, and queues delivery. Batch delivery sends up to `deliverLimit` (100) records or `deliverBytes` (512 KiB) per `POST zu-recs` and settles the batch in one IndexedDB transaction. Governance records (`city/role`) and `confirmed: true` writes wait for host acceptance and fail offline.
- **Sync.** After the first full read, `ctx.sync` diffs range fingerprints via `zu-diff`, pulls missing records by CID via `rasl`, checks signatures locally, and writes each batch in one transaction. `zu-live` wakes targeted CID fetches with jitter.
- **Errors.** Every host or link error carries a `word` (`busy`, `offline`, `timeout`, `stale`, `full`, `big`, `auth`, `deny`, `bad`, `none`, `broken`; the device says `closed` for a write to a city its card says is closed, zumind 0184) and one of five `step` actions (`wait`, `again`, `you`, `no`, `bug`).
- **Private sync.** Self-sealed slots (`me/box`) encrypt payloads with a key derived from the person's signing key and sync like ordinary records; hosts see only ciphertext size and timestamp.

## Sandboxes and grants

- **Roles decide isolation.** Kernel and boot rows receive real `ctx`. Workshop apps (`market/*` and resident listings) run inside `lockdown()` SES compartments with no `fetch`, `document`, `indexedDB`, `crypto`, or wall clock.
- **Explicit facade.** `packages/boot/src/sandbox/facade.ts` exposes only `effect`, `on`, `once`, and services listed in `inject` (`required` or `optional`). Each service exposes only members listed on its `[appSurface]` symbol and blocks returning `Context` or `CryptoKey`.
- **Row-level grants.** Permissions live on the row's `intercept` (e.g. `keys.types`, `data.read/write`, `files.write`, `near.topics`), checked inside the operation via `grantOf(this.ctx, service)`. UI hiding never counts as a check.
- **Auto-update gate.** When a publisher ships a new version, `@pol/apps` updates silently only if agreed grants cover what the new listing asks for (`covers.ts`); otherwise the running version stays up and marks `waiting`.
- **Single-circle plugins.** Shipped apps and resident apps share one plugin model. Only `pol`-published apps may call `ctx.views.show` to bind a bundled `src/client/` UI plugin; other publishers draw into `app.page` via checked data trees (`@pol/ui-kit/tree`).

## UI slots and styles

- **Dsh bridge.** Only `@pol/ui` imports `@deepseek-ai/dsh-client-*`. Slot types merge into dsh's `SlotMap`, so the compiler checks slot names, child slots, injected hooks, and component props.
- **Lazy app UI.** `@pol/apps` inserts row `app-<id>-ui` (`@pol-market/<name>/client`, `inject: ["model.<name>"]`) only when the app is installed and present in `pageModules`. Dropping the app removes `model.<name>` and unloads its UI row on its own.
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
| `npm run check:commits` | English-only commit messages |
| `npm run check:market` | Every workshop app bundles, runs in SES, passes dead-host offline readiness, and disposes cleanly |
| `npm test` | Full unit and integration test suite |

## Where detail lives

- Protocol specs (records, sync, auth, blobs, cities): [zuchiangmai/zu](https://github.com/zuchiangmai/zu) (`specs/`, or local `../zu/specs/`)
- Plugin architecture, projection & slot patterns, and gates: [docs/插件开发指南.md](docs/插件开发指南.md)
- Host service contracts and quotas: [packages/host/SERVICES.md](packages/host/SERVICES.md)
- Writing a dsh-style app UI: [packages/ui/README.md](packages/ui/README.md) (reference apps: `market/bulletin`, `market/clock`)
- Workshop manifest and resident data-tree reference: [market/README.md](market/README.md)
- Frontend quality checklist: [docs/前端质量标准.md](docs/前端质量标准.md)
- Vendor forks and local patches: [vendor/cordis/README.md](vendor/cordis/README.md), [vendor/cordis-loader/README.md](vendor/cordis-loader/README.md)
