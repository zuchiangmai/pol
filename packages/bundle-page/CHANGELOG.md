# @pol/bundle-page

This package manages its own semver independently of other packages.

## 0.1.36 — 2026-11-25

- Rename the page row and `pageModules` entry from `app-pod-ui` (`@pol/app-pod/client`) to `app-vault-ui` (`@pol/app-vault/client`).

## 0.1.35 — 2026-11-25

- Register Workshop client plugins for "Podcast" (`@pol-market/podcast/client`) and "Podcast R2 Hosting" (`@pol-market/podcast-r2/client`) in the page module table.

## 0.1.34 — 2026-11-25

- Add the `app-pod-ui` row (`@pol/app-pod/client`, Pod client plugin) and register it in `pageModules`.

## 0.1.33 — 2026-11-25

- Register the client plugin `@pol-market/spaces/client` for the Workshop "Spaces" app in the page module table.

## 0.1.32 — 2026-11-25

- Register the client plugin `@pol-market/post/client` for the Workshop "Post" app in the page module table.

## 0.1.31 — 2026-11-24

- Point the `locale` row to `@pol/locale` and register `@pol/locale` in the module table; no behavioral changes.

## 0.1.30 — 2026-11-22

- Declare previously implicit direct dependencies in `package.json`: `@pol-market/archive`, `@pol-market/curate`, `@pol-market/echo`, `@pol-market/embassy`, `@pol-market/events`, `@pol-market/garden`, `@pol-market/health`, `@pol-market/health-desk`, `@pol-market/live`, `@pol-market/local`, `@pol-market/plaza`, `@pol-market/sola`, `@pol-market/tape`, `@pol/app-hall`, `@pol/app-log`, `@pol/app-passport`, `@pol/app-services`, and `@pol/upgrade`. Manifest-only change; installed packages remain identical (previously pulled in transitively).

## 0.1.29 — 2026-11-21

- Add the Health client plugin `@pol-market/health/client` to the page module table.

## 0.1.28 — 2026-11-21

- Add the `ui-tree` row (`@pol/ui-tree/client`, enabled by default) to render the data tree of installed apps that have no custom page of their own, and register it in the module table.

## 0.1.27 — 2026-11-21

- Add the `garden-ui` row (`@pol/garden/client`, enabled by default) for resident profile pages at `/@<name>`, and register it in the module table.

## 0.1.26 — 2026-11-21

- Add the upgrade guide client plugin row `upgrade-ui` (`@pol/upgrade/client`, starting alongside `model.upgrade` provided by the device `upgrade` row) and its module table entry.

## 0.1.25 — 2026-11-21

- Add the Settings client plugin row `app-hall-ui` (`@pol/app-hall/client`) and its module entry.

## 0.1.24 — 2026-11-21

- Add the `app-workshop-ui` row (`@pol/app-workshop/client`, Workshop client plugin starting alongside the device `app-workshop` row) and its module table entry.

## 0.1.23 — 2026-11-21

- Add the `app-log-ui` row (`@pol/app-log/client`, Log client plugin starting once the device `app-log` row provides `model.log`) and register it in the module table.

## 0.1.22 — 2026-11-20

- Add `@pol-market/tape/client` (Tape client plugin) to `pageModules` so installing Tape in the roster mounts its companion UI row.

## 0.1.21 — 2026-11-20

- Switch the `ui-desk` row in `pol-page` to `@pol/ui-desk/client` (the Desk client plugin after its `dsh`-style rewrite) and update the module table accordingly.

## 0.1.20 — 2026-11-20

- Add `@pol-market/live/client` (Live client plugin) to `pageModules` so installing Live in the roster mounts its companion UI row.

## 0.1.19 — 2026-11-21

- Remove `@pol-market/sleep/client` from `pageModules`: Sleep was dropped per the maintainer's 2026-11-21 decision (zumind 0167), and its client plugin was removed along with the app.

## 0.1.18 — 2026-11-21

