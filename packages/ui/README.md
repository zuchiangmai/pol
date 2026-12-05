# `@pol/ui`: Building a dsh-style Application

React rendering and slot bridge for the `pol` device page (zumind 0144, 0160). Every UI surface follows DeepSeek Harness (dsh): a single React tree owns the page, each surface is a props-only component registered into a dsh slot, and data reaches components exclusively through reactive `Source` hooks. Wherever dsh provides a mechanism, `pol` uses it directly; `pol` adds custom glue only where dsh has none.

See [docs/plugin-guide.md](../../docs/plugin-guide.md) for object-layer and projection rules, and [docs/frontend-standards.md](../../docs/frontend-standards.md) for UI gates enforced by `npm run check:ui` and `npm run check:explicit`. Two canonical reference apps illustrate every pattern below:
- **Bulletin** (`market/bulletin/`): pure `bulletinUnit` fold + `deriveKept` + `ctx.slots.register` (records, form actions, unsent badge).
- **Clock** (`market/clock/`): browser capabilities wired inside the UI plugin's `apply`, with overlays built on `@pol/ui-kit` `Sheet`.

## Package Shape

Each app lives in one dual-surface package (`"."` for the object layer in `src/`, `"./client"` for the UI plugin in `src/client/`):

```text
market/<app>/
  package.json        pol manifest; exports "." and "./client"
  src/
    index.ts          object layer: runs behind app facade, calls ctx.provide("model.<app>", model)
    model.ts          shared types: model, snapshots, Context["model.<app>"] augmentation
    board.ts          model implementation: sources and actions (log.ts in clock)
    client/
      index.ts        UI plugin: named-exports only inject and apply
      page.tsx        props-only React components
      <app>.css       unlayered package stylesheet imported by page.tsx
  test/
```

| Surface | Runtime Environment | Capabilities | Reference |
|---|---|---|---|
| Object layer `src/` | Pure dsh native module sharing platform modules via app facade (zumind 0193, 0194) | Signed records, device `ctx.data`, host `svc.*`; zero DOM, network, or ambient clock | `market/bulletin/src/index.ts`, `board.ts` |
| Shared types `src/model.ts` | Type-only (plus shared constants) | Sole contract between `src/` and `src/client/`; zero cross-surface runtime imports | `market/bulletin/src/model.ts` |
| UI plugin `src/client/` | Trusted page bundle shipped with `pol` | Registers React slot components and adapts browser APIs | `market/bulletin/src/client/index.ts`, `market/clock/src/client/index.ts` |

- At build time, `scripts/shipped-catalog.ts` compiles the built-in app catalogue into the page via `virtual:pol-shipped`; `npm run build:market` outputs the build directory market/dist/ only, and importing `src/client/` into the app bundle fails the build (`scripts/build-market.ts`).
- `fills` in the built-in catalogue is statically extracted at build time from `ctx.slots.register({ name })` in `src/client/index.ts` (literal strings, static templates, or literal tuple tables); unreadable slot names fail the build, and opening an app activates installed companion apps (`packages/apps/src/index.ts`).
- Both surfaces of official apps ship as native dynamic modules with the page: register both `"@pol-market/<app>"` and `"@pol-market/<app>/client"` in `packages/bundle-page/src/modules.ts` so Vite splits them into on-demand route chunks.
- Do not add app UI rows to static bundles: `@pol/apps` dynamically inserts row `app-<id>-ui` (`@pol-market/<app>/client`, `inject: ["model.<app>"]`) when a `pol`-published app is installed, and tears it down automatically when the app or its model unmounts. Uninstalled apps download neither chunk.
- Apps published outside `pol` run in Worker sandboxes where the facade rejects `provide("model.*")`; third-party apps supply checked data trees (`ctx.views.register("app.page", ...)` or companion slots) rendered by `@pol/ui-tree`.

## Authoring the Model

A model exposes only **sources** and **actions** (`Model` from `@pol/app-kit`):

```ts
export interface BulletinModel {
  readonly sources: { readonly board: Source<Board> };
  post(text: string): Promise<boolean>;
  takeDown(id: string): Promise<boolean>;
}
```

