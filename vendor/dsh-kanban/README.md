# City Workflow kernel

The city host uses the store and schedule calculation from [alpacachen/dsh-kanban](https://github.com/alpacachen/dsh-kanban/tree/c2bd39253bd0992bfb994a3a0312824a9f9ad936), version 1.14.1, commit `c2bd39253bd0992bfb994a3a0312824a9f9ad936`, under the accompanying MIT license. It runs on Node SQLite inside the Pol host.

## Snapshot and local integration

- Keep `workflow/schedule.ts`, `src/client/lib/workflow-types.ts`, both upstream store tests, and the license byte-for-byte. Put the exact DDL from `docs/workflow-model.schema.sql` inside an exported template literal in `docs/workflow-model.schema.ts` so a single-file CLI can load the same schema without a filesystem asset.
- Keep upstream `workflow/store.ts` with the schema import, a workspace ownership check on open, and an isolated `pol-agent/v1` branch. The branch binds a trusted host job receipt to a city, task, visit, attempt, prompt and result. Its artifact snapshot is a bounded UTF-8 result or reference with a verified content hash. No DSH execution or synthetic session is required. Preserve the upstream evidence validator for DSH attempts.
- Keep the lifetime single-writer reservation on a separate private SQLite file (`workflow.sqlite.owner.sqlite`) so it survives commits and rollbacks on the data connection. `workflow.sqlite` uses WAL (`PRAGMA busy_timeout=5000`) with per-command `BEGIN IMMEDIATE ... COMMIT` / `ROLLBACK` transactions (holding no idle write transaction between commands) so WAL checkpoints and backup readers run cleanly while the host is active.
- Expose the subset used by Pol in `index.js` and `index.d.ts`. The host owns identity, payment checks, routing, dispatch and reconciliation. Keep the store and its owner tokens off every remote surface.

## Upgrading

Diff these files against the pinned commit. Refresh upstream files and both tests, preserve database migrations and port only the necessary changes above. Remove local changes when the same extension points exist upstream. Run `npx vitest run vendor/dsh-kanban/test packages/svc-workflow/test/kernel scripts/workflow-backup.test.ts` on a supported Node version, then verify the bundled CLI and a host restart.
