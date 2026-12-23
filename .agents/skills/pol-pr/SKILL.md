---
name: pol-pr
description: Prepare, verify, and open a pull request for pol following AGENTS.md, then hand straight on to pol-merge. Use when a task's change is finished and verified, when asked to create or open a PR, submit changes, or check whether a branch is PR-ready.
---

# Open a pull request (`pol-pr`)

Follow [AGENTS.md](../../../AGENTS.md) as the authoritative policy. Once your change is finished and targeted tests plus changed-file checks pass locally, open the PR without asking, then proceed immediately to [pol-merge](../pol-merge/SKILL.md) to wait for PR CI (`Gates` and sharded `Tests`) and merge it yourself (owner policy, 2026-11-26). Never push directly to `main`.

## 1. Preflight checks

Run these checks before drafting the PR:

1. **Branch & scope**:
   - Fetch the latest base with `git fetch origin main`. A PR branch may contain multiple commits. Rebase onto `origin/main` only when the branch conflicts with `main`; if it merely lags `main`, open, verify, and merge as-is because PR CI already verifies the head merged into `main` ([pol-merge](../pol-merge/SKILL.md)). Use `git push --force-with-lease` when updating a rebased PR branch.
   - Run `git status -sb` and `git diff --stat origin/main...HEAD`.
   - Confirm you are on a feature branch (not `main`) and the working tree is clean (or ready to commit).
   - Confirm the branch solves **one focused problem**. Flag unrelated refactors or undiscussed kernel/architecture changes (`packages/zu`, `packages/boot`, `packages/contract`, sandbox/grant rules).
2. **Release hygiene & ratchet**:
   - `npm run check:commits` mechanically enforces English-only commit messages, keeps root `package.json` unversioned, and freezes existing `CHANGELOG.md` files and internal `packages/*` library versions in PRs, while permitting strict forward `X.Y.Z` semver bumps on app packages (`market/*`, `apps/*`, `packages/app-*`) when an app explicitly versions its release.
   - Confirm none of `scripts/check-*-exempt.json` grew.
3. **Local targeted checks (PR CI runs full `Gates` and sharded `Tests`)**:
   - Run targeted tests (`npx vitest run <pkg-or-test>`) and changed-file checks (`npx biome check <changed-files>`, plus `node scripts/check-market.ts <name>` when modifying `market/<name>`) and confirm exit code `0`. Do not run full-repo `npm run verify:static` or `npm run verify` locally; PR CI `Gates` and sharded `Tests` run the full static and test suites automatically. Fix any failure before proceeding; never bypass or weaken checks.
4. **Evidence check**:
   - Verify regression tests cover the change (including an offline/local-first case for new user-facing writes or flows).
   - If user-facing UI files changed (`apps/web`, `packages/ui-*`, `packages/app-*`, `*.tsx`, `*.css`), running a real browser check before `gh pr create` is mandatory: start an isolated `dev-stack` and verify via the `browser` subagent (`Model: "flash"`, recording `BROWSER_HOST_FACTS`) or `scripts/browse.ts` / `npm run fuzz:ui`, and document what you observed in `Verification` (widths, light and dark themes, routes, timings). Skip only when the owner explicitly passes `[skip-browser]`. Attach before/after screenshots on GitHub when possible; if media upload is unavailable, document the observed results without committing PR-only screenshots into git.

## 2. Draft the PR

Follow [.github/PULL_REQUEST_TEMPLATE.md](../../../.github/PULL_REQUEST_TEMPLATE.md):

- **Title**: English Conventional Commit (`feat(scope): ...`, `fix(scope): ...`, `docs(...): ...`). Because `pol` merges with a **merge commit** (never squash), the PR title becomes the merge commit subject and every commit on the branch lands intact on `main`, so each commit message must stand on its own in English.
- **Body**: concise `Problem`, `Change`, `Non-goals`, concrete `Verification` (exact commands + observed results, never bare "tests pass"), and completed `Checklist`.
- **Issue**: when the work comes from an Issue, open `Problem` with `Closes #<n>` so merging closes the Issue and moves its board card to `完成` ([pol-issue](../pol-issue/SKILL.md)). Use `Refs #<n>` when the Issue stays open after this PR, or omit when there is no Issue.

## 3. Submit, then merge

1. Push the branch (`git push -u origin <branch>`) and create the PR with `gh pr create --base main --title "..." --body-file <file>` without waiting for confirmation.
2. Immediately run [pol-merge](../pol-merge/SKILL.md) on the new PR: wait for CI, assess risk, merge, and verify preview deployment.
3. Report the PR URL, merge commit SHA, preview deploy outcome, and any unverified items.
