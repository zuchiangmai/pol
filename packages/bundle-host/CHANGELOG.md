# @pol/bundle-host

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.1.13 — 2026-11-27

- Add the `switch` row (`@pol/svc-switch`, with empty `offer` by default so no rows are delegated to city toggling unless configured).
- Add `service-switches.test.ts`: boot the dev profile through the loader with `social` offered (default off) and `link` offered (default on); verify `x` is absent initially, responds without a host restart once a coordinator enables `social` over HTTP, rejects resident list/toggle calls, records the choice as a publicly readable city-signed `pol/svc` record, removes `x` when turned off, fails scheduled jobs that fell due while off without late publishing while preserving future jobs, restores the coordinator's choice across restarts on the same data directory, reports `fixed` for non-offered `geo`, and fails `switch` row loading if `offer` names a nonexistent or required host row.

## 0.1.12 — 2026-11-26

- Add `social-keys.test.ts`: boot the `social` row via the loader (temporary data directory, no social platform env vars), verify a coordinator can set both X keys via the service API so `x` switches to OAuth immediately without reload and includes the city's Client ID in the authorization URL, verify the OAuth callback exchanges tokens using the city's keys (via mocked `fetch`), confirm `pol/keys` is written to the city log, confirm keys persist across row restarts, and verify residents are rejected when attempting to set or read keys (zumind 0179).

## 0.1.11 — 2026-11-26

- Add the `head` row (`@pol/city-head`, zumind 0173) to populate HTML `<head>` metadata for search engines and link previews from the city card. Disabled by default when `page` is unset; deployment overlays enable it by pointing `page` to the built `index.html`.

## 0.1.10 — 2026-11-25

- Add the `echo` host service row (`@pol/svc-echo`) for Echo mention discovery and tracking, disabled by default and enabled on demand by city configuration overlays.

## 0.1.9 — 2026-11-25

- Add the `social` host service row (`@pol/svc-social`) for multi-platform social publishing, disabled by default and enabled on demand by city configuration overlays.

## 0.1.8 — 2026-11-24

- Repoint the 7 city service rows to standalone packages `@pol/svc-{ai,art,geo,link,shot,sola,stt}`, keeping all row IDs and default-disabled settings unchanged.

## 0.1.7 — 2026-11-24

- Remove the unused `feed` podcast subscription service row.

## 0.1.6 — 2026-11-24

- Include the Garden host plugin (`garden` row, moved from `bundle-dev` into `bundle-host`, decision 0171) by default so production deployments no longer inject it manually.

## 0.1.5 — 2026-11-24

- Point the `near` row to `@pol/near/host` (row id and default config unchanged); no behavior change.

## 0.1.4 — 2026-11-21

- Add the `art` row (`@pol/host/art`, prompt-to-image generation for event commemorative badges), disabled by default and enabled by the city overlay.

## 0.1.3 — 2026-11-20

- Add the `shot` row (`@pol/host/shot`, link screenshot capture), disabled by default and enabled by the city patch with the local headless browser binary path (`browser`).

## 0.1.2 — 2026-11-19

- Add the `near` row (`@pol/host/near`, local-network peer transfer), disabled by default and enabled by deployment overlays.

## 0.1.1 — 2026-11-19

- Add six city service rows: `ai`, `stt`, `link`, `geo`, `feed`, and `sola` (`@pol/host/<name>`), disabled by default and enabled by the city patch.
- Add the `upgrade` row (`@pol/upgrade/host`, V0.2 migration), disabled by default; operators enable it in the city patch and point it to the V0.2 data directory.

## 0.1.0 — 2026-11-18

- Initial standalone release: core host plugin rows.
