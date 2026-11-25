---
name: pol-merge
description: Review merge readiness, assess merge risk, squash-merge an approved pol pull request, and optionally sync preview. Use when the repo owner asks to review a PR for merge, check merge risk, or merge a PR (审查 PR、评估合并风险、合并 PR).
---

# Review and merge a pull request (`pol-merge`)

Only the **repo owner** merges PRs into `main`. Never merge without explicit approval from the owner in the current conversation. Never touch production (`zuchiangmai.com`, `deploy/zuchiangmai.com/deploy.sh`, `rollback.sh`, or production SSH) unless the owner explicitly orders it in the current conversation.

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
- **Verification**: automated regression + offline coverage + UI before/after visual proof where applicable.
- **Rollback cost**: whether record schemas, wire formats, and public contracts remain backward-compatible so a single `git revert` cleanly backs it out.

Stop here if the owner only asked for a review, or if any `blocker` / failing check exists.

## 3. Squash-merge and sync preview (owner approval required)

Only after explicit owner approval in the current conversation:

1. **Recheck head SHA**: run `gh pr view <num> --json headRefOid,mergeStateStatus` and confirm `headRefOid` still matches the reviewed commit. If new commits landed, stop and re-review.
2. **Squash merge**:
   ```sh
   gh pr merge <num> --squash --delete-branch --match-head-commit <headRefOid>
   ```
3. **Verify merge & optional preview sync**:
   - Confirm merged commit SHA on `main`.
   - Only if the owner asks (or confirms preview sync), pull `origin/main` and run `deploy/polis.exe.xyz/deploy.sh` to update https://polis.exe.xyz.
   - Report the merged commit SHA, branch cleanup status, and preview deployment status (if run).
