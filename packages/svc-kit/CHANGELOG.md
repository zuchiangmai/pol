# @pol/svc-kit

This package follows independent semver versioning.

## 0.1.1 — 2026-11-24

- Add declarative per-call permission table `wards` (`CallWard` / `CallWards` / `ward()` / `keyWards()`) to `provider()`, validating method names at construction time, enforcing ward checks before invocation, and attaching read-only permission metadata.

## 0.1.0 — 2026-11-24

- Extract shared city host service utilities from `@pol/host`: service providers, API key storage and probes, quotas, public URL validation, and Social Layer credential storage.
