---
name: pol-pr
description: Prepare, verify, and open a pull request for pol following CONTRIBUTING.md, then hand straight on to pol-merge. Use when a task's change is finished and verified, when asked to create or open a PR, submit changes, or check whether a branch is PR-ready (开 PR、提交 PR、检查 PR 是否就绪).
---

# Open a pull request (`pol-pr`)

Follow [CONTRIBUTING.md](../../../CONTRIBUTING.md) as the authoritative policy, and its section 「从改动到上线」 for the whole path. When your task's change is finished and `npm run verify` passes, open the PR without asking, then go on with [pol-merge](../pol-merge/SKILL.md): wait for CI and merge it yourself (the owner, 2026-11-26: 「我希望agent能自动的等CI通过，自动的手动合并，不要我的命令。」). Never push directly to `main`.

## 1. Preflight checks

Run these checks before drafting the PR:

1. **Branch & scope**:
   - Fetch the latest base with `git fetch origin main`. The PR branch may contain multiple commits. Rebase onto `origin/main` before final verification whenever the branch is behind it, so the PR is opened and verified on the latest `main`; a branch behind `main` is rebased again before it is merged ([pol-merge](../pol-merge/SKILL.md)). Use `git push --force-with-lease` when updating a published PR branch after a rebase.
   - Run `git status -sb` and `git diff --stat origin/main...HEAD`.
   - Confirm you are on a feature branch (not `main`) and the working tree is clean (or ready to commit).
   - Confirm the branch solves **one focused problem**. Flag unrelated refactors or undiscussed kernel/architecture changes (`packages/zu`, `packages/boot`, `packages/contract`, sandbox/grant rules).
2. **Package versions & changelogs**:
   - Confirm the branch changes no package's `version` and no `CHANGELOG.md` under `apps/*`, `packages/*`, and `market/*` (`git diff --stat origin/main...HEAD -- '*CHANGELOG.md'` prints nothing). Parallel PRs that edit them conflict with each other, and the workshop tells a new version of an app by its code's cid, not by the number.
   - The repo owner bumps a version and writes its changelog entry when cutting one; the commits and the merge commit on `main` are the record of each change.
3. **Ratchet & commit hygiene**:
   - Confirm none of `scripts/check-deps-exempt.json`, `scripts/check-ui-exempt.json`, or `scripts/check-explicit-exempt.json` grew.
   - Confirm every commit not on `origin/main` has an English-only message.
4. **Full regression gate**:
   - Run `npm run verify` and confirm exit code `0`. If anything fails, fix it before proceeding; never bypass or weaken checks.
5. **Evidence check**:
   - Verify regression tests cover the change (including an offline/local-first case for new user-facing writes or flows).
   - If UI changed, check it in a browser yourself and write what you saw in `Verification` (widths, light and dark, addresses, timings). Attach before/after screenshots on GitHub if you can; if you cannot, say so in the PR. It does not hold the merge. Never commit PR-only media into the repo.

## 2. Draft the PR

Follow [.github/PULL_REQUEST_TEMPLATE.md](../../../.github/PULL_REQUEST_TEMPLATE.md):

- **Title**: English Conventional Commit (`feat(scope): ...`, `fix(scope): ...`, `docs(...): ...`). Remember `pol` merges with a **merge commit** (not squash): the PR title becomes the merge commit's subject, and every commit on the branch lands on `main` as it is, so each needs an English message that reads on its own.
- **Body**: concise `Problem`, `Change`, `Non-goals`, concrete `Verification` (exact commands + observed behavior, not just "tests pass"), completed `Checklist`, and a closing attribution line naming the model and harness used.
- **Issue**: when the work came from an issue, `Problem` opens with `Closes #<n>`; merging then closes the issue and moves its card to `完成` ([pol-issue](../pol-issue/SKILL.md)). Write `Refs #<n>` when the issue stays open after this PR, and drop the line when there is no issue.

## 3. Submit, then merge

1. Push the branch (`git push -u origin <branch>`) and open the PR with `gh pr create --base main --title "..." --body-file <file>`. No confirmation is needed.
2. Go on with [pol-merge](../pol-merge/SKILL.md) for this PR: wait for CI, assess, merge, watch the preview deploy.
3. Report the PR URL with the merge and deploy results, and anything not verified (e.g., screenshots not attached).
