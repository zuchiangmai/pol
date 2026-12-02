# localhost-plc: Local Development Against the Test Directory

By default, `npm run dev` starts an in-memory `did:zu` directory (`:4101`), so identities exist only on your machine and external services cannot resolve them. Use this layer when your local city and identities need to live in a shared directory (for backend integration debugging or cross-city discovery with the test cities): both the host and the web app point to the test directory `https://devplc.zuzalu.ink` (`deploy/devplc.zuzalu.ink/`, zumind 0162).

```sh
npm run pol -- --profile dev --patch deploy/localhost-plc/layer.json     # host on :4100, data in .dev-data-plc/
VITE_DIRECTORY=https://devplc.zuzalu.ink npx vite apps/web --port 4102 --strictPort
```

Notes:

- Genesis operations for your local city and any identities created here are submitted to the **test directory** and are publicly visible there (with the city endpoint recorded as `http://localhost:4102`). The test directory is append-only; use test identities rather than real names.
- Before 2026-11-20, this layer pointed at the production directory `https://plc.zuzalu.ink`, leaving 7 development identities permanently recorded there (the directory is append-only). Development no longer writes to the production directory.
- Which directory the Health and Health Desk development backend (`https://api-dev-health.4seas.xyz`, used by every origin except `zuchiangmai.com`) queries to verify signing keys is configured on that backend. If it still queries the production directory, identities created here will fail lookup and signed requests will return `auth`; configure that backend to query the test directory.
- Local state is stored in `.dev-data-plc/`, separate from the default `.dev-data/`, and identities are not interchangeable between the two. Any identities created in `.dev-data-plc/` before switching directories do not exist in the test directory; delete `.dev-data-plc/` and recreate them if needed.
- The backend only answers origins on its CORS allowlist, which must include `http://localhost:4102` and `4112`.
