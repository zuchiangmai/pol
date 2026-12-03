# `pol` Frontend Quality Standards (dsh-style React)

This standard governs all UI code on the `pol` device page: shell plugins, core plugins, and workshop apps. Every rule is written as a verifiable fact; rules enforced by `npm run check:ui` end with `check:ui: <rule>`. For step-by-step authoring guidance see [packages/ui/README.md](../packages/ui/README.md); canonical reference apps are `market/bulletin/` and `market/clock/`.

Basis: owner direction (2026-11-20, zumind 0160: build every app in dsh-style React with clean architecture, following the upstream framework first before inventing `pol`-specific mechanisms); DeepSeek Harness `0.2.2-rc.5` (upstream packages/client/AGENTS.md plus slot and renderer docs); zumind 0130, 0131, 0132, 0143, 0144.

Core principle: wherever dsh already defines a pattern (slot registration, data-to-component flow, slot naming, service naming, package layout), follow dsh verbatim. Add `pol`-specific machinery only for gaps dsh does not cover, and note why dsh omits it.

Every rule below is active today and applies to all new or modified UI code. Legacy exceptions live in `scripts/check-ui-exempt.json` (TS/JSX component rules) and `scripts/check-ui-css-exempt.json` (CSS token and color rules) with exact file, rule, and rationale; both ratchet tables may only shrink.

## 1. Structure

1. One app (or core plugin) per package, split into two surfaces: the object layer in `src/` (shared model and child-slot types in `src/model.ts`) and the UI plugin in `src/client/` (`index.ts` exporting only `inject` and `apply`), with tests in `test/`. The UI plugin injects `model.<app>`; when the model service disappears, the UI unmounts automatically. Core plugins follow the same layout; shell UI plugins live as one package per plugin under `packages/client/`.
2. Object layers never `import "react"`. Cross-app imports use `import type` only (`check:ui`: `react-in-object`).
3. DeepSeek Harness packages (`@deepseek-ai/dsh-client-*`) are imported only inside `@pol/ui` (`check:ui`: `dsh-import`).
4. `apps/web` is a thin boot carrier only. Never add pages or imperative DOM (`document.createElement`, `replaceChildren`, `h(...)`) to `apps/web/src/main.ts` or shell packages under `packages/client/` (`check:ui`: `web-page`, `hand-dom`).

## 2. Components

5. All UI code is strict `.tsx` and `.ts`; never add `.jsx` or `.js` (`check:ui`: `js-in-client`).
6. Components are props-only function components. Never reference inside a component:
   - `ctx`, whole service instances, or legacy `os` (`check:ui`: `view-os`);
   - DOM queries such as `document.querySelector` or `getElementById`—use a React `ref` (`check:ui`: `dom-query`)—or imperative DOM mutation such as `cloneNode` or `addEventListener` (`check:ui`: `imperative-dom`);
   - `innerHTML` or HTML string concatenation (`check:ui`: `inner-html`), or `dangerouslySetInnerHTML` outside a ratcheted exception with documented sanitization (`check:ui`: `dangerous-html`);
   - direct browser I/O (`fetch`, `localStorage`, `indexedDB`, camera/microphone)—wire those in the model or the UI plugin's `apply` and pass sources/actions via props (`check:ui`: `browser-in-component`).
7. Components never manage external subscriptions: never call `subscribe`, `watch`, or `onBatch` inside `useEffect`, and never use legacy `useTick` or `useFacts`. Data enters via selector hooks `useXxx(selector)` on props; `useSyncExternalStore` appears only inside `@pol/ui` (`check:ui`: `self-subscribe`, `old-tick`, `sync-store`).
8. Ephemeral UI state used by a single component uses `useState`; state shared across components or preserved across navigation (active tab, in-progress draft) uses a `defineStore` store declared at slot registration (mandatory for `pol`-shipped workshop apps registered into `main`, except `health` and `health-desk`; `check:ui`: `workshop-store`). Signed records are never copied into UI state.
9. Overlays (bottom sheets, dialogs, menus, pickers) use declarative React components from `@pol/ui-kit` (`packages/client/ui-kit`) controlled via open/close state; never call `os.sheet(html, ...)` (`check:ui`: `sheet-html`).
10. All user-facing text passes through `t` supplied by the slot's `locale` (`check:ui`: `bare-han`), keeping canonical Chinese source keys verbatim and pairing every new string with an English translation in `packages/locale/src/locale/l10n/added.json` (`check:ui`: `untranslated-en`). Traditional Chinese converts glyph forms from Mainland terminology only (zumind 0155). Avoid click-to-collapse disclosure chrome; write copy in plain product language (owner, 2026-11-20).
11. Interactive controls use semantic `<button>` or `<a>` elements; icon-only buttons carry an accessible label, and form controls have associated labels.

## 3. Data

12. A model exposes only two kinds of members to its UI:
    - **Sources**: `{ getSnapshot(): T; subscribe(listener): () => void }` (`Source` from `@pol/app-kit`, backed by `cell` or `derive`). Between changes `getSnapshot()` returns the exact same reference, and the `Source` instance itself never swaps.
    - **Actions**: async functions. Refusals throw canonical source text via `refusal(...)`, translated at the UI boundary with `withSaid`.
    - Record-writing actions never pre-check `if (!me)` before writing: they write directly to `ctx.store`, which emits `store/no-identity` so the shell prompts sign-in/creation on demand before rejecting with `auth` (owner, 2026-11-20). Read-only actions are unaffected.
