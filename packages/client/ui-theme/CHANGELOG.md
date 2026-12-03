# @pol/ui-theme

This package manages its own semver independently of other packages.

## 0.1.4 — 2026-11-25

- Add the `health` app icon artwork with backdrop color #EE6656 (2026-11-25).

## 0.1.3 — 2026-11-25

- Add global motion and press design tokens (`--ui-ease-out`, `--ui-ease-in`, `--ui-ease-sheet`, `--ui-press-scale`) to `@layer tokens`.

## 0.1.2 — 2026-11-24

- Remove the retired `v02` layer from the `@layer` order declaration.

## 0.1.1 — 2026-11-21

- Move design tokens into `src/tokens.css` inside `@layer tokens` (covering city `--ui-*` tokens, Workshop `--bg`/`--ink` tokens, shell `--fg`, and page color-scheme and typography variables previously split across `tokens.css`, `kiln.css`, and the top of `style.css` in `apps/web`), imported by this plugin entry (`import "./tokens.css"`) and exported as `@pol/ui-theme/tokens.css` for components. Declare the cascade layer order (`tokens, base, v02, parts`) at the top of the stylesheet while leaving per-package rules unlayered.

## 0.1.0 — 2026-11-20

- New package providing the `ui-theme` row modeled after dsh `ui-theme`: expose `ctx.theme` with `getTheme()` returning the current light/dark state (`preference`, `active.colorScheme`, `revision`, matching dsh field names), track system preferences and `<html data-theme>` to emit `theme/change`, and mount the icon sprite (`icons.ts`), V0.2 illustration sprite, and tile backdrop palette (`art.ts`) into the document—cleaning them up on dispose. Extracted from three setup lines in `apps/web/src/main.ts`.
