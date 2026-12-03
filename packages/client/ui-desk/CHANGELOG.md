# @pol/ui-desk

This package manages its own semver independently of other packages.

## 0.1.27 — 2026-11-26

- Tighten exports in `src/client/index.ts` to expose only the standard plugin fields `name`, `inject`, and `apply`.

## 0.1.26 — 2026-11-25

- Remove the persistent "Vault" tile from the home Desk so access is unified under Settings.

## 0.1.25 — 2026-11-25

- Rename the persistent Desk tile from "Pod" (`/settings/pod`) to "Vault" (`/settings/vault`).

## 0.1.24 — 2026-11-25

- Pre-warm target apps on Desk tile hover and focus (`warmApp`), trigger `activate` before click navigation, add press feedback to the identity button, and update screen snapshots for `city.button` accessibility attributes.

## 0.1.23 — 2026-11-25

- Update tile visibility assertions in `tiles.test.ts` after opening Echo (`echo`) to all users.

## 0.1.22 — 2026-11-25

- Show side-by-side "Sign in" (`/receive`) and primary "Sign up" (`/new`) buttons in the top-right corner of the signed-out Desk to route returning and new users in a single step.

## 0.1.21 — 2026-11-25

- Sort role-restricted apps (listings with `for`) after general apps: because they only appear once city state finishes loading, placing them last prevents shifting other icons when they arrive (decision 0172).

## 0.1.20 — 2026-11-25

- Update the top-right call-to-action label on the signed-out Desk from "Sign in" to "Sign in / Sign up" for both returning and new users.

## 0.1.19 — 2026-11-25

- Add a persistent shell tile "Pod" (`/settings/pod`, icon `p-seal`) on Desk for direct access to the personal data pod.

## 0.1.18 — 2026-11-24

- Remove the retired `v02` layer from `@layer` declarations.

## 0.1.17 — 2026-11-24

- Import the `ViewService` type from `@pol/views`.

## 0.1.16 — 2026-11-24

- Import `AppsService` and `AppStatus` types from `@pol/apps`.

## 0.1.15 — 2026-11-24

- Import locale helpers, dictionaries, and permission copy from `@pol/locale`; no behavioral changes.

## 0.1.14 — 2026-11-24

- Import `TreeView` from `@pol/ui-kit/tree`; no behavioral changes.

## 0.1.13 — 2026-11-24

- Import `isPicture` and `forPerson` from `@pol/contract/market` instead of referencing device kernel code; no behavioral changes.

## 0.1.12 — 2026-11-22

- Switch client plugin tests to `framed` from the new `@pol/page-testing` package (previously `@pol/ui-layout/testing`) and add it to `devDependencies`; test-only change.

## 0.1.11 — 2026-11-22

- Import data-tree validators from the contract package `@pol/contract/view` (previously in the device kernel); no behavioral changes.

## 0.1.10 — 2026-11-21

- Update screen snapshots to match the new city status design: "Unsent" and "Sending" badges on records now carry the mini city signpost (`Unsent` in `@pol/ui-kit`), and the Desk city button places status text on a second line beneath the city name.

## 0.1.9 — 2026-11-21

- Render a "Sign in" button (`Button` from `@pol/ui-kit`, matching the height of the user sigil) at the end of the top bar when no identity is present on the device, asking `ui-identity` to navigate to its sign-in page on press; omit it when the `ui-identity` row is absent (via the new `canLogin` source). Fixes the missing top-right sign-in button noted on 2026-11-21 (the prior hand-rolled Desk rendered nothing in that spot for guests). Update the guest screen snapshot accordingly.

## 0.1.8 — 2026-11-21

- Copy the box layout (padding, column flex, gap) previously inherited by regular-icon app tiles (`.app`) from Workshop's `.app` rule into Desk's own stylesheet so narrowing Workshop's selector to `div.app` leaves Desk tiles unchanged.

## 0.1.7 — 2026-11-21

- Move the temporary recovery-key reminder card styles to `@pol/ui-identity` where the card is rendered, keeping only Desk's spacing rule that makes room for the card.

## 0.1.6 — 2026-11-21

- Move styles for the recovery-key reminder card (rendered by `ui-identity` as an overlay on Desk) from `apps/web/src/desk.css` into the `parts` layer at the bottom of `desk.css` until `ui-identity` is rewritten, keeping Desk's clearance rule outside the layer.

## 0.1.5 — 2026-11-21

