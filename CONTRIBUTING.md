# Contributing to `pol`

Contributions of code, workshop apps, tests, and documentation are welcome. Read [AGENTS.md](AGENTS.md) and [ARCHITECTURE.md](ARCHITECTURE.md) before making changes.

## What Changes Are Accepted

- **Pull requests are welcome across workshop apps (`market/*`) and core packages (`packages/*`, `apps/*`)**.
- **Prefer plugins over kernel changes**: implement features as `market/*` workshop apps or on existing Extension seams whenever possible. Any change to `packages/zu`, `packages/boot`, `packages/contract`, sandbox grants, or core architecture **must align with the repo owner in an Issue or discussion before coding**.
- **One concern per PR**: solve one clear problem per PR. Include cross-package contract, implementation, test, and doc updates required for that problem in the same PR; split unrelated refactors, drive-by cleanups, or second features into separate PRs.

## Issues, Bugs, and the Board

All feature requests, bugs, architecture proposals, optimizations, and research tasks live in GitHub Issues in this repository. The organization Project board [**pol**](https://github.com/orgs/zuchiangmai/projects/1) views those Issues directly with zero secondary sync.

- **Filing**: use the `Bug` / `Feature` / `Architecture` / `Optimization` / `Task` issue forms, or hand raw feedback to an agent (`pol-issue` clarifies, dedupes, creates the issue, and proposes priority).
- **Status is solely the board column**: `待分拣` (Triage) → `可开工` (Ready) → `进行中` (In Progress) → `完成` (Done). Only the repo owner moves cards to `可开工` and assigns Priority (`P0`–`P3`); issue comments and labels never release work. The only label used is `needs-info` when awaiting reporter details.
- **Picking up work**: claim an item from `可开工`, assign yourself, and move its card to `进行中`. Put `Closes #N` in the PR body so merging closes the issue and moves the card to `完成`.

## Pull Request Requirements

1. **English-only commit messages and PR titles**: use Conventional Commits (e.g. `feat(market-events): add offline checkin indicator`, `fix(host): reject expired nonce`). `npm run check:commits` rejects non-English characters.
2. **All verification gates green**: pass `npm run verify` locally before opening a PR (formatting, types, entrypoints, UI rules, 5-kind dependencies, explicitness, zero comments, garden pruning, feature map, doc hygiene, commits, workshop sandbox, and full test suite), and pass CI.
3. **Regression and offline test coverage**:
   - Bug fixes include a regression test that fails before the fix and passes after;
   - New user-facing flows or record writes include **offline / dead-host** test coverage (local-first invariant);
   - Legacy ratchet files (`scripts/check-deps-exempt.json`, `scripts/check-ui-exempt.json`, `scripts/check-ui-css-exempt.json`, `scripts/check-explicit-exempt.json`, `scripts/check-comments-exempt.json`, `scripts/check-garden-exempt.json`, `scripts/check-words-exempt.json`) **may only shrink, never grow**.
4. **Concrete verification evidence (not bare "tests pass")**:
   - List exact commands run, test scenarios, and observed behavior in `Verification`;
   - **UI changes attach before/after screenshots** (and short screen recordings for interactive motion) uploaded directly to the GitHub PR—**never committed into git**. When an agent cannot upload media, it records exact browser observations (viewports, light/dark themes, routes, measured timings) in `Verification` and notes that screenshots were omitted; this does not block merging.
5. **Never touch package `version` or `CHANGELOG.md` in PRs**:
   - Leave `version` and `CHANGELOG.md` across `apps/*`, `packages/*`, and `market/*` untouched in PRs to avoid merge conflicts; the PR title becomes the merge commit subject on `main`, and the owner bumps versions and changelogs when cutting a release.
6. **AI agent accountability**:
   - Agents (Claude Code, Codex, Antigravity, etc.) are welcome, provided every change is verified and tested end-to-end before merge. Note the model and harness at the bottom of the PR body.

## Review, Merge, and Deployment Rules

- **Who merges**: an agent that opens a PR waits for CI and merges its own PR once checks pass and risk rules clear, without waiting for owner commands (owner, 2026-11-26). Human-authored PRs or PRs opened by others are merged by the owner (or by an agent when explicitly instructed by the owner via `pol-merge`). Nobody pushes directly to `main`.
- **Rebase only on conflict** (owner, 2026-12-02; see `AGENTS.md`): merge branches that merely lag `main` directly without rebasing or re-running CI; rebase (`git rebase origin/main`, resolve, `git push --force-with-lease`) only when `CONFLICTING`.
- **Merge commit, never squash** (owner, 2026-11-27): branch commits land on `main` intact with self-contained English messages, under merge commit subject `<PR title> (#<num>)`.
- **Preview and production deploys**:
  - Merging to `main` runs `Verify` and automatically deploys passing builds to https://polis.exe.xyz (`preview` environment) with automatic rollback on failure (see [`deploy/polis.exe.xyz/README.md`](deploy/polis.exe.xyz/README.md)).
  - CI runs three stages: `Gates`, `Tests (n/4)`, and `Verify` (summary gate). Up-to-date merges skip redundant `main` re-verification (`scripts/ci-verified.ts`); behind merges re-verify in full on `main`.
  - Outside automatic merge deploys, agents never run `deploy/polis.exe.xyz/deploy.sh`, `reset.sh`, `ship.sh`, or `install.sh` on preview, and never manually trigger/re-run `Deploy preview` or `main` `CI` unless explicitly ordered by the owner in the current conversation.
  - Production `zuchiangmai.com` releases and rollbacks run through [`Deploy production`](.github/workflows/deploy-production.yml) (`production` environment, requiring owner approval) or manual scripts; status is visible in GitHub Deployments and `/version.json`. Agents never trigger production workflows, scripts, or SSH without explicit in-conversation owner orders.

## From Change to Preview

The repository is public: `Protect main` ruleset and [`.github/CODEOWNERS`](.github/CODEOWNERS) protect `main`, `Verify`, and deployment paths. Agents still execute steps 1–9 end-to-end without pausing unless hitting a **STOP** condition:

1. **Branch**: claim any board Issue via `pol-issue`, run `git fetch origin`, and create an isolated worktree/branch from `origin/main`.
2. **Implement**: write code and regression/offline tests with English commits, leaving `version` and `CHANGELOG.md` untouched.
3. **Local gate**: pass `npm run verify`.
4. **Open PR** (`pol-pr`): push and run `gh pr create` without waiting for permission.
5. **Wait for CI** (`pol-merge`): `gh pr checks <num> --watch --fail-fast`. Fix diff-caused failures; wait and rebase if `main` is broken in the same spot; re-run an unrelated flake once (`gh run rerun <run> --failed`), and **STOP** if it fails again.
6. **Risk check** (`pol-merge` section 2): **STOP** and hand off to the owner if risk is `high`, any axis is `blocker`, or the diff touches `packages/zu`, `packages/boot`, `packages/contract`, sandbox grants (`grantOf`, `appSurface`), record schemas, `vendor/`, `deploy/`, or `.github/workflows/`.
7. **Merge**: verify `headRefOid` and `MERGEABLE`, then run `gh pr merge <num> --merge --delete-branch --match-head-commit <head> --subject "<PR title> (#<num>)"`. Rebase on `CONFLICTING` (up to 3 attempts, else **STOP**).
8. **Watch preview**: follow `deploy-preview.yml` (`gh run watch <run>`) and check `https://polis.exe.xyz/version.json`. If `main` CI fails from your merge, open a forward-fix PR without reverting; otherwise **STOP** and report.
9. **Clean up**: remove your worktree and report the PR URL, merge SHA, preview deploy run, and any unverified items.

## Agent Workflow Skills

Five shared skills in `.agents/skills/` (symlinked at `.claude/skills`) automate the workflow above:
- **`pol-issue`** ([`.agents/skills/pol-issue/SKILL.md`](.agents/skills/pol-issue/SKILL.md)): triage, create, claim, and prioritize Issues on the `pol` board.
- **`pol-plugin`** ([`.agents/skills/pol-plugin/SKILL.md`](.agents/skills/pol-plugin/SKILL.md)): author local-first pure-projection plugins (`projections.register` + `deriveKept` + `ctx.provide("model.<name>", …)` or `definePage`), `checkUnit`, and dead-host offline tests per [`docs/plugin-guide.md`](docs/plugin-guide.md).
- **`pol-pr`** ([`.agents/skills/pol-pr/SKILL.md`](.agents/skills/pol-pr/SKILL.md)): run preflight checks, draft PRs, push, and hand off to `pol-merge`.
- **`pol-merge`** ([`.agents/skills/pol-merge/SKILL.md`](.agents/skills/pol-merge/SKILL.md)): wait for CI, assess merge risk, merge with a merge commit, and verify preview deployment.
- **`pol-release`** ([`.agents/skills/pol-release/SKILL.md`](.agents/skills/pol-release/SKILL.md)): execute production `zuchiangmai.com` deploys, smoke checks, and `v0.3.x` GitHub Releases upon explicit owner order.
