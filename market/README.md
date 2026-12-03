# `market`: Workshop Applications

Each subdirectory here contains the source of a workshop app. Workshop apps do not boot with `pol`: the built-in app catalogue compiles into the page at build time via `virtual:pol-shipped` (`scripts/shipped-catalog.ts`), apps start only after the user installs them, and capabilities flow through the app facade (zumind 0193, 0194). For full architectural rules, templates, and gates, see [docs/plugin-guide.md](../docs/plugin-guide.md).

## Package Layout

```text
market/<name>/
  package.json     name: @pol-market/<name>, version starting at 0.1.0; pol manifest: name, title, summary (<= 40 chars), category, icon, color; optional for, desk
  CHANGELOG.md
  src/index.ts     exports only name, inject, grants, types, Config, apply (zero internal helpers)
  src/types.ts     record types owned by this app (see "Declaring Record Types" below)
  src/records.ts   record(...) schemas (imported by tests via ./records)
  src/units.ts     pure fold units Unit<S, V> (verified via checkUnit in test/)
  src/model.ts     pol-shipped apps: shared model & snapshot types
  src/client/      pol-shipped apps: UI plugin (./client export, exporting only inject, Config, apply)
  test/
```

All apps derive state via pure fold units (`ctx.projections.register(unit)`) and `deriveKept`. UI delivery splits into two tiers by publisher:

- **`pol`-shipped apps** (publisher is `pol`): both surfaces ship as native dynamic modules with the page. The object layer in `src/` registers pure projection units and exposes its model via `ctx.provide("model.<name>", model)`; the UI plugin in `src/client/` mounts props-only React components via `ctx.slots.inject("main", () => ctx.slots.register(...))`. Reference apps: `market/bulletin` and `market/clock`; details in [packages/ui/README.md](../packages/ui/README.md) and [docs/frontend-standards.md](../docs/frontend-standards.md).
- **Third-party apps**: object layer only, evaluated inside an opaque Worker sandbox (the facade rejects Worker calls to `provide("model.*")`). Add `"views"` to `inject` and use projection-driven `definePage(ctx, { state, units, render })` from `@pol/app-kit/tree` to register pure projection units and synchronously return a checked data tree rendered by the shell's `TreeView` (`ctx.views.register("app.page", ...)` or granted companion slots).

Manifest rules (`packages/contract/src/market.ts`):
- `category` takes one of `CATEGORIES` (Events, Records, AI, Spaces, Tools); `color` takes `blue`, `ink`, `green`, `violet`, `clay`, `teal`, or `rose`; `icon` takes one of `APP_ICONS` (`a-wave`, `a-branch`, `a-book`, `a-caption`, `a-sheet`, `a-pin`, `a-quote`, `a-vote`, `a-cal`) or a city art tile from `APP_ART` (e.g. `p-heroes`, whose own palette overrides `color`).
- `for` filters visibility to `AUDIENCES` (`resident`, `coordinator`, `curator`, `inviter`; `inviter` requires city residency). Omitting `for` shows the app to everyone; setting it (e.g. `["coordinator", "inviter"]` on Embassy) hides the tile and workshop card until city standing loads and matches.
- `desk: false` omits the home-screen tile for apps opened from or embedded inside other apps (e.g. Live, Sola).
- `for` and `desk` control UI visibility only—never authority: signed records are verified by city governance rules (`specs/city.md`).
- `inject` declares required services. First-party dual-surface apps use `PAGE_SERVICES` (`store`, `city`, `clock`, `projections`), adding `"data"` for device-only storage. Third-party data-tree apps add `"views"` (`ctx.views.register`); bundles built against legacy `"slots"` are rejected at publish and blocked from running until rebuilt.
- `fills` is extracted automatically at build time from `ctx.slots.register({ name })` in `src/client/index.ts`.
- `grants` declares user-approved capabilities: `keys.types` (record types signed as the user), `data.read` / `data.write` (device-local storage namespaces), and `near.topics` (peer-to-peer `ctx.near` topics).

`@pol/app-kit` modules (`packages/app-kit/src/`):

