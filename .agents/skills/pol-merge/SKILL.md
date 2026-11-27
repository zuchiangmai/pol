---
name: pol-merge
description: Wait for CI on a pol pull request, assess merge risk, merge it with a merge commit (not squash), and report the preview deploy that follows. Use right after opening your own PR with pol-pr, or when the repo owner asks to review or merge a PR (等 CI、审查 PR、评估合并风险、合并 PR).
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
  - `main` is red in the same place (`gh run list --workflow ci.yml --branch main --limit 3`): a pull request's run verifies the head merged into `main`, so it stays red until `main` is fixed. When the fix has landed, rebase onto `origin/main`, `git push --force-with-lease`, and wait again.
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
- Target base is `main`, PR is open, not draft, and `mergeable` (no conflicts). A branch that is behind `main` is rebased before it is merged (section 3).
- PR title is a clean English Conventional Commit (it becomes the merge commit's subject on `main`), and every commit on the branch has an English message that reads on its own: each one lands on `main` as it is.
- CI `Verify` (`npm run verify`) is green on the current `headRefOid` (or locally verified on that exact commit if CI has not been enabled yet).
- Complies with [CONTRIBUTING.md](../../../CONTRIBUTING.md): single focused problem, real verification evidence, regression/offline tests where applicable, no package `version` or `CHANGELOG.md` changed (a PR opened before 2026-11-27 may keep its bump unless it conflicts there; then it drops the bump), and no grown `scripts/check-*-exempt.json`.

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

## 3. Merge

Your own PR that section 2 cleared, or someone else's PR the owner asked you to merge in the current conversation:

1. **Recheck the head**: run `gh pr view <num> --json headRefOid,mergeable`. Confirm the head is the reviewed SHA and the one `Verify` passed on.
   - `MERGEABLE` and on the latest `main` (`git fetch origin main && git merge-base --is-ancestor origin/main <headRefOid>`): merge.
   - Behind `main` (another PR merged first): rebase onto `origin/main`, `git push --force-with-lease`, and go back to section 0 for the new head (the owner, 2026-11-27: 「请你rebase，然后合并」「用这个模式。」). So every gate that landed on `main` meanwhile runs on the branch before it reaches `main`, and `main` stays semi-linear: one straight run of commits and one merge commit per PR.
   - `CONFLICTING`: `git fetch origin main`, rebase onto `origin/main`, resolve, `git push --force-with-lease`, and go back to section 0 for the new head. On someone else's branch the author resolves it. Stop and report after three rounds that end behind or in a conflict again.
   - `UNKNOWN`: GitHub has not worked it out yet; ask again.
2. **Merge with a merge commit**, not squash (the owner, 2026-11-27: 「之后不用squash 方式合進 main，直接合并。」). The branch's commits land on `main` as they are; the merge commit's subject is the PR title with its number, so `git log --first-parent main` reads one line per PR:
   ```sh
   gh pr merge <num> --merge --delete-branch --match-head-commit <headRefOid> --subject "<PR title> (#<num>)"
   ```
3. **Verify the merge and the preview deploy**:
   - Confirm merged commit SHA on `main`.
   - `CI` runs on `main` first; once it passes, the `Deploy preview` workflow (`.github/workflows/deploy-preview.yml`) deploys the commit. Follow it with `gh run list --workflow deploy-preview.yml --limit 3` and `gh run watch <run id>`; its run summary says what was deployed, what it replaced, the check and whether it rolled back. `curl -fsS https://polis.exe.xyz/version.json` names the live commit.
   - A run may rightly skip: the preview never moves backwards, so a commit the live release already contains is not deployed again.
   - A red run means the commit did not go live and pass its check: it was rolled back, the run stopped before switching, or it is live but failed with nothing to go back to. The summary's first line says which. Report it to the owner; deploying again or rolling back waits for their order, as above.
   - `CI` on `main` red: the commit is not deployed. Read the log, `gh run view <run> --log-failed`, and never re-run it.
     - Caused by your merge (often two changes that each passed alone): fix it forward. Open a fix PR from a new branch off `origin/main` and take it down this same path, from [pol-pr](../pol-pr/SKILL.md) on. Do not revert, and other PRs go on merging meanwhile (the owner, 2026-11-27: 「就简单一点，向前恢复就行了……不要做限制。」).
     - Not caused by your merge, or you cannot find the fix: report it to the owner.
   - Report the merged commit SHA, branch cleanup status, and the deploy run's outcome with its link. Remove your worktree.