- **Sources & projections**: register pure `Unit<S, V>` folds on `ctx.projections.register(unit)` (`market/bulletin/src/units.ts`) and derive view sources with `deriveKept(slice, [ctx.city.source, ...], empty, compute)`; use `cell(initial)` from `@pol/app-kit/source` for local reactive cells. Never call `ctx.store.watch` in domain code (`npm run check:explicit`).
- **Reference stability**: preserve unchanged snapshot branches so selector hooks skip unnecessary re-renders; `deriveKept` handles unready fallback and `keepFields(was, next)` automatically (`market/bulletin/src/board.ts`).
- **Order-invariance**: fold deterministically by `(at, cid)` via `latest()` and verify every `Unit` with `checkUnit(unit, records, unrelated)`.
- **Local-only re-reads**: fire at most one non-blocking `void ctx.city.refresh()` on start; subsequent updates flow from `ctx.city.source` and `ctx.projections` without querying the host.
- **Actions**: async functions throwing canonical refusal strings via `refusal(...)`, translated at the UI boundary with `withSaid`.
- **Local-first**: offline writes succeed locally with `pending: true` and render an unsent badge—never block writes when offline.
- **Home-screen tile**: optional `tile` source (`{ waiting, label, unread }`); `@pol/ui/renderer` observes `model.<app>` directly and exposes `useTile(appName)` on the root scope.
- **Home-screen widget**: a `pol`-shipped app's UI plugin may register widgets into the home's list slot `desk.widget`, each under the ID `<app>/<widget>` with its name as the `label` and an `order` (`ctx.slots.inject("desk.widget", () => ctx.slots.register({ name: "desk.widget", id: "<app>/<widget>", label: () => sentence("<app>", "<Name>"), order: 0, locale: "<app>", inject: () => ({ ...face, widget }) }, Widget))`, reference: `market/plaza/src/client/index.ts`). The face's `widget` (`DeskWidget` in `@pol/ui-widgets/model`) says its `shape` (`small`, `medium`, `large`, `wide` or `row`), what it shows (`what`), the home's page it stands on until the person edits the home (`page`: `events`, `share`, `city` or `admin`; none keeps it in the 添加小组件 sheet only) and whom it is for (`for`). The home of cards (`@pol/ui-widgets`, `src/home.ts`), a plugin of its own that offers the theme 卡片 and draws at "/" while it is chosen, reads the apps' looks and what a press on a tile does from the desk's `model.desk` (`@pol/ui-desk/model`), keeps the person's pages in the roster's arrangement (`AppsService.arrangeHome`), so it goes to their other devices, and draws each widget with owner props: the `size` to draw at, its app's `mark` and its own `name`; on a phone a page of 4×6 cells (`small` 2×2, `large` 4×4, the others 4×2) before the icons, on a computer (wider than 760px) a page of 4×3 cells (`small` 1×1, `medium` 2×1, `large` 2×2, `wide` 3×1, `row` 4×1) with the apps in a Dock. The home draws no words over or under a widget: the widget draws its head inside itself with `DeskHead` (the app's picture, then the widget's name; no words stand for the app), composes `DeskCard`, `DeskCardLead`, `DeskCardRows` and `DeskMore` from `@pol/ui-kit/desk-card`, and never sizes itself (its place is a size container). A long press on a widget, or its context menu, edits the home; Escape, 完成 or a press on a page's bare ground ends it. The passport's and the 数据舱's widgets (`passport/…`, `vault/…`) are drawn though those apps have no tile. `@pol/apps` mounts the UI plugin of an app whose `fills` include `desk` while a signed-in person is on the home; the app keeps its tile.
- **Model service & progressive shell**: `ctx.provide("model.<app>", model)` validates `sources` and the official app's name, providing Cordis service `model.<app>` on the app's fiber (or `domain.<name>` for shared read-only domain sources) until unmount. Keep newly added snapshot fields optional; while projection data is still hydrating, first-party pages render real `city.bar`, `city.line`, and navigation chrome on frame 1 with `<SectionSkeleton />` (`@pol/ui-kit/page-state`) inside the unhydrated content pane rather than returning `null` or replacing outer chrome with `<PageSkeleton />` (`check:ui`: `no-blank-page-gate`).

## Authoring the UI Plugin

Export named `inject` and `apply` only from `src/client/index.ts`. Slot registrations stay strictly synchronous per dsh: never use `React.lazy` or `<Suspense>` in `src/client/` (`check:ui`: `no-client-lazy-suspense`); when deferring a heavy shell route chunk, register a synchronous shell frame first and swap the `ctx.slots` registration once background `import()` resolves:

```ts
export const inject = ["slots", "model.bulletin"];

export function apply(ctx: Context): void {
  const model = ctx["model.bulletin"];
  const actions = withSaid({ post: model.post, takeDown: model.takeDown }, "bulletin");
  const face = (): BulletinFace => ({ hooks: model.sources, post: actions.post, takeDown: actions.takeDown });
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "bulletin", locale: "bulletin", inject: face, store: bulletinStore }, BulletinPage),
  );
}
```

