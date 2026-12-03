# devplc.zuzalu.ink: Test `did:zu` Directory

The test environment mirrors production one-to-one so every step rehearsed in test matches what runs in production:

| Production | Test |
|---|---|
| Directory https://plc.zuzalu.ink (platform VM `plc-directory`) | Directory https://devplc.zuzalu.ink (platform VM `devplc`), deployed from here |
| City https://zuchiangmai.com (`deploy/zuchiangmai.com/`) | Primary test city / preview https://polis.exe.xyz (`deploy/polis.exe.xyz/`); second test city https://polis2.exe.xyz is also registered here so test cities can discover one another |

| Component | Setup |
|---|---|
| Directory | `did-method-zu` directory server (`packages/server/service`), pinned to `PLC_COMMIT` in `deploy.sh` (the same software as production). Data lives in local PostgreSQL (database and role both named `plc`; password generated on first install and stored only in `/etc/plc.env`), listening on `127.0.0.1:3000`. Alongside it, `plc-sequencer` numbers every operation (`sequencer.js`); `/export?after=<seq>` and the city index depend on this sequence, so the index reads nothing if the sequencer is stopped. |
| City index | `pol`'s `city-index` (zumind 0153), started via `pol --profile dev --patch deploy/devplc.zuzalu.ink/layer.json`. This layer disables every other `dev` profile row and runs only the index: it reads from `127.0.0.1:3000/export`, listens on `127.0.0.1:4103`, and persists its cursor in `/srv/pol-data/cities.json`. |
| Single origin | nginx listens on port `8000`: `/cities` goes to the index (which sets `Access-Control-Allow-Origin: *` so test city pages can query it cross-origin), and everything else goes to the directory. The platform proxy terminates HTTPS. |
| Deployment | `deploy/devplc.zuzalu.ink/deploy.sh`: ships `pol` `HEAD`, and clones/builds the directory on the machine at `PLC_COMMIT`; `/srv/pol` and `/srv/plc` point to the live copies while the database persists across releases. |

Your local SSH key must be able to reach `devplc` to run `deploy.sh`. Test VMs (`devplc`, `polis2`) carry the platform tag `zuzalu` and require a key scoped to that tag (`ssh-key add --tag=zuzalu`, configured per host in `~/.ssh/config`); keys scoped only to `seas4` are rejected. If a shared checkout is not on the latest `main`, clone a separate copy rather than moving someone else's `main`. On the day the VM was provisioned (2026-11-20), that SSH key did not exist yet, so the initial setup ran `remote.sh` inside the VM via the platform HTTPS API.

Identities registered in the test directory exist only in the test environment and cannot be resolved in production, and vice versa.
