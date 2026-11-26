---
name: pol-merge
description: Review merge readiness, assess merge risk, squash-merge an approved pol pull request, and report the preview deploy that follows. Use when the repo owner asks to review a PR for merge, check merge risk, or merge a PR (审查 PR、评估合并风险、合并 PR).
---

# Review and merge a pull request (`pol-merge`)

Only the **repo owner** merges PRs into `main`. Never merge without explicit approval from the owner in the current conversation. Never touch production (`zuchiangmai.com`, `deploy/zuchiangmai.com/deploy.sh`, `rollback.sh`, or production SSH) unless the owner explicitly orders it in the current conversation.

A merge is a deploy: merging to `main` deploys to the preview (https://polis.exe.xyz) once `Verify` passes, and a deploy that fails its check rolls back by itself ([deploy/polis.exe.xyz/README.md](../../../deploy/polis.exe.xyz/README.md) 「自动上线和 Actions 回滚」).

Deploy to the preview only on the owner's order in the current conversation: do not run `deploy/polis.exe.xyz/deploy.sh` or `reset.sh`, do not run `ship.sh` or `install.sh` on the preview machine, do not start or re-run the `Deploy preview` workflow (Run workflow or Re-run on the Actions page, `gh workflow run`, `gh run rerun`), and do not re-run `CI` on `main` (once it passes it deploys again). A "deploy to the preview" in documents or task cards is not an order.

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
- **Impact**: blast radius; explicitly call out any edits to `packages/zu`, `packages/boot`, `packages/contract`, sandbox/grants (`grantOf`, `appSurface`), `vendor/`, or `deploy/`.
  The merged commit goes live on the preview minutes after merge, so weigh what testers will meet there.
- **Verification**: automated regression + offline coverage + UI before/after visual proof where applicable.
- **Rollback cost**: whether record schemas, wire formats, and public contracts remain backward-compatible so a single `git revert` cleanly backs it out.

Stop here if the owner only asked for a review, or if any `blocker` / failing check exists.

## 3. Squash-merge (owner approval required)

Only after explicit owner approval in the current conversation:

1. **Recheck the base and head**: run `git fetch origin main refs/pull/<num>/head` and `gh pr view <num> --json headRefOid,mergeStateStatus`. Confirm the head matches the reviewed SHA, then run `node scripts/check-pr-base.ts origin/main <headRefOid>`. If the branch is behind, update it with `gh pr update-branch <num> --rebase`. Resume after reviewing the new head and confirming its Verify run passed. If the rebase conflicts, the author resolves it on the PR branch.
2. **Squash merge**:
   ```sh
   gh pr merge <num> --squash --delete-branch --match-head-commit <headRefOid>
   ```
3. **Verify the merge and the preview deploy**:
   - Confirm merged commit SHA on `main`.
   - `CI` runs on `main` first; once it passes, the `Deploy preview` workflow (`.github/workflows/deploy-preview.yml`) deploys the commit. Follow it with `gh run list --workflow deploy-preview.yml --limit 3` and `gh run watch <run id>`; its run summary says what was deployed, what it replaced, the check and whether it rolled back. `curl -fsS https://polis.exe.xyz/version.json` names the live commit.
   - A run may rightly skip: the preview never moves backwards, so a commit the live release already contains is not deployed again.
   - A red run means the commit did not go live and pass its check: it was rolled back, the run stopped before switching, or it is live but failed with nothing to go back to. The summary's first line says which. Report it to the owner; deploying again or rolling back waits for their order, as above.
   - Report the merged commit SHA, branch cleanup status, and the deploy run's outcome with its link.
