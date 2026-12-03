# @pol/ui-notes

This package manages its own semver independently of other packages.

## 0.1.14 — 2026-11-25

- Redesign `MissingPage`: remove the pseudo-app-icon top bar and white card border in favor of a single-focus centered canvas on the paper background (standalone path pill, plain-language heading and explanation, and context-aware "Go back / Back to Desk / Open Workshop" actions), and update screen snapshots.

## 0.1.13 — 2026-11-25

- Replace bare "Opening…" text on missing pages and default-app wait screens with `<PageSkeleton>` and centered `<EmptyState>`, updating screen snapshots.

## 0.1.12 — 2026-11-25

- Support uninstalled deep links carrying only an app `id` (`/app/<ID>/…`) in `MissingPage` and `appWait` as the fallback view when Workshop is absent.

## 0.1.11 — 2026-11-24

- Remove the retired `v02` layer from `@layer` declarations.

## 0.1.10 — 2026-11-24

- Add the pure projection unit `notesUnit` to replace transitional `sliceUnit` usage, with `checkUnit` order-independence unit tests.

## 0.1.9 — 2026-11-24

- Drive the notes list via `ctx.projections.register` and identity-change events, removing direct `store.watch` listeners.

## 0.1.8 — 2026-11-24

- Import locale helpers, dictionaries, and permission copy from `@pol/locale`; no behavioral changes.

## 0.1.7 — 2026-11-24

- Import constants and pure helpers from `@pol/contract/routes` and `@pol/ui/helpers` instead of referencing `@pol/ui-layout` or `@pol/ui-city` code; no behavioral changes.

## 0.1.6 — 2026-11-24

- Import `appId` from `@pol/contract/market` instead of referencing device kernel code; no behavioral changes.

## 0.1.5 — 2026-11-22

- Switch client plugin tests to `framed` from the new `@pol/page-testing` package (previously `@pol/ui-layout/testing`) and add it to `devDependencies`; test-only change.

## 0.1.4 — 2026-11-21

- Point the status-badge comment on note rows to `city.css` in `@pol/ui-city`.

## 0.1.3 — 2026-11-21

- Move styles for the single-row note list (`ul.records`) into `src/notes.css` (`parts` layer, imported by `notes-page.tsx`; previously in `style.css` of `apps/web`).

## 0.1.2 — 2026-11-21

- Import `@pol/ui-kit/kiln.css` in both Notes and MissingPage for `.btn` and `.acts` design styles.

## 0.1.1 — 2026-11-21

- Rewrite in `dsh` style (P2): implement Notes (`/notes`) and the fallback page (`shell.missing` for unknown paths, legacy V0.2 URLs, and uninstalled legacy apps) as pure props-driven components (`notes-page.tsx`, `missing-page.tsx`) registered on `main` via `ctx.slots.register`, dropping `@pol/ui/dom-page`, all imperative DOM code, and this package's exemption entry.
- Notes model (`notesModel` in `notes.ts`): expose the notes list as a local-only source (scoped solely to `pol/note` via `ctx.store.watch`), serializing reads so concurrent mutations queue at most one follow-up pass while preserving unchanged object references; writing a note works offline, badging unsent items as "Unsent" and city rejections as "Rejected", and surfacing localized errors via `withSaid` beneath the input. Persist in-progress draft text in the registration `store` (`draft.ts`) across navigation, and redirect to Desk when signed out.
- Model waiting on uninstalled app routes as a source (`appWait` in `missing.ts`): track target app, installation status, whether it may still auto-install (a city default app when defaults have not yet run locally), and whether `APP_WAIT_MS` has elapsed, keeping timers alongside `apply` rather than inside React components and resetting only on route changes rather than every re-render. Automatically hand off to the app's own page once installed.
- Render page headers with `@pol/ui-kit/page-bar`. Intentional markup updates (committed alongside `test/screens/`): leave trailing city badge and status line slots empty until `ui-city` lands `city.bar` and `city.line`; add explicit `type="button"` on buttons, `aria-label` on the note input, and `dir="auto"` on note bodies; and omit both the list and "No records yet" until the initial read completes instead of toggling `hidden`.
- Delete `listNotes` and its tests, the three imperative DOM pages and `Kit` helper in `missing.ts`, and `@pol/ui-city/chrome` imports; add `@pol/app-kit`, `@pol/ui-kit`, and `react`.
- Add tests covering the model (live device store reads, writes, offline unsent state, external writes, signed-out state), `appWait` (immediate missing state for non-default apps, `APP_WAIT_MS` timeout for defaults, route-change reset, installation handoff, clean disposal), mock-source components, screen snapshots, layout mount/unmount, and full `page`-profile integration (`apps/cli/test/notes.test.tsx`).

## 0.1.0 — 2026-11-20

- Initial package (`ui-notes` row, granted only `pol/note`). Lift the existing imperative DOM views unchanged from `apps/web`: Notes (`/notes`, formerly `notes` in `main.ts` and `notes.ts`, storing draft text on the plugin instance rather than module state) and the fallback view for unknown routes, legacy URLs, and uninstalled apps (`missing.ts`, formerly `shell/pages.ts`), registered as `shell.missing` on `main` via `@pol/ui/dom-page` whenever `ctx.layout` has no matching route. Migrate accompanying tests (moving the Workshop round-trip install redirect test alongside `cameForApp` to `@pol/ui`).
