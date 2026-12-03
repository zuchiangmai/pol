# @pol/ui-kit

This package manages its own semver independently of other packages.

## 0.1.24 — 2026-11-26

- Add an optional `actions` prop to `PageBar` for primary page actions rendered on the right after the title and before the city indicator (`.v2bar-acts`), and export `BarActions` so top bars that do not start with a back button (such as `ui-city`'s app switcher) place actions in the same spot (used by Archive for `<City> | Mine` and "Add item").

## 0.1.23 — 2026-11-26

- Clean up outdated `.v02` comments on the `scopeHost` portal mount helper.

## 0.1.22 — 2026-11-25

- Add press-spring feedback and enter/exit transitions to `Button`, `Popover`, `Menu`, and `Sheet` (`Sheet` applies translation/scale only in entry keyframes without `forwards`, preserving the resting no-`transform` invariant), honoring `prefers-reduced-motion: reduce` throughout.

## 0.1.21 — 2026-11-25

- Remove the bordered white card frame around `<EmptyState>` so it sits directly on the page canvas slightly above optical center, and stretch `.v2page > .body` vertically to fill remaining height when displaying a full-page empty state.

## 0.1.20 — 2026-11-25

- Add `./page-state` components: a text-free `<PageSkeleton>` with a delayed 160ms fade-in across four geometric presets (`page`, `workbench`, `gallery`, `reader`, supporting light/dark themes and reduced motion) and a centered `<EmptyState>` status view.

## 0.1.19 — 2026-11-24

- Remove the retired `v02` layer from `@layer` declarations.
- Forward `onOpenAutoFocus` on `Sheet` so callers can explicitly target initial focus when a drawer opens.

## 0.1.18 — 2026-11-24

- Remove the unused `@pol/device` dependency from `package.json`.

## 0.1.17 — 2026-11-24

- Use template literals instead of string concatenation in the time-zone picker to satisfy Biome.

## 0.1.16 — 2026-11-24

- Move the data-tree renderer `@pol/ui-kit/tree` (`TreeView`, `Icon`, `Qr`, `Sigil`) in from `@pol/ui`; no behavioral changes.

## 0.1.15 — 2026-11-22

- Import icon, QR, and sigil graphic helpers from the contract package `@pol/contract/view` (previously in the device kernel) so `@pol/ui-kit` no longer depends on the kernel.

## 0.1.14 — 2026-11-22

- Declare the previously implicit direct dependency `@pol/ui-theme` in `package.json`. Manifest-only change; installed packages remain identical (previously pulled in transitively).

## 0.1.13 — 2026-11-21

- Place the city status line directly beneath the top bar in `ShellPage` at full bar width (aligned with the city indicator on the right) rather than inside the body container, and prepend the mini city signpost (device pixel, road, city) to `Unsent`.

## 0.1.12 — 2026-11-21

- Rename the app display name from legacy "Yard" to "Garden" across UI copy, descriptions, and comments (per 2026-11-21 maintainer decision).

## 0.1.11 — 2026-11-21

- Scope Workshop/Publish card-box rules to `div.app` so app badges in page top bars (`span.dot.app`) are no longer stretched to `52×54` (audit S11).
- Move shell page and top-bar rules (`.v2page`, `.v2bar`, `.sq`, `.dot`, `.body`, and in-page buttons) from `apps/web/src/desk.css` into the `parts` layer of `page-bar.css`, writing the button rule as `.v2page .btn.btn` to match two-class design button specificity without relying on source order.
- Move the RTL back-arrow flip rule (`[dir=rtl] .v2bar > .sq svg`) into `page-bar.css`.
- Consolidate shared Workshop design classes into `src/kiln.css` (exported as `@pol/ui-kit/kiln.css` in the `parts` layer, imported by consumers including `page-bar` for `.app` badges), along with shell additions (`a.btn`, `.empty`, and RTL breadcrumb arrows).
- Delete the duplicate `tokens.css` (identical to the copy in `apps/web`) and switch components to `import "@pol/ui-theme/tokens.css"` as the single source of design tokens.

## 0.1.6 — 2026-11-21

- Remove stale references to deleted `render.ts` in `figures.tsx` comments; comment-only change.

## 0.1.5 — 2026-11-21

- Point `avatar-art.ts` comments to Garden's own `Avatar` (`market/garden/src/model.ts`) instead of the deleted `card-core.ts` in `packages/ui`; comment-only change.

## 0.1.4 — 2026-11-21

- Remove references to the deleted transitional `DomPage` wrapper (`.dom-page`) from `page-bar.css` comments; rules unchanged.

## 0.1.3 — 2026-11-21

- Add `./page-bar` export: shell page top bar `PageBar` (back button, icon, title, and trailing `city` slot), `ShellPage` (accepting either `PageBar` or `ui-city`'s `city.bar` node plus a top-of-body `line` slot), and city emblem `Picture`. Pure props-driven components matching `apps/web`'s `desk.css` (`.v2page`, `.v2bar`, `.dot`) with full-viewport layout in `page-bar.css`, replacing manual assembly via `ui-city`'s `chrome.ts` (P2, adopted first by `ui-notes`).

## 0.1.2 — 2026-11-20

- Focus the target day inside the calendar popup via `ref` when pressing `↓` in the date input instead of querying `document` (satisfying the `dom-query` check once `check:ui` expanded to `packages/client/`).

## 0.1.1 — 2026-11-20

- Add `./chevron` export for the back-navigation chevron icon (moved from `@pol/ui/kit`).

## 0.1.0 — 2026-11-20

- Initial Pol UI component library under `packages/client/`: 18 Radix-based V0.2 components with stylesheets, `tokens.css`, `host.ts`, and `zone-country.ts` (moved from `packages/ui/src/v02/ui/`); the `Unsent` badge; kernel-rendered `Icon`, `Qr`, and `Sigil` (`packages/ui/src/tree/figures.tsx`); and `avatar-art.ts` with DiceBear styles. Exported per component (`@pol/ui-kit/button`, etc.) with matching `@pol/ui-kit/<name>.css` stylesheets, preserving visuals and class names while adapting to root strict TypeScript settings (explicit `undefined` on optional props, stripping `undefined` via `given.ts` before forwarding to Radix/`cmdk`/`react-day-picker`, hoisting calendar navigation icons to module scope, explicit file extensions, 140-column formatting, and structural `AvatarChoice` typing decoupled from V0.2 profile cards).