- Register pages into `main` keyed by the app's `SHORT_NAME` (shell pages use `shell.<name>`; overlays use `shell.overlay`; `root` belongs solely to `ui-layout`).
- Every `Source` under `hooks` in `inject()` becomes a `use<Name>(selector)` prop hook; other fields pass straight through as props.
- **Wire browser capabilities inside `apply`** (`fetch`, `localStorage`, `navigator.connection`, `performance`, downloads, clipboard, media devices) and pass pure sources/actions to components (`market/clock/src/client/index.ts`).
- Declare child extension slots in `children` (`<app>.<slot>`) and augment `SlotMap` in `src/model.ts`.

## Component Props

Type props-only `.tsx` components with `MainProps<Face, "<domain>">` from `@pol/ui` (dsh `ComposedProps`):

| Group | Props | Provided By |
|---|---|---|
| Standard root hooks & actions | `useMe`, `useCity`, `useApps` (localized titles), `useLink`; keyed `useName(did)`, `useFile(cid, mime)`, `useTile(app)`; actions `go(path)`, `toast(msg, error?)` | `@pol/ui` via `ctx.slots.provideRoot` (`packages/ui/src/standard.ts`) |
| Slot owner props | `sub` (sub-path after `/<app>/`) | `ui-layout` |
| App sources & actions | `useBoard(selector)`, `post`, `takeDown`, ... | `inject` factory at registration |
| Localization | `t` | `locale` domain at registration |
| Ephemeral UI state | `useStore`, `actions` | `store` (`defineStore` from `@pol/ui/helpers`, instantiated inside `apply`) |
| Child slots | `renderSlot` | `children` declared at registration |

- Never subscribe via `useEffect`, `useSyncExternalStore`, `ctx`, `os`, DOM queries, or HTML strings inside components; pass hooks, actions, and `t` down to child components as props.
- Render shell chrome unconditionally via `renderFactorySlot("city.bar", { title, picture: { art } })` (passing `goBack` on sub-routes or `flow: true` on step wizards; supports `Cmd+K` / `Ctrl+K` quick switcher) and `renderFactorySlot("city.line", {})` (sync/offline status bar); desk uses `renderFactorySlot("city.button", {})`.
- Same-origin `<a href="...">` links intercept client-side navigation automatically; programmatic navigation calls `go(path)` (never `[data-home]`).

## Instant-Shell & Progressive UI

Every first-party page (workshop apps, core plugins, and settings sub-panels) paints its real frame on frame 1 and streams records into the content pane as OPFS checkpoints and local projections settle:

```tsx
export function SamplePage({ useBoard, renderFactorySlot, t }: SampleProps): ReactNode {
  const loaded = useBoard((b) => b.loaded);
  const items = useBoard((b) => b.items);
  return (
    <div className="frame">
      {renderFactorySlot("city.bar", { title: t("示例"), picture: { art: "board" } })}
      {renderFactorySlot("city.line", {})}
      <header className="sample-head">{/* real tabs / filters / actions visible on frame 1 */}</header>
      {loaded ? <SampleList items={items} /> : <SectionSkeleton variant="rows" rows={5} label={t("示例")} />}
    </div>
  );
}
```

- **Slot-local skeletons only**: place `<SectionSkeleton variant="rows" | "cards" | "gallery" | "reader" />` (`@pol/ui-kit/page-state`) inside the unhydrated content pane. Its built-in `100 ms` delay keeps cached/OPFS hits flash-free. Never `return null` from a page component and never replace outer chrome with `<PageSkeleton />` (`check:ui`: `no-blank-page-gate`).
- **Role-gated workbenches**: while `!cityReady`, keep the outer frame and navigation rail visible in a safe read-only state (hide mutation buttons) with `<SectionSkeleton />` in the body; render `<EmptyState>` only after roles settle and deny access.
- **Zero `CLS` & zero `Suspense`**: keep header, tab bar, and rail geometry identical between `loaded: false` and `loaded: true`, and never wrap client slots in `React.lazy` / `<Suspense>` (`check:ui`: `no-client-lazy-suspense`).
- **Cache-first boot**: devices with cached `pol.city` dismiss `#landing` at `0 ms` on every route; uncached devices show `#landing` descent on `/` and a `200 ms`-delayed `2px` `#boot-bar` hairline on direct deep links (zero solid loading curtains).

## Cross-App Extension Slots: `events.*`

`@pol-market/events` exposes typed child slots (`EventsPlaces` in `market/events/src/model.ts`, registered in `market/events/src/client/index.ts`). Consumers `import type` only and register into `ctx.slots.register({ name: "events.<slot>", ... }, Component)`:

