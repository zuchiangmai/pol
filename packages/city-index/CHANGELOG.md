# @pol/city-index

This package manages its own semver independently of other packages.

## 0.1.3 — 2026-11-24

- Removed remaining `as unknown[]` cast in `city-index`.

## 0.1.2 — 2026-11-24

- Imported `listen` from `@pol/boot/http` instead of referencing `@pol/host`; no behavior change.

## 0.1.1 — 2026-11-20

- Unreachable city sites now retry after `retryMs` (default 1 minute) with exponential backoff up to `recheckMs`, avoiding a 1-hour wait when the index probes a host still booting in preview. Added `via` to override probe targets per origin when the preview index shares a machine with the city and cannot reach its own public URL while still listing the public origin.

## 0.1.0 — 2026-11-20

- Initial release (zumind 0153): tails `/export` alongside the `did:zu` directory by sequence number, filters DID documents declaring a `city` service, probes `/.well-known/pol-city` at each city's origin, and indexes cities whose reported DID matches and whose card is not unlisted. Exposes public `GET /cities?q=&limit=` search across name, bio, handle, and origin, keeps unreachable cities listed for 3 days from their last known state, and persists its cursor across restarts.
