# @pol/pod

## 0.1.1

- `verdictOf` reads the records a header lists in `prev` into the store's memory first (`store.reach`): the store now keeps in memory only the parts of the records that were asked for (`@pol/device` 0.3.75).

## 0.1.0

- Extract the unified `@pol/pod` (`ctx.pod`) device kernel package: enforce city-scoped app facades, synchronize `places` and first-city `anchor` via `me/box`, exclude standalone `health` spaces, provide per-city public cache eviction, and manage DASL `.car` archives and per-DID (`pod-fs:<did>`) Pull-Before-Push local disk mirroring.
