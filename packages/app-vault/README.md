# `@pol/app-vault`: Personal Data Vault

Core personal data vault plugin providing local Pod directory browsing, portable DASL `.car` archive import/export, and incremental two-way local disk sync over `did_zu_<id>/` (working-tree JSON + `blobs/` + `.zu/` truth store).

## Boundaries

- The object layer (`src/`) runs on the device tree (`pol-device`), registering pure projection fold units and providing the `model.vault` service.
- The UI plugin (`src/client/`) runs on the page tree (`pol-page`), claiming `/settings/vault` (and legacy alias `/settings/pod`), bridging the browser File System Access API in `apply`, and rendering props-only React components.
- During cross-city archive imports, only self-signed recipient-less records (such as `me/box`) and records addressed to the active city (`to === city`) enter the host delivery queue; historical records addressed to other cities remain intact in the local store.