| Module / Subpath | Provides |
|---|---|
| `context.ts` | `AppContext`: services and methods visible inside an app compartment |
| `schema.ts`, `record.ts` | Typed record schemas `record(type, s.object({...}))` with validation, `list`, `put`, `remove` |
| `local.ts` | Encrypted device-only storage `local(type, schema)` backed by `ctx.data` |
| `keep.ts` | Reference preservation, derivation & local day bounds: `deriveKept`, `sameData`, `keepSame`, `keepFields`, `dayBounds` (without `JSON.stringify`) |
| `@pol/app-kit/projection` | Pure fold helpers: `Unit`, `latest`, `entriesOf`, `derive`, `localReady`, `sliceUnit`, `allUnit`, `checkUnit` |
| `@pol/app-kit/source` | Reactive `Source` & `cell` primitives exposed by models to UI plugins |
| `@pol/app-kit/tree` | Projection-driven `definePage({ state, units, render })`, `ui`, and `v` for third-party data-tree apps |
| `time.ts` | Time formatting over injected `ctx.clock.now()` and `ctx.clock.zone()` |
| `@pol/app-kit/kinds` | Shared cross-app record schemas and pure folds: `events` (including `ev/capability` keyed `<ref>~live`, folded via `eventHeldUnit` + `calendarFromHeld`), `archive`, `site`, `tape`, `v02` |
| `@pol/app-kit/testing` | Headless test harness `start(app, {...})` with button/field helpers and offline/dead-host controls |

## Declaring Record Types

Declare every record type owned by the app in `src/types.ts` and re-export `types` from `src/index.ts` (zumind 0168; see `packages/app-kit/src/types.ts`):

```ts
export const types = declareTypes([
  { type: "note/text", word: "Note", reach: "public", growth: "event" },
]);
```

- `word`: human-readable label used to group signed records in Log and permission prompts.
- `reach`: `public` (synced publicly), `self` (sealed for the author only), or `device` (stored in `ctx.data`, never signed as a record).
- `growth`: `state` (retains only the latest record per path) or `event` (appends one record per occurrence; derived values never become records).
- Each type belongs to exactly one owning app. Signing another app's type requires listing it in `grants` without redeclaring it.
- Schema evolution: add optional fields only; create a new type when semantics change; never rename an existing type.

`npm run check:market` rejects undeclared granted types, duplicate declarations across apps, and `ctx.data` keys not declared with `reach: "device"`.

## Rules

1. **No ambient globals** (`fetch`, `document`, `crypto`, `Date.now()`, `Math.random()`): read time from `ctx.clock`, inject `"random"` for `ctx.random.bytes(n)`, and generate record keys with `newKey(now, text)`.
2. **Data-tree apps use only `@pol/app-kit/tree` widgets** (`ui`, `v`), `TAGS` from `packages/contract/src/view.ts`, and `k-*` classes from `packages/client/ui-kit/src/tree/kit.css`.
3. **Durable state lives in records**: keep only drafts and filters in ephemeral UI state; keep private readings (e.g. health metrics) in `local`.
4. **Enforce authority on read**: anyone can sign any record type, so filter by active officeholders (`ctx.city.now().holders`) or event host DIDs when folding/deriving.
5. **Zero cross-app code imports**: share cross-app schemas through `@pol/app-kit/kinds`.
6. **City-addressed records** use `to: ctx.city.now().did`. Writing the same key replaces; `remove` retracts; per-person reactions (RSVP, like, rating) use the target item's `ref` as key.
7. **Unconfigured city services**: render `ui.needs("<service>")` with disabled controls instead of faking unavailable capabilities.
8. **Concise copy**: short product terms, verb button labels, single-sentence empty states, zero marketing filler.
9. **Strict erasable TypeScript**: `strict`, no `enum`/`namespace`/parameter properties, `import type` for types, `.ts` import extensions, zero `any`.
10. **Tests**: cover the primary user flow, offline/dead-host readiness, and filtering of records signed by unauthorized DIDs.

## Offline Behavior

- `ctx.store` reads and writes locally first; background sync delivers queued writes and pulls remote records once connected.
- Unsynced local writes carry `pending: true`; render the unsent indicator (`ui.unsent(item)` in data trees or `<Unsent>` from `@pol/ui-kit/unsent` in React) beside timestamps.
- Host-confirmed writes (`confirmed: true`, such as first-come-first-served handles) require connectivity; disable their trigger buttons offline (`ui.button(..., { net: true })` or `useLink`).
- Never duplicate city-level offline/sync banners already rendered by `city.bar` and `city.line`, and never block initial readiness on `svc.*` or `garden` (`npm run check:market` tests every bundle against a permanently hung host).

## Commands

```sh
npx vitest run market/<name>/             # run tests for one app
node scripts/check-market.ts <name>       # bundle, sandbox-eval, and verify dead-host offline readiness
npx biome check --write market/<name>     # format and lint
npx tsc -p tsconfig.json                  # workspace-wide strict typecheck
npm run build:market                      # bundle all workshop apps into market/dist/
```
