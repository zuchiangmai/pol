# @pol/devdir

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.1.2 — 2026-11-24

- Import `listen` from `@pol/boot/http` instead of referencing `@pol/host` internals; no behavior change.

## 0.1.1 — 2026-11-20

- Add `GET /export` modeled after the `did:plc` directory: when `after` is numeric, stream subsequent operations ordered by sequence number as NDJSON (`{ did, cid, seq, createdAt, operation, type }`, up to 1,000 entries per page), falling back to the legacy timestamp-ordered format when `after` is omitted. Consumed by `city-index` (zumind 0153).

## 0.1.0 — 2026-11-18

- Initial standalone release: file-backed persistent `did:zu` directory for local development and testing.
