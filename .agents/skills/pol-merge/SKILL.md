---
name: pol-merge
description: Wait for CI on a pol pull request, assess merge risk, merge it with a merge commit (not squash), and report the preview deploy that follows. Use right after opening your own PR with pol-pr, or when the repo owner asks to review or merge a PR.
---

# Wait for CI and merge a pull request (`pol-merge`)

**Your own PR** (one you opened for your task): wait for CI and merge it yourself when checks pass and section 2 finds no reason to stop—no owner prompt required (owner policy, 2026-11-26: agents wait for CI and merge automatically without waiting for a command). **Someone else's PR**: merge only when the owner asks for it in the current conversation. Never touch production (`zuchiangmai.com`, `deploy/zuchiangmai.com/deploy.sh`, `rollback.sh`, or production SSH) unless the owner explicitly orders it in the current conversation.

A merge is a deploy: merging to `main` deploys to the preview environment (https://polis.exe.xyz) once `Verify` passes, and a deploy that fails its health check rolls back automatically ([deploy/polis.exe.xyz/README.md](../../../deploy/polis.exe.xyz/README.md)).

Deploy to the preview only via merge unless the owner explicitly orders otherwise in the current conversation: do not run `deploy/polis.exe.xyz/deploy.sh` or `reset.sh`, do not run `ship.sh` or `install.sh` on the preview machine, do not start or re-run the `Deploy preview` workflow (Run workflow or Re-run on the Actions page, `gh workflow run`, `gh run rerun`), and do not re-run `CI` on `main` (once it passes it deploys again). Standing notes in documents or task cards saying "deploy to preview" are not an order.

The repository is public: `Protect main` ruleset and `.github/CODEOWNERS` guard `main`, required checks (`Verify`), and deployment paths. Still verify CI status before merging.

## 0. Wait for CI

```sh
gh pr checks <num> --watch --fail-fast
```

- Green: proceed to section 1.
- Red: inspect the failure log with `gh run view <run> --log-failed`.
  - Caused by your change: fix it on the branch, push, and wait again.
  - `main` is red in the same place (`gh run list --workflow ci.yml --branch main --limit 3`): PR runs test the head merged into `main`, so they stay red until `main` is fixed. Once the fix lands on `main`, rebase onto `origin/main`, `git push --force-with-lease`, and wait again.
  - Unrelated flake (the PR touches nothing on the failing path and the same failure has appeared on `main` or another PR): re-run this PR's failed job once (`gh run rerun <run> --failed`) and wait again. If red a second time, stop and report to the owner.
- Never re-run `CI` on `main` or the `Deploy preview` workflow.

## 1. Inspect live PR state

Fetch fresh state from GitHub (do not rely on cached summaries):

```sh
gh pr view <num> --json number,title,headRefName,headRefOid,baseRefName,state,isDraft,mergeable,mergeStateStatus,author,body,files
gh pr checks <num>
gh pr diff <num>
```

Check hard prerequisites:
- Target base is `main`, PR is open, not a draft, and `mergeable` (no conflicts). Merge a branch that merely lags `main` as-is; rebase only on conflict (section 3).
- PR title is a clean English Conventional Commit (it becomes the merge commit subject on `main`), and every commit on the branch has a standalone English message.
- CI `Verify` (`npm run verify`) is green on the exact `headRefOid`.
- Complies with [AGENTS.md](../../../AGENTS.md): single focused problem, concrete verification evidence, regression/offline tests where applicable, release hygiene satisfied (root `package.json` unversioned, `CHANGELOG.md` and internal `packages/*` library versions frozen in PRs, and only forward `X.Y.Z` bumps on `market/*`, `apps/*`, or `packages/app-*` when an app explicitly versions its release), and no grown `scripts/check-*-exempt.json`.

## 2. Output merge-risk assessment

Produce a concise verdict before mutating anything:

```text
Merge risk: <low | medium | high>
Head SHA: <short-sha>
```

Evaluate four axes (`ok` / `watch` / `blocker`):
- **Alignment**: diff matches stated Problem and Non-goals; no sneak-in refactors or undiscussed kernel/architecture shifts.
- **Impact**: blast radius; explicitly call out any edits to `packages/zu`, `packages/boot`, `packages/contract`, sandbox/grants (`grantOf`, `appSurface`), record shapes, `vendor/`, `deploy/`, or `.github/workflows/`. Weigh what testers will immediately hit on preview.
- **Verification**: automated regression + offline coverage + UI checked in a browser (before/after screenshots attached when possible, or observed browser details recorded in `Verification`).
- **Rollback cost**: whether record schemas, wire formats, and public contracts remain backward-compatible so a single `git revert` cleanly backs the change out.

Stop here and hand the PR to the owner with the assessment when any of these holds:
- the owner only asked for a review;
- a check is failing, or any axis is `blocker`;
- merge risk is `high`;
- your own PR touches any path listed under **Impact** above.

Otherwise, for your own PR, proceed to merge.

## 3. Merge

For your own PR cleared by section 2, or someone else's PR the owner asked you to merge in the current conversation:

1. **Recheck the head**: run `gh pr view <num> --json headRefOid,mergeable`. Confirm `headRefOid` matches the verified SHA.
   - `MERGEABLE` (whether up-to-date with `main` or behind it): merge directly. Do not rebase a non-conflicting branch and do not re-run CI (owner policy, 2026-12-02: rebase only on conflict; PR CI already verified the merge result, and `main` CI re-verifies behind merges in full).
   - `CONFLICTING`: `git fetch origin main`, rebase onto `origin/main`, resolve conflicts, `git push --force-with-lease`, and return to section 0 for the new head (on someone else's branch, let the author resolve). Stop and report after three conflict rounds.
   - `UNKNOWN`: wait briefly and query again.
2. **Merge with a merge commit**, never squash (owner policy, 2026-11-27). Branch commits land intact on `main`, and `git log --first-parent main` reads one line per PR. Omit `--delete-branch` when running inside `.worktrees/*` (it tries to check out `main` locally after GitHub merges and fails with `fatal: 'main' is already used by worktree`):
   ```sh
   gh pr merge <num> --merge --match-head-commit <headRefOid> --subject "<PR title> (#<num>)"
   ```
   Delete the remote branch separately (if not auto-deleted by repo setting) and remove the worktree:
   ```sh
   git push origin --delete <branch>
   git -C <pol> worktree remove --force <worktree>
   ```
3. **Verify the merge and preview deploy**:
   - Confirm the merged commit SHA on `main`.
   - Once `CI` passes on `main`, `Deploy preview` (`.github/workflows/deploy-preview.yml`) deploys the commit. Follow it with `gh run list --repo zuchiangmai/pol --workflow deploy-preview.yml --limit 3` and `gh run watch <run id> --repo zuchiangmai/pol`, and check `curl -fsS https://polis.exe.xyz/version.json`.
   - A skipped deploy is normal if a newer release already includes the commit (preview never moves backward).
   - If the deploy run is red, report its summary to the owner and wait for instructions before re-deploying or rolling back.
   - If `CI` on `main` turns red, the commit is not deployed. Inspect `gh run view <run> --log-failed` and never re-run `main` CI:
     - Caused by your merge: fix forward by opening a new fix PR off `origin/main` through [pol-pr](../pol-pr/SKILL.md) instead of reverting, while other PRs continue merging (owner policy, 2026-11-27).
     - Unrelated or unclear root cause: stop and report to the owner.
   - Report the merged commit SHA, branch cleanup status, and preview deploy run link/outcome.