- Add `@pol-market/plaza/client` (Plaza client plugin) to `pageModules` so installing Plaza in the roster mounts its companion UI row.

## 0.1.17 — 2026-11-21

- Add `@pol-market/garden/client` (Garden client plugin) to `pageModules` so installing Garden in the roster mounts its companion UI row.

## 0.1.16 — 2026-11-21

- Add `@pol-market/curate/client` (Curate client plugin) to `pageModules` so installing Curate in the roster mounts its companion UI row.

## 0.1.15 — 2026-11-21

- Add the Publish client plugin row `app-push-ui` (`@pol/app-push/client`), its module entry, and the `@pol/app-push` dependency.

## 0.1.14 — 2026-11-21

- Add `@pol-market/embassy/client` to `pageModules`: Embassy's client plugin after its `dsh`-style rewrite, shipped with the page bundle.

## 0.1.13 — 2026-11-21

- Add `@pol-market/sola/client` (Social Layer client plugin) to `pageModules` so installing Social Layer in the roster mounts its companion UI row.

## 0.1.12 — 2026-11-21

- Add `@pol-market/sleep/client` (Sleep client plugin) to `pageModules` so installing Sleep in the roster mounts its companion UI row.

## 0.1.11 — 2026-11-21

- Add the `app-passport-ui` row (`@pol/app-passport/client`, Passport client plugin) and its matching module table entry: once the device `app-passport` row provides its model, it starts and registers the passport booklet on `main`.

## 0.1.10 — 2026-11-21

- Add `@pol-market/echo/client` (Echo client plugin) to `pageModules` so installing Echo in the roster mounts its companion UI row.

## 0.1.9 — 2026-11-21

- Add `@pol-market/health-desk/client` (Health Desk client plugin) to `pageModules` so installing Health Desk in the roster mounts its companion UI row.

## 0.1.8 — 2026-11-21

- Switch the `ui-identity` row module to `@pol/ui-identity/client`: it starts the identity service and registers the sheet that prompts the user when no identity is present on the page.

## 0.1.7 — 2026-11-21

- Switch the `ui-layout` row in `pol-page` to `@pol/ui-layout/client` (claiming `root`), and add `ui-city`, `ui-identity` (granted `garden/name` only), `ui-desk`, and `ui-notes` (granted `pol/note` only) along with their modules (P1b).

## 0.1.6 — 2026-11-21

- Add `@pol-market/events/client` (Events client plugin) to `pageModules` so installing Events in the roster mounts its companion UI row.

## 0.1.5 — 2026-11-21

- Add `@pol-market/local/client` to `pageModules`: Local Transfer's client plugin after its `dsh`-style rewrite, shipped with the page bundle.

## 0.1.4 — 2026-11-20

- Add `@pol-market/archive/client` (Archive client plugin) to `pageModules` so installing Archive in the roster mounts its companion UI row.

## 0.1.3 — 2026-11-20

- Add the `app-services-ui` row (`@pol/app-services/client`, the "Services" section in Settings) to `pol-page` and `pageModules`, starting once the device `app-services` row provides its model.

## 0.1.2 — 2026-11-20

- Expose client plugins for Pol-published apps bundled with the page (Bulletin Board, Water Clock) via `@pol/bundle-page/modules` for the module table (P0b).

## 0.1.1 — 2026-11-20

- Add two `dsh`-named rows to `pol-page`: `ui-theme` (`@pol/ui-theme`) and `ui-layout` (`@pol/ui-layout`). Add export `@pol/bundle-page/modules` exposing `pageModules` (including `uiModules` from `@pol/ui/modules`) for both the web app and tests.

## 0.1.0 — 2026-11-20

- Initial `pol-page` bundle package: the three `dsh`-named page rows layered atop `pol-device`—`ui-renderer` (`@pol/ui/renderer`, mounting the root renderer), `locale` (`@pol/ui/locale`), and the React layer `ui` (`@pol/ui`). Overlaid by the `page` profile, while headless environments continue booting `device`.
