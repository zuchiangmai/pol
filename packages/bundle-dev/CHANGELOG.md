# @pol/bundle-dev

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.1.5 — 2026-11-24

- Remove the duplicate `garden` row (now included by default in `bundle-host`).

## 0.1.4 — 2026-11-20

- Add the `city-index` row (`:4103`, reading from the dev directory, zumind 0153), disabled by default so tests booting the dev profile do not contend for its port; preview environments and developers enable it via patch when needed.

## 0.1.3 — 2026-11-19

- Enable the `near` row (local-network peer transfer) in the dev profile.

## 0.1.2 — 2026-11-18

- Update the login page URL to http://localhost:4102/login.

## 0.1.1 — 2026-11-18

- Add the `garden` row (`@pol/garden/host`) to the host dev profile.

## 0.1.0 — 2026-11-18

- Initial standalone release: development DID directory and development host profile (including an open-admission city).
