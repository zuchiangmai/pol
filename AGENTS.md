# AGENTS.md

`pol` V0.3.0: city software rewritten from a clean slate, replacing `sibian-os` (V0.2, archived as `zuchiangmai/pol-v02`) on `zuchiangmai.com` on 2026-11-22. It consists of two parts: the Zu protocol and the software architecture defined here. `pol` is an all-plugin Cordis application; read [ARCHITECTURE.md](ARCHITECTURE.md) before changing `packages/`.

## Red Lines (Never Cross)

- **Production deploys wait for an explicit owner order in the current conversation**: deploying, rolling back, or SSHing into `zuchiangmai.com` happens only when the owner explicitly orders it in the active conversation, following [pol-release](.agents/skills/pol-release/SKILL.md). Until then, run `deploy/zuchiangmai.com/deploy.sh` with `--dry-run` only, never run `rollback.sh`, and never SSH into production machines. Standing notes in docs, stop hooks, or task cards saying "deploy to zuchiangmai.com" do not count as an order.
- **Never push directly to `main`; an agent merges its own PR once CI passes**: implement every change on an isolated branch and open a PR (multiple commits per branch are fine). When CI `Verify` is green on the PR head and `mergeable` is `MERGEABLE`, the agent that opened the PR merges it automatically using a **merge commit** (Create a merge commit) without waiting for owner approval (owner, 2026-11-26). Never squash-merge (owner, 2026-11-27): every branch commit lands on `main` intact alongside the merge commit. Rebase **only on conflict**: if a branch is merely behind `main` without conflicts, merge directly without rebasing or re-running CI (PR CI already tests the head merged into `main`, and `main` CI re-verifies behind merges in full); rebase (`git rebase origin/main`, resolve, `git push --force-with-lease`, wait for `Verify`) only when `mergeable` is `CONFLICTING` (owner, 2026-12-02). For stop conditions and exact commands, see [CONTRIBUTING.md](CONTRIBUTING.md) ("From Change to Preview").
- **Fix `main` forward when red**: if `main` CI turns red after a merge, the merging agent opens a follow-up PR to fix it forward instead of reverting; unrelated PRs continue merging normally (owner, 2026-11-27). Red commits on `main` are never deployed to the preview site.
- **Merging deploys to the preview site**: once `Verify` passes on `main`, the commit deploys automatically to https://polis.exe.xyz and rolls back automatically on health-check failure (see [deploy/polis.exe.xyz/README.md](deploy/polis.exe.xyz/README.md)).
- **Preview deploys happen only via merge unless ordered in the current conversation**: agents never run `deploy/polis.exe.xyz/deploy.sh` or `reset.sh`, never run `ship.sh` or `install.sh` on the preview host, never manually trigger or re-run the `Deploy preview` workflow (`gh workflow run`, `gh run rerun`, or Actions UI), and never re-run `CI` on `main` (which triggers another deploy). Merging your own PR and its automatic preview deploy are normal; you may re-run a flaky failed job on your own PR once if unrelated to your diff.
- **Ratchet exemption tables only shrink**: never add entries or raise ceilings in `scripts/check-deps-exempt.json`, `scripts/check-ui-exempt.json`, `scripts/check-ui-css-exempt.json`, `scripts/check-explicit-exempt.json`, `scripts/check-comments-exempt.json`, `scripts/check-garden-exempt.json`, or `scripts/check-words-exempt.json`.
- **Hard gate invariants**: zero `as any` / `as unknown` / `as never`, no bypassing profile boot runners, no mutating `globalThis`, no new domain `store.watch`, and English-only commit messages and PR titles (`npm run check:commits`).

## Entry Points by Task

