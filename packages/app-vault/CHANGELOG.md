# @pol/app-vault

This package manages its own semver independently of other packages.

## 0.1.4 — 2026-11-26

- Track locally cached public records authored by others (`cachedOthers`) per city slice in Vault, and show a "Clear cache" button when a city with cached third-party records is selected to invoke `ctx.pod.clearCityCache`—removing cached public records from others in that city while preserving all self-signed originals intact.

## 0.1.3 — 2026-11-26

- Delegate archive bundling, self-encrypted space sealing, cross-city portability sync, per-city cache clearing (`clearCityCache`), and per-account local disk mirror handles (`pod-fs:<did>`, pull-before-push on reconnect) to kernel `ctx.pod` (`@pol/pod`); scope Vault strictly to spaces attached to the personal Pod so the isolated `health` space never enters Vault snapshots, `.car` exports, or disk mirrors.

## 0.1.2 — 2026-11-25

- Register a "Vault" navigation entry in the Settings sidebar (`hall.section`) and wire the Vault top bar to navigate back to Settings (`goBack`).

## 0.1.1 — 2026-11-25

- Add a "Send to Post" action in the item detail sheet (`InspectSheet`) to send records, encrypted items, or photos from Vault directly into the Post draft workspace (remaining strictly local until published).

## 0.1.0 — 2026-11-25

- Rename the product to `Vault` and migrate the package from `@pol/app-pod` to `@pol/app-vault`: update the service name to `model.vault`, route to `/settings/vault` (keeping `/settings/pod` compatible), locale domain to `pol-vault`, and export archive manifest type to `pol/vault` (maintaining backward-compatible import of legacy `pol/pod` archives and `self-key` envelopes).
