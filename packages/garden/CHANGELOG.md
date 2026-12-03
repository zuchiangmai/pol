# @pol/garden

This package manages its own semver independently of other packages.

## 0.1.30 — 2026-11-26

- Extract `GardenClient`'s inline projection unit into the pure function `gardenSpacesUnit` (`src/unit.ts`), fixing idempotence on duplicate record replay and adding `checkUnit` order-independence unit tests.

## 0.1.29 — 2026-11-25

- Render a quiet stationery skeleton `<PageSkeleton variant="reader">` on member profile pages (`/@<name>`) while waiting for the Garden reader to load, removing bare "Opening" text and the redundant `person.css` stylesheet.

## 0.1.28 — 2026-11-24

- Remove the `.v02` class from the member profile root element and trim `@layer` declarations.

## 0.1.27 — 2026-11-24

- Simplify optional-chaining checks in `host.ts`.

## 0.1.26 — 2026-11-24

- Drive Garden space cache invalidation through `ctx.projections.register`, removing direct `store/changed` listeners.

## 0.1.25 — 2026-11-24

- Import the `NameService` type from `@pol/names` or device module tables from `@pol/bundle-device/modules`; no behavioral changes.

## 0.1.24 — 2026-11-24

- Import locale helpers, dictionaries, and permission copy from `@pol/locale`; no behavioral changes.

## 0.1.23 — 2026-11-24

- Import `TreeView` from `@pol/ui-kit/tree`; no behavioral changes.

## 0.1.22 — 2026-11-24

- Use `@pol/boot/http` and `ctx.records` on the host side and import `decodedRest` from `@pol/contract/routes` on the client side, removing references to `@pol/host` and `@pol/ui-layout` code; no behavioral changes.

## 0.1.21 — 2026-11-22

- Switch client plugin tests to `framed` from the new `@pol/page-testing` package (previously `@pol/ui-layout/testing`) and add it to `devDependencies`; test-only change.

## 0.1.20 — 2026-11-22

- Import data-tree types from the contract package `@pol/contract/view` (previously in the device kernel); no behavioral changes.

## 0.1.19 — 2026-11-22

- Show "Garden not found" only if no reader has mounted after waiting 15 seconds, preventing a brief "not found" flash while apps are still booting sequentially.

## 0.1.18 — 2026-11-22

