# Frontend Standards (dsh React)

Canonical reference: `market/bulletin/src/client/`. Mechanical rules are enforced by `npm run check:ui`.

## UI Architecture & Rules

1. **Slot & model wiring**: UI plugins in `src/client/index.ts` inject `slots` and `model.<name>` (plus `layout` for `ctx.layout.page`), wrap actions with `withSaid` from `@pol/ui/helpers`, and register into `main` via `ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "<app>", locale: "<app>", store }, Page))`. Use `defineClient` from `@pol/ui/helpers` when standard single-slot wiring fits.
2. **Props-only components & stores**: Components receive selector hooks (`useBoard(selector)`), actions, `renderFactorySlot`, and `t` via props—never `ctx`, `useEffect` subscriptions, DOM queries, or direct browser I/O. Use `useState` for local ephemeral input state and `defineStore` (from `@pol/ui`) passed at slot registration for shared or navigation-persisted UI state (required for shipped workshop apps in `main`). Never copy signed records into UI state.
3. **Instant-shell frame 1**: Render `renderFactorySlot("city.bar", { title })`, `renderFactorySlot("city.line", {})`, and primary header/layout chrome unconditionally on frame 1 (zero `CLS`). Use slot-local `<SectionSkeleton />` (`@pol/ui-kit/page-state`) inside unhydrated panes; never `return null`, `<PageSkeleton />`, `React.lazy`, or `<Suspense>`. Keep role-gated controls hidden until roles settle.
4. **Accessibility & overlays**: Use semantic `<button>` / `<a>`, accessible labels on icon-only controls and inputs, and declarative `@pol/ui-kit` components for sheets/dialogs/menus.
5. **i18n**: Pass every user-visible string through `t(...)` (using canonical Chinese source keys or translated keys matching `packages/locale/src/locale/l10n/packs/en.json` so `check:ui` `bare-han` and `untranslated-en` pass, including `package.json` `pol.title` and `pol.summary`).
6. **CSS tokens & layers**: Keep app CSS beside the package (`import "./<name>.css"`), **unlayered** (no `@layer`), using only defined `--ui-*` custom properties from `packages/client/ui-theme/src/tokens.css` (zero raw hex/rgb/hsl color literals or undefined `--ui-*` vars).
7. **Clean disposal**: Verify in `test/client.test.tsx` (or via `inspectWorkshopApp`) that disposing the plugin fiber leaves zero leaked units or slot registrations.