13. Reading records goes through `ctx.projections.register(unit)` and `deriveKept()` / `derive()`, never direct `store.watch` in domain code (`check:explicit`). Pure folds (`Unit<S, V>`) verify order-invariance with `checkUnit`. Record-driven refreshes read local state only without querying the host; unchanged snapshot branches keep stable references so selector hooks skip re-renders.
14. Local-first (zumind 0143): offline pages open immediately, show cached records (hydrated before WASM from OPFS DRISL checkpoints), and accept new writes marked `pending` (rendered with the unsent indicator). Boot is cache-driven: devices with cached `pol.city` dismiss `#landing` at `0 ms` on every route; uncached devices play `#landing` descent on `/` and show only a `200 ms`-delayed `2px` `#boot-bar` hairline on direct deep links (never a solid loading curtain). Every new user-facing feature includes an offline test.
15. All state has an explicit owner on a service, model, or slot registration—never module-scope mutable state, singletons, or `globalThis`.

## 4. Slot Registration

16. UI enters the page exclusively via `ctx.slots.register` and `ctx.slots.inject` inside a UI plugin's `apply`, automatically torn down on fiber dispose. Apps register into `main` keyed by short name; shell pages use `shell.<name>`; overlays register into `shell.overlay`; only `ui-layout` registers into `root` (`check:ui`: `root-entry`). Routes are claimed via `ctx.layout.page` in the owning page plugin. Client slot entries never use `React.lazy` or `<Suspense>` (`check:ui`: `no-client-lazy-suspense`; `no-suspense-null`). Every first-party page and settings sub-panel unconditionally renders both shell status slots (`city.bar`—passing `goBack` on sub-routes or `flow: true` on multi-step wizards—and `city.line`) and real navigation/header chrome on frame 1 with zero layout shift (`CLS < 0.01`), using slot-local `<SectionSkeleton />` (`100 ms` delay) inside unhydrated panes—and keeping role-gated workbenches in a safe read-only shell until `cityReady`—rather than returning `null` or swapping outer chrome for `<PageSkeleton />` (exempting desk, third-party `ui-tree`, invite `Handing`, and health; `check:ui`: `page-shell`, `no-blank-page-gate`).
17. Extension slots offered to other apps are declared in `children` at registration as `<app>.<slot>` and typed via `SlotMap` module augmentation in `src/model.ts`.
18. Filling another plugin's slot uses `ctx.slots.inject(slotName, () => ctx.slots.register(...))`.
19. Retired migration shims must never return: `os`, `ViewOs`, `renderView`, `ctx.isolate("slots")`, `ctx.ui` (`check:ui`: `view-os`, `render-view`, `isolated-slots`, `ctx-ui`).

## 5. Visual Design & Parity

20. Design follows dsh-style React and this standard. Legacy V0.2 markup, class names, and `[data-home]` buttons (`check:ui`: `no-data-home`) are technical debt, not design precedent (owner, 2026-11-20). Do not invent unapproved UI affordances (buttons, entry points, banners) without owner sign-off.
21. Every screen maintains deterministic HTML snapshots under `test/screens/` over shared fixtures. Pure refactors keep snapshots byte-identical; intentional visual changes update snapshots in the same commit and are verified across mobile/desktop widths and light/dark themes.

## 6. Verification & Cleanup

22. `npm run verify` passes completely (`check:ui` + `check:market`), and `check-*-exempt.json` tables only shrink.
23. User-facing plugins include loader integration tests proving clean unmount when the row fiber disposes (reference: `apps/cli/test/samples.test.tsx`).
24. Package `version` fields and `CHANGELOG.md` files are never modified in PRs; the owner bumps them at release time.
25. Handoff reports state what was built and how it was verified, what remains unverified, any out-of-scope files touched, and what legacy code was deleted or explicitly deferred.
26. Rewriting a surface deletes the superseded code, tests, dead slot contracts, unused CSS/strings, and exemption rows in the same change (`git grep` for removed symbols and update docs), committing each self-contained step cleanly (owner, 2026-11-20).

## 7. Stylesheets & Cascade Layers

27. Component-specific styles live alongside the package that renders them (`import "./x.css"`). Shared primitives live in one canonical place without duplication: design tokens in `@pol/ui-theme/tokens.css`, base element resets and shell utilities in `@pol/ui-layout`, and shared workshop styles in `@pol/ui-kit/kiln.css`. `apps/web` holds zero page stylesheets (`check:ui`: `web-style`), and client CSS uses defined `--ui-*` tokens rather than undefined variables or raw hex/rgb/hsl colors (`check:ui`: `undefined-ui-var`, `raw-css-color`).
28. Cascade precedence never relies on stylesheet import order: shared stylesheets declare `@layer tokens, base, v02, parts;` at the top, while per-package stylesheets remain unlayered so package rules deterministically override shared layers without specificity wars.
