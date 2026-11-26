---
name: pol-merge
description: Wait for CI on a pol pull request, assess merge risk, squash-merge it, and report the preview deploy that follows. Use right after opening your own PR with pol-pr, or when the repo owner asks to review or merge a PR (等 CI、审查 PR、评估合并风险、合并 PR).
---

# Wait for CI and merge a pull request (`pol-merge`)

**Your own PR** (one you opened for your task): wait for CI and merge it yourself when it passes and section 2 finds no reason to stop. No approval is needed (the owner, 2026-11-26: 「我希望agent能自动的等CI通过，自动的手动合并，不要我的命令。」). **Someone else's PR**: merge only when the owner asks for it in the current conversation. Never touch production (`zuchiangmai.com`, `deploy/zuchiangmai.com/deploy.sh`, `rollback.sh`, or production SSH) unless the owner explicitly orders it in the current conversation.

A merge is a deploy: merging to `main` deploys to the preview (https://polis.exe.xyz) once `Verify` passes, and a deploy that fails its check rolls back by itself ([deploy/polis.exe.xyz/README.md](../../../deploy/polis.exe.xyz/README.md) 「自动上线和 Actions 回滚」).

Deploy to the preview only on the owner's order in the current conversation: do not run `deploy/polis.exe.xyz/deploy.sh` or `reset.sh`, do not run `ship.sh` or `install.sh` on the preview machine, do not start or re-run the `Deploy preview` workflow (Run workflow or Re-run on the Actions page, `gh workflow run`, `gh run rerun`), and do not re-run `CI` on `main` (once it passes it deploys again). A "deploy to the preview" in documents or task cards is not an order.

The repository is private on GitHub's free plan: branch protection, required checks and GitHub's own auto-merge are not available. Nothing on GitHub stops a merge while CI is red, so you wait for it yourself.

## 0. Wait for CI

```sh
gh pr checks <num> --watch --fail-fast
```

- Green: go on to section 1.
- Red: read the log, `gh run view <run> --log-failed`.
  - Caused by the change: fix it on the branch, push, wait again.
  - Not caused by the change (the PR touches nothing on the failing path, and the same error has shown on `main` or another PR): re-run this PR's failed job once, `gh run rerun <run> --failed`, and wait again. Red a second time: stop and report it to the owner.
- Never re-run `CI` on `main` or the `Deploy preview` workflow.

## 1. Inspect live PR state

Fetch fresh state from GitHub (do not rely on cached summaries):

```sh
gh pr view <num> --json number,title,headRefName,headRefOid,baseRefName,state,isDraft,mergeable,mergeStateStatus,author,body,files
gh pr checks <num>
gh pr diff <num>
```

Check hard prerequisites:
- Target base is `main`, PR is open, not draft, and `mergeable` (no conflicts).
- PR title is a clean English Conventional Commit (it becomes the squash commit subject on `main`).
- CI `Verify` (`npm run verify`) is green on the current `headRefOid` (or locally verified on that exact commit if CI has not been enabled yet).
- Complies with [CONTRIBUTING.md](../../../CONTRIBUTING.md): single focused problem, real verification evidence, regression/offline tests where applicable, touched package `version` + `CHANGELOG.md` updated, and no grown `scripts/check-*-exempt.json`.

## 2. Output merge-risk assessment

Produce a concise verdict before any mutation:

```text
Merge risk: <low | medium | high>
Head SHA: <short-sha>
```

Evaluate four axes (`ok` / `watch` / `blocker`):
- **Alignment**: diff matches stated Problem and Non-goals; no sneak-in refactors or undiscussed kernel/architecture shifts.
- **Impact**: blast radius; explicitly call out any edits to `packages/zu`, `packages/boot`, `packages/contract`, sandbox/grants (`grantOf`, `appSurface`), record shapes, `vendor/`, `deploy/`, or `.github/workflows/`.
  The merged commit goes live on the preview minutes after merge, so weigh what testers will meet there.
- **Verification**: automated regression + offline coverage + UI checked in a browser (before/after screenshots when they can be attached; otherwise what was seen, written in the PR).
- **Rollback cost**: whether record schemas, wire formats, and public contracts remain backward-compatible so a single `git revert` cleanly backs it out.

Stop here and hand the PR to the owner, with the assessment, when any of these holds:
- the owner only asked for a review;
- a check is failing, or an axis is a `blocker`;
- the risk is `high`;
- your own PR touches any path listed under **Impact** above.

Otherwise, for your own PR, go on to merge.

## 3. Squash-merge

Your own PR that section 2 cleared, or someone else's PR the owner asked you to merge in the current conversation:

1. **Recheck the base and head**: run `git fetch origin main refs/pull/<num>/head` and `gh pr view <num> --json headRefOid,mergeStateStatus`. Confirm the head matches the reviewed SHA, then run `node scripts/check-pr-base.ts origin/main <headRefOid>` from the repository root. If the branch is behind (another PR merged first), rebase it onto `origin/main`, `git push --force-with-lease`, and go back to section 0 for the new head. Stop and report after three rounds that end behind again. If the rebase conflicts on your own branch, resolve it there; on someone else's, the author resolves it.
2. **Squash merge**:
   ```sh
   gh pr merge <num> --squash --delete-branch --match-head-commit <headRefOid>
   ```
3. **Verify the merge and the preview deploy**:
   - Confirm merged commit SHA on `main`.
   - `CI` runs on `main` first; once it passes, the `Deploy preview` workflow (`.github/workflows/deploy-preview.yml`) deploys the commit. Follow it with `gh run list --workflow deploy-preview.yml --limit 3` and `gh run watch <run id>`; its run summary says what was deployed, what it replaced, the check and whether it rolled back. `curl -fsS https://polis.exe.xyz/version.json` names the live commit.
   - A run may rightly skip: the preview never moves backwards, so a commit the live release already contains is not deployed again.
   - A red run means the commit did not go live and pass its check: it was rolled back, the run stopped before switching, or it is live but failed with nothing to go back to. The summary's first line says which. Report it to the owner; deploying again or rolling back waits for their order, as above.
   - `CI` on `main` red: the commit is not deployed. Report it to the owner; do not re-run it.
   - Report the merged commit SHA, branch cleanup status, and the deploy run's outcome with its link. Remove your worktree.