- Strip all city chrome from around personal sites (`/@<name>`); show only "Opening" while the Garden reader loads and wait 15 seconds without a reader before showing "Garden not found" (per the maintainer's 2026-11-22 direction to minimize platform presence around personal sites).

## 0.1.17 — 2026-11-21

- Include `handle` (`<name>.<domain>`) in personal space responses (`/.well-known/pol-garden/of/<DID>` and device `mine()`) when the city issues handles.

## 0.1.16 — 2026-11-21

- Move styles for the back-to-city link (`a.back`) on resident pages into this package (`src/client/person.css`, `parts` layer, visually unchanged; previously in `pages/pages.css` of `@pol/ui`).

## 0.1.15 — 2026-11-21

- Rename the resident-page reader slot from `shell.person` to `garden.reader`, following the `<owner>.<slot>` naming rule (rule 17 in `docs/frontend-standards.md`) since this package's client plugin—not the shell—owns the slot.

## 0.1.14 — 2026-11-21

- Add client plugin `@pol/garden/client` (`garden-ui` row in `pol-page`): register resident pages `/@<name>` and `/@<name>/<page>` on `main` (key `garden.person`) along with their routes and `@<name>` tab title. Expose the `shell.person` slot for the app that renders resident pages (Garden's reader view), showing "Garden not found" beneath the back-to-city link when empty. Previously this page was rendered by the React layer (`pages/index.tsx` in `@pol/ui`) while the device plugin pushed a data tree into `person.page`; now the client plugin renders it directly (visually unchanged), the device plugin drops `views` from `inject`, and `slots` is removed from the manifest. Unloading this row cleanly removes the page, routes, and slot together. Covered by `test/client.test.tsx`.

## 0.1.13 — 2026-11-21

- Rename the app display name from legacy "Yard" to "Garden" across UI copy, descriptions, and comments (per 2026-11-21 maintainer decision).

## 0.1.12 — 2026-11-21

- Recognize legacy V0.2 addresses for unnamed members on the host: `/@` followed by the first 16 hex characters of the identity key (`KEEP/sites/<first-16-hex>` in V0.2). When the city holds a legacy site, name, or link record for that member, `/name/<first-16-hex>` resolves to their placeholder `did:v02:<id>` (or their upgraded DID once linked by the city), uploaded static sites are served under `/site/<first-16-hex>/`, and nobody else can claim that hex prefix as a name. Fixes legacy unnamed V0.2 sites returning "name not in use" after upgrade.

## 0.1.11 — 2026-11-21

- Stop rendering profile pages from the device plugin: `/@<name>` is now rendered by the Garden app's client plugin (filling `shell.person`). When Garden is not installed, `person.page` simply reports that Garden is not found instead of assembling cards and pages from raw records; `ctx.garden` is unchanged and no longer depends on `store`.

## 0.1.10 — 2026-11-20

- Read V0.2 names and static sites on the host from the city's updated projection shape (`garden/name` and `site/index` with original author in `v02.by`), where city projection keys are not names themselves and do not reserve those keys as names (zumind 0165).

## 0.1.9 — 2026-11-20

- Rename Pol's legacy slot service to `views`: update `inject` and call sites to `ctx.views` (freeing `slots` on the root context for `dsh`'s slot registry).

## 0.1.8 — 2026-11-20

- Read V0.2 migrated names and uploaded static sites on the host using the new projection record types (`v02-garden/name` and `v02-site/index`, zumind 0159), rejecting records whose body `type` mismatches the header and dropping `v02/as`.

## 0.1.7 — 2026-11-20

- Allow guests to claim names (`garden/name`) as well: the host no longer restricts name registration to residents while keeping first-come-first-served rules and reserving V0.2 legacy names for their original owners (zumind 0161).
- Add `forget(did)` on the device service so callers awaiting host confirmation (such as identity creation) can evict stale cached space info fetched while a name record was still in flight.

## 0.1.6 — 2026-11-20

- Reserve legacy V0.2 handles from city projections for their original owners: before upgrade they resolve to placeholder `did:v02:<id>`, and once the city signs `v02/link` they resolve to the upgraded DID; others cannot claim them, the original owner can claim them even before joining the city, and names already claimed first in V0.3 remain unaffected.
- Serve uploaded static sites at `GET /.well-known/pol-garden/site/<name>/<path>` from `site/index` (`kind: "static"`), attaching sandbox headers with an opaque origin on every response, including legacy sites held by the city for authors who have not re-signed yet.
- Resolve placeholder DIDs in `of/<did>` as well.

## 0.1.5 — 2026-11-20

- Cache per-member Garden lookups on the device for 30 seconds (retrying after 10 seconds on failure) and invalidate immediately when that member claims or changes a name, preventing hundreds of redundant host requests per minute during initial sync re-renders.

## 0.1.4 — 2026-11-20

- Skip querying the host for bare `/@` and `/@did:…` paths, and localize "Garden not found" in the viewer's language.

## 0.1.3 — 2026-11-18

- Route the device plugin's two host queries (name and space) through `ctx.link`, surfacing human-readable messages when offline.

## 0.1.2 — 2026-11-18

- Grant non-residents a storage quota via `guestQuota` (defaulting to 10 MB, zumind 0140 rev.): stop rejecting non-resident records by type, return `"full"` once over quota, keep name registration resident-only, and leave file blobs uncounted for now.

## 0.1.1 — 2026-11-18

- Stop storing non-resident data on the city host: accept only city join applications (`city/role` addressed to this city) from non-residents, reject other records with `"deny"`, remove `guestQuota`, and continue accepting withdrawals.

## 0.1.0 — 2026-11-18

- Initial release: resident personal spaces in the city.
- Host plugin (`@pol/garden/host`): residents sign a `garden/name` record to claim one handle per person on a first-come-first-served basis; tracks per-member usage against storage quotas, rejects records over quota, and serves endpoints under `/.well-known/pol-garden/`.
- Device plugin (`@pol/garden/device`): provides `ctx.garden` (name lookup and space usage) and the `/@<name>` profile page (`person.page`).