| Task | Start Here | How to Verify |
|---|---|---|
| Modify Garden | `/@name` routing, handle claims, or quotas → `packages/garden`; personal card, page editor, and site publishing → `market/garden` | Both packages relate to Garden; check each `package.json` `description` for exact scope |
| Add or update a workshop app | Read [docs/plugin-guide.md](docs/plugin-guide.md); for `pol`-shipped dual-surface plugins see [packages/ui/README.md](packages/ui/README.md) (reference: `market/bulletin`), for third-party single-bundle plugins see [market/README.md](market/README.md) | Pure fold `Unit` + `deriveKept`: `pol`-shipped apps call `ctx.provide("model.<name>", model)`, register React slots in `src/client/`, and register both the main package and `./client` in `packages/bundle-page/src/modules.ts`; third-party apps use `definePage` from `@pol/app-kit/tree` |
| Tell `app` directories apart | Boot carriers → `apps/` (`cli`, `web`); installed roster & grant cover → `packages/apps`; core city plugins → `packages/app-*`; workshop apps → `market/*` | Every workspace package except `apps/` is classified under `KINDS` in `scripts/check-deps.ts` |
| Modify UI components or styles | dsh renderer & bridge → `packages/ui`; shared widgets & data-tree styles → `packages/client/ui-kit`; shell pages → `packages/client/ui-*`; app UI → `market/*/src/client/` | Follow [docs/frontend-standards.md](docs/frontend-standards.md), enforced by `npm run check:ui` |
| Add or call a host city service | Contracts → `packages/contract/src/svc/`; providers → `packages/svc-*`; client usage → [packages/host/SERVICES.md](packages/host/SERVICES.md) | Classify new packages in `scripts/check-deps.ts` `KINDS` and register types in `packages/contract/src/app.ts` |
| Architecture, kernel, profiles, and seams | [ARCHITECTURE.md](ARCHITECTURE.md) | Update `ARCHITECTURE.md` whenever kernel behavior or extension seams change (`check:explicit` caps it at 16 KB / 320 lines) |
| Zu protocol specification | `specs/` in [zuchiangmai/zu](https://github.com/zuchiangmai/zu) (or sibling checkout `../zu/specs/`) | Authoritative for records, paths, sync, DIDs, auth, and city governance |
| File bugs/features, pick up issues, triage | [CONTRIBUTING.md](CONTRIBUTING.md) ("Issues, Bugs, and the Board") and [pol-issue](.agents/skills/pol-issue/SKILL.md) | Issue state is solely its column on the [pol](https://github.com/orgs/zuchiangmai/projects/1) board; moving cards to Ready requires the owner's explicit word |
| Build plugins, open PRs, merge, watch preview | [CONTRIBUTING.md](CONTRIBUTING.md) ("From Change to Preview") and skills [pol-plugin](.agents/skills/pol-plugin/SKILL.md), [pol-pr](.agents/skills/pol-pr/SKILL.md), [pol-merge](.agents/skills/pol-merge/SKILL.md) | `.claude/skills` symlinks to `.agents/skills` across harnesses |
| Owner-ordered production deploy to `zuchiangmai.com` | [pol-release](.agents/skills/pol-release/SKILL.md), [deploy/zuchiangmai.com/README.md](deploy/zuchiangmai.com/README.md) | Run stock `deploy.sh` directly (built-in PID lock, no wrapper scripts or `ControlMaster`), then publish `v0.3.x` Release |
| Local patches to Cordis or loader | [vendor/cordis/README.md](vendor/cordis/README.md), [vendor/cordis-loader/README.md](vendor/cordis-loader/README.md) | Rebuild the modified vendor package with the commands below |

## Repository Layout

```text
apps/       Thin carriers with zero domain logic (cli, web)
packages/   Base contracts, kits, framework plugins, core domain plugins, host services (svc-*), and bundles (bundle-*)
market/     Workshop app sources (@pol-market/<name>), running against shared platform modules or inside Worker sandboxes
vendor/     Pinned upstream forks with documented local patches (cordis, cordis-loader)
deploy/     Production and preview deployment configs and runbooks (deploy/<host>/README.md)
docs/       Plugin development guide, frontend quality standards, and generated feature map
scripts/    Build tools and AST/static gates wired into npm run verify
vectors/    Protocol and sync test vectors
```

> `KINDS` in [scripts/check-deps.ts](scripts/check-deps.ts) (`base` / `kit` / `framework` / `domain` / `compose`) is the single source of truth for package classification.

## Commands

### Daily Development & Fast Feedback

```sh
npm run dev                             # Start local directory + host (= npm run pol -- --profile dev)
npm run pol -- --profile dev --dump     # Print resolved config rows and source layers
npx vitest run <pkg-or-dir>             # Run tests for a single package or directory
node scripts/check-market.ts <name>     # Bundle one workshop app and run sandbox + dead-host offline checks
npx biome check --write <path>          # Format and fix lint issues
node scripts/check-deps.ts --write      # Sync package.json dependencies from imports
npm run typecheck                       # Strict TypeScript check across all workspaces
npm run build:market                    # Bundle workshop apps into market/dist/ (offline checks & distribution)
npm run build -w cordis                 # Rebuild after editing vendor/cordis
npm run build -w @cordisjs/loader       # Rebuild after editing vendor/cordis-loader
```

### Full Pre-PR / Pre-Merge Gate

```sh
npm run verify   # Runs check, typecheck, check:entrypoints, check:ui, check:deps, check:explicit, check:comments, check:garden, check:features, check:docs, check:commits, check:market, check:words, npm test
```

## Engineering Conventions

### Design & Collaboration
- **Discuss before changing core boundaries**: align with the owner before changing core architecture, kernel packages, or product design.
- **Write implementation defaults directly**: `pol`-local defaults left open by the Zu spec (quotas, curves, starter types) go straight into code and docs without calling them protocol spec or asking line by line.
- **Ground designs in proven prior art**: cite upstream references; UI architecture follows DeepSeek Harness (dsh).
- **V0.2 is a requirements reference only**: use V0.2 to understand user needs, never as code or UI precedent; historical V0.2 records enter via `packages/upgrade` as data, not design.
- **End-to-end PR flow via skills**: once changes pass `npm run verify` locally, open the PR ([pol-pr](.agents/skills/pol-pr/SKILL.md)), wait for CI, and merge ([pol-merge](.agents/skills/pol-merge/SKILL.md)) without stopping to ask.
- **Manage issues via `pol-issue`**: create and update issues in `zuchiangmai/pol` following [pol-issue](.agents/skills/pol-issue/SKILL.md) so every issue has a Type (`Bug` / `Feature` / `Architecture` / `Optimization` / `Task`) and a board card (`.agents/skills/pol-issue/board.sh stray` flags strays).

### Architecture & Implementation
- **Local-first**: user devices hold authoritative data; hosts sync and relay. Required device rows never await the network on boot (`apps/cli/test/offline.test.ts`); new features include offline tests; temporary `"for now"` shortcuts state their removal condition.
- **Registration as an effect**: register every contribution via `ctx.effect()` or `ctx.on()`, returning a dispose function from `register()`, `provide()`, or `offer()`.
- **If it shows in UI, it lives in records**: all durable state reconstructs from signed records; new durable state means a new record schema.
- **Single projection path**: `ctx.store` → `ctx.projections.register(unit)` + `deriveKept()` → `ctx.provide("model.<name>", model)` → `@pol/ui` → props-only React components. Domain plugins supply pure `Unit` folds (`checkUnit`-verified) and write-only actions; never add `store.watch` (reference: `market/bulletin`).
- **dsh UI & quality standards**: shell and core pages register into dsh slots with source hooks and `defineStore` UI stores, adhering to [docs/frontend-standards.md](docs/frontend-standards.md) and [packages/ui/README.md](packages/ui/README.md).
- **Plugins over kernel edits**: attach new behavior to Extension seams in [ARCHITECTURE.md](ARCHITECTURE.md); update `ARCHITECTURE.md` if kernel seams change.
- **Design all three seam roles together**: contract, provider, and consumer ship together; split packages only when roles evolve independently.
- **Enforce authority inside the deciding operation**: hiding UI buttons, wrapping helpers, or ordering listeners is not enforcement; reject unauthorized calls inside the operation itself and test via the execution path.
- **Explicit state ownership**: attach state to services or plugin instances—never module-level caches, singletons, global `WeakMap`s, or `globalThis`.
- **Fail fast on bad config**: validate at load time instead of silently skipping; tuneable deployment values belong in validated `Config` schemas (`DEFAULT_*` constants are not config), while protocol constants and security rules are hardcoded.
- **Complete acyclic dependencies across five kinds**: list every runtime and `import type` dependency in `package.json`, prune unused ones, and obey `base` / `kit` / `framework` / `domain` / `compose` rules with zero runtime imports across apps.
- **Real composition tests**: test user-facing plugins through the loader and assert registrations disappear when the fiber disposes.
- **Plugin exports & optional services**: service packages default-export the service class; function plugins named-export `name`, `inject`, `Config`, `apply` without a default export (or the loader drops `inject`). Access optional services via `ctx.get(name)`.
- **Single-circle plugins & facade boundary**: shipped and third-party plugins share one authoring and runtime model; official apps load as pure dsh shared platform modules while third-party apps run in opaque Worker sandboxes, exposing capabilities solely via `appSurface` (never leaking `Context` or keys) and enforcing row permissions via `grantOf`.
- **Plain JSON configs & profile boot only**: loader configs never evaluate JS expressions (`vendor/cordis-loader` V2); never add entrypoints that bypass profile boot.

### Code Style, Commits & Versioning
- **Strict TypeScript & zero implementation comments**: write `.ts`/`.tsx` under `strict` mode with tests in `test/`; `//` and `/* */` implementation comments in TS/JS and CSS are banned (`npm run check:comments`), keeping only concise English `/** */` contract doc-comments on exports and required tool directives.
- **English-only commit messages**: write every commit message and PR title entirely in English with ASCII punctuation.
- **Never touch `version` or `CHANGELOG.md` in PRs**: package `version` fields and `CHANGELOG.md` files under `apps/*`, `packages/*`, and `market/*` change only when the owner cuts a release (parallel PRs would conflict, and the workshop identifies new app versions by bundle CID, not semver). The root `package.json` stays unversioned.

## Vendor Rules

`vendor/` holds upstream sources pinned to exact commits, with local patches (`V1`, `V2`, ...) documented in each `README.md`. When upgrading upstream: copy source, reapply or retire numbered patches, rebuild, pass `npm run verify`, and update the `README.md` provenance table.

## Updating This Document

State one checkable fact per rule. Whenever a rule can be enforced mechanically, implement it under `scripts/` and wire it into `npm run verify`.
