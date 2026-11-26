---
name: pol-pr
description: Prepare, verify, and open a pull request for pol following CONTRIBUTING.md. Use when asked to create a PR, open a PR, submit changes for review, or check whether a branch is PR-ready (开 PR、提交 PR、检查 PR 是否就绪).
---

# Open a pull request (`pol-pr`)

Follow [CONTRIBUTING.md](../../../CONTRIBUTING.md) as the authoritative policy. Never push or open a PR unless the user explicitly asked. Never push directly to `main` or merge the PR yourself (only the repo owner merges).

## 1. Preflight checks

Run these checks before drafting the PR:

1. **Branch & scope**:
   - Fetch the latest base with `git fetch origin main`. The PR branch may contain multiple commits. If it is behind, rebase it onto `origin/main` before final verification. Use `git push --force-with-lease` when updating a published PR branch after a rebase.
   - Run `git status -sb` and `git diff --stat origin/main...HEAD`.
   - Confirm you are on a feature branch (not `main`) and the working tree is clean (or ready to commit).
   - Confirm the branch solves **one focused problem**. Flag unrelated refactors or undiscussed kernel/architecture changes (`packages/zu`, `packages/boot`, `packages/contract`, sandbox/grant rules).
2. **Package versions & changelogs**:
   - List every touched workspace package under `apps/*`, `packages/*`, and `market/*`.
   - Confirm each modified package bumped its patch version (`0.x.Y`) in `package.json` and added a dated top entry in its `CHANGELOG.md` (unless the user explicitly deferred shared-package bumping to rebase time).
3. **Ratchet & commit hygiene**:
   - Confirm none of `scripts/check-deps-exempt.json`, `scripts/check-ui-exempt.json`, or `scripts/check-explicit-exempt.json` grew.
   - Confirm every commit not on `origin/main` has an English-only message.
4. **Full regression gate**:
   - Run `npm run verify` and confirm exit code `0`. If anything fails, fix it before proceeding; never bypass or weaken checks.
5. **Evidence check**:
   - Verify regression tests cover the change (including an offline/local-first case for new user-facing writes or flows).
   - If UI changed, remind the user to attach before/after screenshots or a short recording on GitHub (never commit PR-only media into the repo).

## 2. Draft the PR

Follow [.github/PULL_REQUEST_TEMPLATE.md](../../../.github/PULL_REQUEST_TEMPLATE.md):

- **Title**: English Conventional Commit (`feat(scope): ...`, `fix(scope): ...`, `docs(...): ...`). Remember `pol` uses **Squash and merge**, so the PR title becomes the commit message on `main`.
- **Body**: concise `Problem`, `Change`, `Non-goals`, concrete `Verification` (exact commands + observed behavior, not just "tests pass"), completed `Checklist`, and a closing attribution line naming the model and harness used.

## 3. Confirm and submit

1. Present the drafted title, body, changed packages, and verification summary to the user.
2. Wait for user confirmation unless the user already explicitly asked you to create the PR directly in this turn.
3. Push the branch (`git push -u origin <branch>`) and open the PR with `gh pr create --base main --title "..." --body "..."`.
4. Return the full PR URL and note any remaining items (e.g., UI screenshots to upload or CI checks running).
