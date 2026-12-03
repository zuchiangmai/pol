---
name: pol-pr
description: Prepare, verify, and open a pull request for pol following CONTRIBUTING.md, then hand straight on to pol-merge. Use when a task's change is finished and verified, when asked to create or open a PR, submit changes, or check whether a branch is PR-ready.
---

# Open a pull request (`pol-pr`)

Follow [CONTRIBUTING.md](../../../CONTRIBUTING.md) as the authoritative policy, and its section "From Change to Preview" for the end-to-end workflow. Once your change is finished and `npm run verify` passes locally, open the PR without asking, then proceed immediately to [pol-merge](../pol-merge/SKILL.md) to wait for CI and merge it yourself (owner policy, 2026-11-26). Never push directly to `main`.

## 1. Preflight checks

Run these checks before drafting the PR:

1. **Branch & scope**:
   - Fetch the latest base with `git fetch origin main`. A PR branch may contain multiple commits. Rebase onto `origin/main` only when the branch conflicts with `main`; if it merely lags `main`, open, verify, and merge as-is because PR CI already verifies the head merged into `main` ([pol-merge](../pol-merge/SKILL.md)). Use `git push --force-with-lease` when updating a rebased PR branch.
   - Run `git status -sb` and `git diff --stat origin/main...HEAD`.
   - Confirm you are on a feature branch (not `main`) and the working tree is clean (or ready to commit).
   - Confirm the branch solves **one focused problem**. Flag unrelated refactors or undiscussed kernel/architecture changes (`packages/zu`, `packages/boot`, `packages/contract`, sandbox/grant rules).
2. **Package versions & changelogs**:
   - Confirm the branch changes no package's `version` and no `CHANGELOG.md` under `apps/*`, `packages/*`, or `market/*` (`git diff --stat origin/main...HEAD -- '*CHANGELOG.md'` prints nothing). Parallel PRs that edit them conflict with each other, and the workshop detects new app versions by bundle CID rather than semver.
   - The repo owner bumps versions and writes changelog entries at release time; branch commits and the merge commit on `main` record each change.
3. **Ratchet & commit hygiene**:
   - Confirm none of `scripts/check-*-exempt.json` grew.
   - Confirm every commit ahead of `origin/main` has an English-only commit message.
4. **Full regression gate**:
   - Run `npm run verify` and confirm exit code `0`. Fix any failure before proceeding; never bypass or weaken checks.
5. **Evidence check**:
   - Verify regression tests cover the change (including an offline/local-first case for new user-facing writes or flows).
   - If UI changed, inspect it in a real browser and document what you observed in `Verification` (widths, light and dark themes, routes, timings). Attach before/after screenshots on GitHub when possible; if your environment cannot upload media, note that in the PR—it does not block merging. Never commit PR-only screenshots into git.

## 2. Draft the PR

Follow [.github/PULL_REQUEST_TEMPLATE.md](../../../.github/PULL_REQUEST_TEMPLATE.md):

- **Title**: English Conventional Commit (`feat(scope): ...`, `fix(scope): ...`, `docs(...): ...`). Because `pol` merges with a **merge commit** (never squash), the PR title becomes the merge commit subject and every commit on the branch lands intact on `main`, so each commit message must stand on its own in English.
- **Body**: concise `Problem`, `Change`, `Non-goals`, concrete `Verification` (exact commands + observed results, never bare "tests pass"), completed `Checklist`, and a closing attribution line naming the model and harness used.
- **Issue**: when the work comes from an Issue, open `Problem` with `Closes #<n>` so merging closes the Issue and moves its board card to `完成` ([pol-issue](../pol-issue/SKILL.md)). Use `Refs #<n>` when the Issue stays open after this PR, or omit when there is no Issue.

## 3. Submit, then merge

1. Push the branch (`git push -u origin <branch>`) and create the PR with `gh pr create --base main --title "..." --body-file <file>` without waiting for confirmation.
2. Immediately run [pol-merge](../pol-merge/SKILL.md) on the new PR: wait for CI, assess risk, merge, and verify preview deployment.
3. Report the PR URL, merge commit SHA, preview deploy outcome, and any unverified items.