- Import `@pol/ui-kit/kiln.css` in Desk so regular-icon app tiles carrying `.app` retain their padding and layout.

## 0.1.4 — 2026-11-21

- Place Desk's bare button reset (`:where(#desk) button`) inside the `base` layer so styled components (such as `.app` on app tiles) continue to override it.

## 0.1.3 — 2026-11-21

- Remove transitional shims awaiting the identity rewrite: Desk no longer redirects legacy V0.2 identities to the upgrade page on open (`ui-identity` now handles that itself) and drops the two-line `meSheet(did)` fallback when pressing the sigil (`ui-identity` now provides `openMe()`). Desk now only calls `openMe()` on identity.

## 0.1.2 — 2026-11-21

- Rewrite Desk in `dsh` style (P2, zumind 0160): implement the client plugin in `src/client/` (row module `@pol/ui-desk/client`) as a pure props-driven page registered on `main` under key `shell.home` at `/`. Feed all state through sources—standard hooks `useApps` (installed apps and names), `useCity` (the user's role in the city, deferring role-gated tiles until city state loads), `useMe`, and `useTile` (per-app tile captions)—plus two local sources in `src/desk.ts`: per-app icon, color, error flag, audience filter, and tile visibility (preserving object identity for unchanged apps), and third-party data trees contributed to `home.apps` (rendered via `TreeView` only while Desk is visible and a user is signed in, isolating malformed trees as inline errors without crashing Desk). All reads stay strictly local.
- Render `ui-city`'s factory slot `city.button` (`renderFactorySlot("city.button", {})`) in the center of the top bar without importing `ui-city`; when absent, nothing renders in the center and the user's sigil stays right-aligned. Keep rendering the user sigil (`useMe`) at the end of the top bar, invoking `openMe` on `ui-identity` (falling back to `meSheet(did)` until ready); let `ui-identity` overlay the recovery-key card itself instead of rendering it inside Desk. Stop calling `ui-city` services or loading keys into the kernel from Desk, and remove city-button styles from `desk.css` (owned by `city.css` in `ui-city`), keeping only top-bar placement. Transitional: keep redirecting legacy V0.2 identities via `toUpgrade` on `ui-identity` until P2 Identity takes over.
- Intentional markup updates (committed alongside `test/screens/`): add `type="button"` to every tile and to the sigil button; `ui-city` renders the city button with `type="button"` first; omit unauthorized tiles instead of rendering `hidden` buttons; omit the recovery-key card from Desk's own HTML (now overlaid by `ui-identity`).
- Delete imperative DOM code in `src/index.ts` (`home`, `top`, `tile`, `appTiles`, `addTile`, `slotBox`, `DomPage`, `renderView`, and `ctx.ui` calls), `src/marks.ts`, and `src/tiles.css`; move Desk-only rules from `apps/web/src/desk.css` into `src/client/desk.css`, extract pure icon/color resolution to `src/mark.ts` (DOM-free), and remove Desk's three exemption entries.
- Add tests for the model layer (`test/desk.test.ts`), page component (`test/page.test.tsx`, verifying with mock sources that updating one app re-renders only its tile), client plugin (`test/client.test.tsx`, covering layout registration, `useTile`, city button, `home.apps`, and teardown), screen snapshots (`test/screens.test.tsx`), and integration (`apps/cli/test/desk.test.tsx`).

## 0.1.1 — 2026-11-21

- Show the guest Desk directly without a welcome overlay when no identity exists on the device, letting `ui-identity` prompt only when a signature is needed (per 2026-11-20 decision: "ask only when needed"). Legacy V0.2 identities still route to the upgrade page (`identity.toUpgrade()`).

## 0.1.0 — 2026-11-20

- Initial package (`ui-desk` row). Lift the existing imperative DOM Desk unchanged from `apps/web` for this phase: Desk at `/` (formerly `home`, `top`, `tile`, `appTiles`, and `addTile` in `main.ts`, with `home.apps` data trees still rendered by the DOM renderer) and tile badges (`marks.ts`, `tiles.ts`, `tiles.css`, formerly `shell/desk.ts` and `shell/tiles.ts`). Sits beneath `ui-identity`'s welcome overlay when signed out. Registered on `main` via `@pol/ui/dom-page`; app installs/uninstalls/renames, tile captions, city role, city name, and locale changes re-render only Desk while preserving scroll position. Migrate accompanying tests.
