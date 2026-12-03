# @pol/app-services

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.1.19 — 2026-11-25

- Order social publishing services with X and Instagram first (`x` → `ins` → `bsky` → `farcaster`).

## 0.1.18 — 2026-11-25

- Unify `16px` horizontal padding and row spacing across all white cards on the Services page (overview card, app services, social accounts, environment variable import, and provider/key cards), fix duplicate vertical padding on social platform rows, and note in the overview card for non-residents that only public services are currently shown and joining as a resident unlocks additional services.

## 0.1.17 — 2026-11-25

- Display names and descriptions for multi-platform social publishing services (`bsky`, `farcaster`, `x`, `ins`), and render a "Social accounts" card and authorization `Sheet` (supporting OAuth redirects, app-password / Signer linking, and double-confirm disconnection) whenever social services are active.

## 0.1.16 — 2026-11-24

- Remove the deprecated `feed` (podcast subscription) entry from the service name map.

## 0.1.15 — 2026-11-24

- Redesign "Settings › Services" layout and interactions: add a top overview card summarizing service availability and default providers; add one-line purpose descriptions for every service sorted by degraded, custom, and standard order; show quiet status text for single-provider services and `@pol/ui-kit` `Select` for multi-provider or broken selections; omit redundant half-width cards for keyless city providers; turn "Import environment variables" into a settings row opening a `Sheet` (paste or file upload); and open a `Sheet` on key/variable rows for editing or double-confirmed deletion, adding `deleteKey` to `ServicesModel`.

## 0.1.14 — 2026-11-24

- Reuse the `hall.section` declaration on `SlotMap`, removing `ctx.slots as unknown` casts.

## 0.1.13 — 2026-11-24

- Add human-readable names for `art` (badge artwork generation) and `shot` (webpage screenshot) in the service list instead of displaying raw English service codes.

## 0.1.12 — 2026-11-24

- Import the `NameService` type from `@pol/names` or device module tables from `@pol/bundle-device/modules`; no behavioral changes.

## 0.1.11 — 2026-11-24

- Import locale helpers, dictionaries, and permission copy from `@pol/locale`; no behavioral changes.

## 0.1.10 — 2026-11-22

- Declare previously implicit direct dependencies in `package.json`: `@pol/app-kit`, `@pol/ui-kit`, and `react`. Manifest-only change; installed packages remain identical (previously pulled in transitively).

## 0.1.9 — 2026-11-21

- Import `@pol/ui-kit/kiln.css` in the Services section for `.btn` and `.field` input design styles.

## 0.1.8 — 2026-11-21

- Update comments to reference `HallSectionOwner` in `@pol/app-hall` instead of the deleted `packages/ui/src/views/hall/view.jsx` for `hall.section` props; no code changes.

## 0.1.7 — 2026-11-21

- Remove `slots: ["settings.pages"]` from the manifest (slot deleted), and wrap client plugin test harnesses in an unbound session scope since the renderer no longer installs one automatically (P1b moved session scope ownership to `ui-city`).

## 0.1.6 — 2026-11-20

- Rewrite in `dsh` style as a dual-sided package (P3): the model layer exposes `model.services` (`src/model.ts`, `src/table.ts`) with a single `services` source (`rows`, `cards`, `loose`, preserving object references for unchanged slices) and actions `choose`, `setKey`, and `importEnv`, re-reading local state whenever user changes apply, a service arrives or departs (`svc.<name>`), or a subscriber attaches—replacing `ctx.views.show("services.section", api)`.
- Client plugin `@pol/app-services/client` (`src/client/`): pure props-driven `ServicesSection` registered into Settings' `hall.section` slot (`id: "services"`, order `10`), localized via `pol-services` with actions wrapped in `withSaid`, mounting wherever Settings renders and unmounting automatically if the model unloads. Rendered HTML matches the pre-migration output character for character (`test/screens/`).

## 0.1.5 — 2026-11-20

- Rename Pol's legacy slot service to `views`: update `inject` and call sites to `ctx.views` (freeing `slots` on the root context for `dsh`'s slot registry).

## 0.1.4 — 2026-11-19

- Render "Services" as a section inside Settings (`services.section` in `hall.section`) rather than a standalone page. Group the API into provider `cards` keyed by the providing plugin ID (or `city`), placing variables into the card of the plugins permitted to read them and unmatched variables into `loose`, while preserving existing `secret` and `hosts` metadata when updating values.

## 0.1.3 — 2026-11-19

- Localize the Services view in the viewer's language (`@pol/ui/words`), reusing V0.2 domains where available, placing new strings in `pol-services`, formatting host and plugin lists via `fmt.list`, and reporting imported variable counts in the active locale.

## 0.1.2 — 2026-11-18

- Set `about.home` to `/settings`.

## 0.1.1 — 2026-11-18

- Add `about` metadata (name, one-line summary, version, and home path).

## 0.1.0 — 2026-11-18

- First standalone release. "Services" settings view with service and API key tables per the `kiln-ui` design spec.