| Slot | Placement | `owner` Payload |
|---|---|---|
| `events.strip` | Compact app badge on manage view and live/past public event page | `EventSlotOwner` |
| `events.next` | Stage-appropriate next-step card (prep or recap) | `EventSlotOwner` |
| `events.promote` | Promotion / sharing channel row | `EventSlotOwner` |
| `events.recap` | Post-event artifacts on recap and public views | `EventSlotOwner` |
| `events.toolbox` | Per-capability toggle/config row on create & settings views | `EventSlotOwner` |
| `events.banner` | Top role banner (review status, room approval, co-host notes) | `EventSlotOwner` |
| `events.duties` | Pending role count on Events home | `{ city, role }` |
| `events.guest` | Attendee entry on host/co-host roster (`owner.at`: `"detail"` allows actions; `"row"` and `"feed"` allow at most one read-only badge without full-table scans) | `EventGuestOwner` |
| `events.out`, `events.new` | External links and creation entry points on Events home | `{ sub }`, `{ sub, scope, review }` |

`EventSlotOwner` carries `{ event: { city, event }, sub, phase, surface, role, from }`. Empty or errored slots (`[data-slot-error]`) collapse cleanly. For round-trip navigation across apps, use `withFrom(target, returnPath)` and `readSafeFrom(location.search, fallback)` from `@pol/contract/routes`.

## Overlays, Localization, and Files

- **Overlays**: `<Sheet>` (`@pol/ui-kit/sheet`) and `<ReasonSheet>` (`@pol/ui-kit/reason-sheet`)—never `os.sheet(html)`.
- **Localization**: pass every user-facing string through `t` with its verbatim canonical source key (falling back to shared `os` domain) and add English entries to `packages/locale/src/locale/l10n/added.json`. Language switches swap `t` without unmounting component state.
- **Formatting & time zones**: `fmt` from `@pol/ui/helpers` and `zoneSuffix` from `@pol/ui-kit/zone-picker`.
- **Files**: read object URLs via `useFile(cid, mime)`; write blobs in the object layer via `ctx.files.put(bytes, mime)` and handle DOM file picking/thumbnails in `src/client/` `apply`.
- **Common UI kit parts**: `<Unsent pending={...} />` (`@pol/ui-kit/unsent`), `<ButtonLink href={...} variant="primary">` (`@pol/ui-kit/button`), `<Chevron>` (`@pol/ui-kit/chevron`); disable online-only actions when `useLink((l) => l === "down")`.

## Testing

| Layer | Harness & Pattern | Reference |
|---|---|---|
| Model | `start(app)` from `@pol/app-kit/testing` → `device.model<M>("<app>")`, `seed`, `online(false/true)`, spy on `city.refresh` | `market/bulletin/test/board.test.ts`, `market/clock/test/log.test.ts` |
| Component | `standardKit()` and `hookOf(sourceOrVal)` from `@pol/ui/testing` | `market/bulletin/test/page.test.tsx` |
| Screen snapshots | Deterministic HTML parity against `test/screens/*.html` (`process.env.TZ = "UTC"`) | `market/bulletin/test/screens.test.tsx` |
| UI plugin | Boot `@pol/ui/renderer` + `locale`, frame with `framed(root)` from `@pol/page-testing`, provide `ctx.provide("model.<app>", model)`, assert `hasMainEntry(root, "<app>")`, `open("<app>", sub)`, clean fiber dispose, and `vi.stubGlobal` for browser APIs | `market/bulletin/test/client.test.tsx`, `market/clock/test/client.test.tsx` |
| Full composition | Boot `page` profile via loader, install bundled app as `pol`, navigate with `ctx.layout.go("/<app>")`, test offline pending & clean uninstall | `apps/cli/test/samples.test.tsx`, `apps/cli/test/root.test.tsx` |

Pin DOM tests with `// @vitest-environment happy-dom` and `vi.hoisted(() => globalThis.localStorage?.setItem("pol.langs", JSON.stringify(["zh-Hans"])))`. Run `npm run verify` (and `npx vite build` under `apps/web` when touching build/page wiring) before opening a PR.

## Health & Shell Surfaces

- `market/health` uses the same dual-surface split while keeping its encrypted OPFS SQLite database, lab-sheet OCR, Apple Health import, and WHOOP sync inside `src/client/wire.ts` (lazy-loaded on first visit inside `.ui-root.v02`).
- Shell pages live in `packages/client/` (`ui-notes`, `ui-city`, `ui-desk`, `ui-widgets`, `ui-identity`, `ui-tree`); core city plugins (`app-hall`, `app-log`, `app-push`, `app-workshop`, `app-passport`, `app-services`, `app-vault`, `upgrade`, `garden`) mount their own `src/client/` pages and `ctx.layout.page` routes.
- Leave `version` and `CHANGELOG.md` untouched in PRs; write concise English commit messages without attribution trailers, and pin exact versions when adding any npm dependency.
