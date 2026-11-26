# @pol/pod

Unified Personal Pod kernel service (`ctx.pod`) on the device tree (`pol-device`).

- **One account, one Pod**: isolates personal sovereignty (`me/box` and unaddressed records), signed originals across cities (`by === me`), per-city public caches (`by !== me`), and per-city `ctx.data` scratch spaces.
- **Middle layer between apps and public domains**: scopes `@app/*` queries, writes, projections, and local data to the active city while keeping personal unaddressed records portable.
- **First-city sync endpoint (`homeCity`)**: synchronizes unaddressed personal records (`me/box` including `apps`, `desk`, and `places`) through the account's anchor city host without a centralized default `#pod` cloud service.
- **Safe local disk mirroring**: stores File System Access directory handles per DID (`pod-fs:<did>`), enforces Pull-Before-Push recovery, and disconnects handles before browser-sandbox account purges so OS disk folders (`did_zu_<id>/`) are never deleted.
