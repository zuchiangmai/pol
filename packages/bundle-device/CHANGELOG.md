# @pol/bundle-device

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.2.38 — 2026-11-26

- Added the unified kernel service row `pod` (`@pol/pod`, granted `me/box` signing permission to sync roaming city lists) to the default device tree and registered it in `deviceModules`; explicitly set `attachToPod: false` on `data-health` to isolate local Health data from the personal Pod.

## 0.2.37 — 2026-11-25

- Renamed the default device row and `deviceModules` entry from `app-pod` (`@pol/app-pod`) to `app-vault` (`@pol/app-vault`, Vault).

## 0.2.36 — 2026-11-25

- Added default row `app-pod` (`@pol/app-pod`, personal Pod vault) and registered it in `deviceModules`.

## 0.2.35 — 2026-11-25

- Granted `app/desk` signing permission to the `app-workshop` row so coordinators can toggle home desk visibility under "City Apps" in Embassy.

## 0.2.34 — 2026-11-24

- Pointed default row `views` to the standalone `@pol/views` plugin package and registered it in `deviceModules`.

## 0.2.33 — 2026-11-24

- Pointed default rows `apps` and `roster` to standalone plugin packages `@pol/apps` and `@pol/apps/roster`, registering both in `deviceModules`.

## 0.2.32 — 2026-11-24

- Pointed row `places` to `@pol/places` (preserving row id and default config) and added it to the module map; no behavior change.

## 0.2.31 — 2026-11-24

- Pointed row `near` to `@pol/near/device` (preserving row id and default config) and added it to the module map; no behavior change.

## 0.2.30 — 2026-11-24

- Pointed row `names` to `@pol/names` (preserving row id) and added `./modules` exporting the device bundle module map; no behavior change.

## 0.2.29 — 2026-11-21

- Removed `tape/part`, `tape/text`, `tape/mark`, `tape/speaker`, `tape/translation`, and `tape/turn` from `upgrade` row grants since a recording now signs a single `tape/take` record.

## 0.2.28 — 2026-11-21

- Removed `person.page` from open slots on `views`: "Garden not found" is now rendered by the `@pol/garden` UI plugin.

## 0.2.27 — 2026-11-21

- Removed `passport.page` from open slots on `views` after deleting the unused Passport data-tree fallback page.

## 0.2.26 — 2026-11-21

- Updated comments noting that Log and Settings routes are registered by their own UI plugins.

## 0.2.25 — 2026-11-21

- Aligned `upgrade` row signing permissions with the zumind 0168 record type table.

## 0.2.24 — 2026-11-21

- Removed `workshop.page` from `views` `open` slots since Workshop no longer renders a data tree.

## 0.2.23 — 2026-11-21

- Removed `push.page` from `views` `open` slots since Push is rendered by its own UI plugin (`app-push-ui`) and its data-tree page was removed.

## 0.2.22 — 2026-11-21

- Added row `registration` (`@pol/device/registration`) to `pol-device`: re-registers identities missing from the directory and holds outbound city sync until registration succeeds.

## 0.2.21 — 2026-11-21

- Removed unused `settings.pages` from `views` `open` slots (Settings has long been rendered as a full page by `app-hall`).

## 0.2.20 — 2026-11-21

- Granted signing permissions on the `upgrade` row for the new zumind 0166 types and `me/box`.

## 0.2.19 — 2026-11-20

- Switched `roster` row signing permission to `me/box` (zumind 0164).

## 0.2.18 — 2026-11-20

- Added row `names` (`@pol/device/names`, `ctx.names`) (P0b).

## 0.2.17 — 2026-11-20

- Added row `roster` (`@pol/device/roster`) permitted to sign `id/sealed` so a user's app choices follow their identity (zumind 0163).

## 0.2.16 — 2026-11-20

- Added `city/role` (automatic city admission request) and local store key `upgrade/steps` (upgrade progress table) to `upgrade` row grants.

## 0.2.15 — 2026-11-20

- Renamed the slot service row to `views` (`@pol/device/views`).

## 0.2.14 — 2026-11-20

- Added `pod/show` and `pod/episode` to `upgrade` row grants.

## 0.2.13 — 2026-11-20

- Added `site/page`, `site/index`, and `garden/name` to `upgrade` row grants.

## 0.2.12 — 2026-11-20

- Added row `places` (`@pol/device/places`).

## 0.2.11 — 2026-11-19

- Added row `near` (`@pol/device/near`, local-network discovery) granted only `keys.types: ["near/card"]` to sign its own peer card; apps using it declare `near.topics` on their own row.

## 0.2.10 — 2026-11-19

- Added Tape and Archive file record types (`tape/take`, `tape/part`, `tape/text`, `tape/mark`, `arc/file`) to `upgrade` row grants so recording authors can re-sign them during V0.2 upgrade.

## 0.2.9 — 2026-11-19

- Synced `upgrade` row grants with `WRITES` in `@pol/upgrade`, adding `ev/hosts`, `ev/ok`, and Social Layer types (`sola/auto`, `sola/follow`, `sola/rule`, `sola/bind`, `sola/pick`, `sola/skip`, `sola/account`).

## 0.2.7 — 2026-11-19

- Added row `upgrade` (`@pol/upgrade/device`) for on-device V0.2 migration, granted `@pol/upgrade` `WRITES` types and reading legacy city IDs from `v02/roster`.

- Added rows `app-log` (`@pol/app-log`, Log) and `app-hall` (`@pol/app-hall`, Settings language and data).

## 0.2.6 — 2026-11-19

- Added row `files` (`@pol/device/files`) for local-first app file storage and city upload.

## 0.2.5 — 2026-11-18

- Added rows `link` (`@pol/device/link`) and `sync` (`@pol/device/sync`); removed `origin` from `store` config in favor of `link`.

## 0.2.4 — 2026-11-18

- Removed confirmation prompts when publishing or withdrawing apps (`app/listing`, `app/withdrawal`) per revised zumind 0142, leaving only `cap/grant` in `sensitive` by default (configurable on the `keys` row).

## 0.2.3 — 2026-11-18

- Removed confirmation prompts when signing `city/role` (join requests, admissions, appointments, departures, zumind 0142), leaving only `cap/grant`, `app/listing`, and `app/withdrawal`.

## 0.2.2 — 2026-11-18

- Added `garden` row (`@pol/garden/device`) to the device profile and opened the `person.page` slot.

## 0.2.1 — 2026-11-18

- Added `city`, `clock`, and `random` rows to the device profile and opened the `app.page` slot.

## 0.2.0 — 2026-11-18

- Added Push row (`@pol/app-push`, signing `app/listing` and `app/withdrawal`) and opened the `push.page` slot.
- Removed `app/listing` signing permission from the Workshop row.
- Added `app/listing` and `app/withdrawal` to `sensitive`, requiring per-action user confirmation.

## 0.1.0 — 2026-11-18

- Initial standalone release. Device kernel rows, health group, and bootstrap apps (Services, Workshop, Passport).
