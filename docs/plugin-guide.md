# Plugin Development Guide

This guide governs the object layer, projection units, host service boundaries, and automated gates for `pol` apps and plugins. For UI components and stylesheets see [docs/frontend-standards.md](frontend-standards.md) and [packages/ui/README.md](../packages/ui/README.md); for overall architecture see [ARCHITECTURE.md](../ARCHITECTURE.md); for workshop manifest fields see [market/README.md](../market/README.md). Canonical reference apps are `market/bulletin/` (records, projections, and model) and `market/clock/` (browser capabilities wired inside the UI plugin's `apply`).

Every rule is stated as a verifiable fact; rules enforced by `npm run verify` carry their `check:<script>: <rule>` tag.

## 1. Boundaries and Delivery Shapes

1. The local device is the primary replica of records and state: the signed record store (`ctx.store`), city governance fold (`ctx.city`), and projection folds (`ctx.projections`) all run on the browser device tree. New business apps add no host plugin by default.
2. Domain plugins never import runtime code from one another; cross-package references use `import type` only. Every `import` (including `import type`) must be declared in `package.json`, unused dependencies must be removed, and the package graph must remain acyclic (`check:deps`).
3. Cross-app collaboration goes through shared signed records: writers put records into `ctx.store`, and each reader registers its own pure `Unit` fold. Shared record schemas and fold helpers used across multiple apps belong in `@pol/app-kit/kinds`.
4. Define a host city service (contract in `packages/contract/src/svc/`, implementation in `packages/svc-*`) only for three cases: holding third-party API secrets on the host (e.g. `svc.ai`, `svc.stt`), fetching cross-origin metadata on the browser's behalf (e.g. `svc.link`), or coordinating city-wide unique handles or live mailboxes. Apps declare `svc.*` under `inject.optional` so the app opens and writes records locally when the city disables the service or the device is offline (`check:market`).
5. Workshop object layers carry no ambient `fetch`, `document`, `crypto`, `setTimeout`, `Date.now()`, or `Math.random()` (`check:explicit`: `no-market-ambient`); read time from `ctx.clock` and random bytes from `ctx.random`. Delivery splits into two tiers by publisher (zumind 0160, 0193, 0194):
   - **`pol`-shipped apps** (publisher is `pol`): both surfaces register as native dynamic ES modules in `packages/bundle-page/src/modules.ts`. The object layer in `src/` calls `ctx.provide("model.<name>", model)` to provide the `model.<name>` service (or `ctx.provide("domain.<name>", sources)` for shared read-only domain sources); the UI plugin in `src/client/` mounts props-only React components via dsh `ctx.slots.inject("main", () => ctx.slots.register(...))`.
   - **Third-party single-bundle apps** (publisher is not `pol`): evaluated inside a Worker sandbox, object layer only (the facade rejects Worker calls to `provide("model.*")`). Use `definePage(ctx, { state, units, render })` from `@pol/app-kit/tree` to register projection units and synchronously return a checked data tree, rendered by `@pol/ui-tree` for the main page and granted companion slots (such as `events.poap`).

## 2. Projections, Derivations, and Actions

6. Domain plugins read records exclusively through `ctx.projections.register(unit)` and `deriveKept(slice, [ctx.city.source, ...], empty, compute)` (or low-level `derive`)—never by calling `store.watch` or listening to `store/changed` or `store/batch` directly (`check:explicit`: `domain-watch`).
7. Every `Unit<S, V>` is a deterministic pure fold: fold per `(by, type, key)` path via `latest` winning by `(at, cid)` (retaining tombstones as placeholders), converge to the same view regardless of record arrival order, and return the exact input `state` reference on unrelated records. Every unit annotated `: Unit<...>` or passed to `projections.register(...)` must be exported from its module and passed to `checkUnit(unit, records, unrelated)` in the package's `test/`; unexported inline units are forbidden (`check:explicit`: `unit-tested`).
8. First-paint readiness never waits on the network, host, or WASM cold start: pre-WASM OPFS checkpoints hydrate snapshots immediately, and at startup an app may fire at most one non-blocking `void ctx.city.refresh().catch(() => undefined)`. Workshop `src/` code must never call `<unit>.settled()`, which awaits host `initialSync` and hangs reads/writes against a dead host (`check:explicit`: `no-market-settled`). When an action or local setup needs the initial local fold to finish, call `await localReady(slice)` from `@pol/app-kit`. Even when `city.refresh`, `garden`, `svc.*`, and `initialSync` hang forever, every model source must complete its local fold, populate local identity and city state, and clear its loading flag (`check:market`). On the UI surface, render `city.bar`, `city.line`, and real navigation/header chrome on frame 1 with slot-local `<SectionSkeleton />` inside unhydrated panes (never `return null`, `<PageSkeleton />`, `React.lazy`, or `<Suspense>`; `check:ui`: `no-blank-page-gate`, `no-client-lazy-suspense`).
9. Unchanged fields in derived snapshots preserve their previous object references: prefer `deriveKept` to handle unready fallback and `keepFields(was, next)` automatically; inside custom `derive`, compare with `keepFields(was, next)`, `keepSame(was, next)`, or `sameData(a, b)` from `@pol/app-kit` (comparing primitives, `Cid.equals`, `Uint8Array`, arrays, `Map`, `Set`, and plain objects directly without `JSON.stringify`).
10. Judge authority on both read and write: projections and derivations surface only records signed by current officeholders (`view.holders`) or event hosts; write actions check active office before writing and throw `refusal("...")` with the canonical source message (translated in the UI plugin via `withSaid`). Write actions never pre-block `me === ""`—they write straight to `ctx.store` so `store/no-identity` prompts on-demand sign-in ([docs/frontend-standards.md](frontend-standards.md), item 12). Pass `confirmed: true` only for city governance chain records and first-come-first-served handles.
11. Plugin entrypoints export only loader-recognized runtime bindings; keep internal `RecordType` schemas, constants, and helpers in sibling modules such as `src/records.ts` and `src/units.ts`:
    - `market/*/src/index.ts` exports only `name`, `inject`, `grants`, `types`, `Config`, `apply` (plus `export type`) (`check:explicit`: `entry-exports`).
    - `**/src/client/index.ts` exports only `name`, `inject`, `Config`, `apply` (plus `export type`) (`check:explicit`: `entry-exports`).
    - Never mix `export default` with named `apply` (`check:explicit`: `plugin-export-shape`); never mutate `globalThis` (`check:explicit`: `no-implicit-global`); never write `as any`, `as never`, or new `as unknown` casts (`check:explicit`: `as-any`, `as-never`, `as-unknown`).

## 3. Package Layout and Code Templates

### 1. Directory layout

```text
market/<name>/
  package.json        @pol-market/<name>, with pol manifest (name/title/summary/category/icon/color)
  CHANGELOG.md        updated at top only when the owner cuts a release; untouched in PRs
  src/
    types.ts          declareTypes([...]) declaring record types owned by this app (zumind 0168)
    records.ts        record(...) schema definitions (imported by tests via ./records)
    units.ts          pure fold units Unit<S, V>
    model.ts          pure types shared by object and UI layers (with Context["model.<name>"] augmentation)
    board.ts          projection derivations and write actions
    index.ts          object-layer entrypoint
    client/           pol-shipped apps only: UI plugin entrypoint, props-only components, package CSS
      index.ts
      page.tsx
      <name>.css
  test/
    units.test.ts     checkUnit order-invariance and unrelated-record identity tests
    board.test.ts     local read/write, offline pending, dead-host readiness, unauthorized-signer filtering
    client.test.tsx   slot mount and clean fiber dispose tests
```

### 2. Dual-surface `pol`-shipped app (reference: `market/bulletin`)

Pure projection unit (`src/units.ts`, simplified from `bulletinUnit`):

```ts
import { EMPTY_PATHS, entriesOf, type HeldRecord, type Item, latest, type Paths, type RecordType, type Unit } from "@pol/app-kit";
import type { NoticeBody } from "./records.ts";

export function noticeUnit(city: string, Notices: RecordType<NoticeBody>): Unit<Paths<HeldRecord>, readonly Item<NoticeBody>[]> {
  return {
    key: `notice.records:${city}`,
    reads: [{ to: city, type: Notices.type }],
    version: 1,
    init: () => EMPTY_PATHS,
    // draft is this batch's working FoldDraft; latest() copies the table at most once per batch
    apply(state, record, draft) {
      if (record.header.to !== city || record.header.type !== Notices.type) return state;
      return latest(state, record, (r) => r, draft);
    },
    view(state) {
      const out: Item<NoticeBody>[] = [];
      for (const { value } of entriesOf(state)) {
        const item = Notices.parse(value);
        if (item) out.push(item);
      }
      return out;
    },
  };
}
```

Object-layer model and entrypoint (`src/board.ts`, `src/index.ts`, matching `market/bulletin`):

```ts
// src/board.ts (excerpt)
const slice = ctx.projections.register(bulletinUnit(ctx.city.now().did, Notices));
const day = ctx.clock.day ?? cell(dayBounds(ctx.clock.now(), ctx.clock.zone()));
void ctx.city.refresh().catch(() => undefined);

let keys: ReadonlyMap<string, string> = new Map();
const board = deriveKept(slice, [ctx.city.source, day], EMPTY_BOARD, (data, view, [from, to]): Board => {
  // Synchronously compute `next` and record visible item keys for `takeDown` lookup
  return next;
});

const guardCoordinator = (): string => {
  const view = ctx.city.source.getSnapshot();
  const who = view.me ?? "";
  // Refusal carries the canonical locale source key translated at the UI boundary via `withSaid`
  if (who !== "" && !view.holders.coordinator.includes(who)) throw refusal("only coordinators may post notices");
  return view.did;
};

return {
  sources: { board },
  async post(text) {
    const trimmed = text.trim();
    if (trimmed === "" || [...trimmed].length > NOTICE_MAX) return false;
    await Notices.put(ctx.store, { key: newKey(ctx.clock.now(), trimmed), to: guardCoordinator(), body: { text: trimmed } });
    return true;
  },
  async takeDown(id) {
    await localReady(slice);
    board.getSnapshot();
    const key = keys.get(id);
    if (key === undefined) return false;
    await Notices.remove(ctx.store, { key, to: guardCoordinator() });
    return true;
  },
};
```

```ts
// src/index.ts
import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { boardOf } from "./board.ts";
import { Notices } from "./records.ts";
import { types } from "./types.ts";

export { types };
export const name = "bulletin";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["notice/post"] } };

export function apply(ctx: AppContext<(typeof PAGE_SERVICES)[number]>): void {
  ctx.provide("model.bulletin", boardOf(ctx, Notices));
}
```

UI plugin (`src/client/index.ts`, with both `"@pol-market/bulletin"` and `"@pol-market/bulletin/client"` registered in `packages/bundle-page/src/modules.ts`):

```ts
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { BulletinModel } from "../model.ts";
import { type BulletinFace, BulletinPage } from "./page.tsx";

export const inject = ["slots", "model.bulletin"];

export function apply(ctx: Context): void {
  const model: BulletinModel = ctx["model.bulletin"];
  const actions = withSaid({ post: model.post, takeDown: model.takeDown }, "bulletin");
  const face = (): BulletinFace => ({ hooks: model.sources, post: actions.post, takeDown: actions.takeDown });
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "bulletin", locale: "bulletin", inject: face }, BulletinPage),
  );
}
```

### 3. Third-party single-bundle data-tree app (`@pol/app-kit/tree`)

```ts
import { type AppContext, newKey, PAGE_SERVICES, type PageService } from "@pol/app-kit";
import { definePage, ui } from "@pol/app-kit/tree";
import { Notes } from "./records.ts";
import { types } from "./types.ts";
import { notesUnit } from "./units.ts";

export { types };
export const name = "memo";
export const inject = [...PAGE_SERVICES, "views"] as const;
export const grants = { keys: { types: ["memo/note"] } };

export function apply(ctx: AppContext<PageService | "views">): void {
  definePage(ctx, {
    state: { draft: "" },
    units: (reg, city) => ({ notes: reg(notesUnit(city, Notes)) }),
    render: (page) =>
      ui.page(
        { title: "Memo" },
        ui.field("Write a note", ui.input(page.state.draft, (draft) => page.set({ draft }))),
        ui.button("Publish", () =>
          page.run(async () => {
            await Notes.put(ctx.store, {
              key: newKey(ctx.clock.now(), page.state.draft),
              to: page.city.did,
              body: { text: page.state.draft.trim() },
            });
            page.set({ draft: "" });
          }),
        ),
        ui.list(...page.slices.notes.map((n) => ui.row({ title: n.body.text, end: ui.unsent(n) }))),
      ),
  });
}
```

## 4. Testing and Submission Workflow

Every app covers four verification categories under `test/`:
1. **Projection units**: call `checkUnit(unit, records, unrelated)` to prove order-invariant convergence and preserved state references on unrelated records.
2. **Model and offline dead-host readiness**: use `start(app, { offline: true, hangHost: true })` from `@pol/app-kit/testing` to verify immediate local readiness, `pending: true` offline writes, filtering of unauthorized signers, and non-hanging reads/writes against a permanently hung host.
3. **Components and screen snapshots**: props-only component tests and `test/screens/*.html` snapshot parity (`pol`-shipped apps).
4. **Mount and clean dispose**: mounting renders the page, and `dispose()` clears `activeUnits()`, views, and slot registrations down to zero.

```sh
node scripts/check-deps.ts --write     # sync package.json dependencies
npx vitest run market/<name>/          # run package tests
node scripts/check-market.ts <name>    # sandbox eval + dead-host readiness + cold visitor + clean dispose
npm run verify                         # full repo gate (check / typecheck / ui / deps / explicit / commits / market / test)
```

Leave package `version` fields and `CHANGELOG.md` files untouched in PRs; submit PRs with an English Conventional Commit title per [CONTRIBUTING.md](../CONTRIBUTING.md).
