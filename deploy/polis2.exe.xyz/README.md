# polis2.exe.xyz: Second Test City

Testing multi-city switching inside a single web app (zumind 0157) requires at least two live cities: preview https://polis.exe.xyz is the first, and this deployment is the second (configured in `layer.json`).

| Component | Setup |
|---|---|
| Directory | Uses the test `did:zu` directory https://devplc.zuzalu.ink (`deploy/devplc.zuzalu.ink/`); the city's DID is registered there and indexed by its city index. |
| Host | `pol --profile dev` with `layer.json`: disables the local dev directory, sets the city endpoint to https://polis2.exe.xyz, handle `polis2.exe.xyz`, and open admission (`admit: open`). |
| Web page | Built with `VITE_DIRECTORY=https://devplc.zuzalu.ink`; no same-network relay runs on this machine. nginx asks the host for the page first so the host fills `<head>` from the city's card (`packages/city-head`, zumind 0173), falling back to static `index.html` if the host does not answer; `layer.json` sets `noindex: true` to keep search engines out. |
| Post-deploy smoke | `deploy.sh` curls the page, `zu-svc`, and `pol-city`, then runs `release-smoke.ts head` to verify that the home page title matches the city name, `<head>` comes from the host, and `robots.txt` and `sitemap.xml` are served by the host. |
| Deployment | `deploy/polis2.exe.xyz/deploy.sh`, matching preview: ships `HEAD` into a per-release directory while preserving `/srv/pol-data`. |

Your local `exe.dev` SSH key must be able to reach `polis2` to run `deploy.sh`: the VM carries the `zuzalu` tag and requires a key scoped to that tag (see `deploy/devplc.zuzalu.ink/README.md`). On the day the VM was created (2026-11-20), that SSH key was not set up yet, so the first two deployments ran `remote.sh` on the VM via `exe.dev`'s HTTPS API.
