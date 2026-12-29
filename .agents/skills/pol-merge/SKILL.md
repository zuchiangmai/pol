---
name: pol-merge
description: Check Pol PR CI, assess risk, merge eligible PRs and verify preview.
---

# Review and merge

Follow [AGENTS.md](../../../AGENTS.md). Merge your own passing PR without another prompt only if the checks below allow it. Merge someone else's only on the owner's explicit request in this conversation. A merge triggers [preview](../../../deploy/polis.exe.xyz/README.md) after main CI; it never authorizes production. Never run preview scripts, `ship.sh`, `install.sh`, manually trigger or rerun Deploy preview, or rerun CI on main.

## Check the live head

```sh
gh pr checks <num> --watch --fail-fast
gh pr view <num> --json number,title,headRefName,headRefOid,baseRefName,state,isDraft,mergeable,mergeStateStatus,author,body,files
gh pr checks <num>
gh pr diff <num>
```

Require an open, ready PR into `main`, an English Conventional Commit title, and [pol-pr](../pol-pr/SKILL.md) preflight evidence. `Verify` must be green on the exact head SHA. It aggregates Gates, Web build and sharded Tests or accepts an already verified tree.

If CI fails, inspect `gh run view <run> --log-failed`. Fix your regression and repeat. For a known unrelated flake, rerun only this PR's failed job once (`gh run rerun <run> --failed`); stop on a second failure. For the same failure on main, wait for the fix, then check the PR again. Never merge on stale results.

## Decide before merging

Report `Merge risk: low | medium | high`, `Head SHA: <sha>` and `ok`, `watch` or `blocker` for:

- Alignment with Problem and Non-goals, including owner sign-off.
- Impact on preview and sensitive paths: `packages/zu`, `packages/boot`, `packages/contract`, sandbox/grants (`grantOf`, `appSurface`), record shapes, `vendor/`, `deploy/` or `.github/workflows/`.
- Verification: regression, offline and browser evidence where applicable.
- Rollback: compatibility of schemas, wire formats and contracts with a single revert.

**Stop for owner review** on a review-only request, failing check, blocker, high risk, or your own PR touching any sensitive path above or marked Architecture.

## Merge and verify

Recheck `gh pr view <num> --json headRefOid,mergeable`. Reassess a changed head. Retry `UNKNOWN` after a short wait. For `CONFLICTING` on your own branch, fetch, rebase on `origin/main`, resolve, `git push --force-with-lease` and repeat checks; stop after three conflict rounds. Leave others' conflicts to their authors. Merge `MERGEABLE` even when behind:

```sh
gh pr merge <num> --merge --match-head-commit <headRefOid> --subject "<PR title> (#<num>)"
```

Confirm the merge SHA on main. In a worktree omit `--delete-branch`; delete your merged remote branch separately if still present, and remove only your own clean worktree.

Watch main CI and `gh run list --workflow deploy-preview.yml --limit 3`, then `gh run watch <run-id>` and `curl -fsS https://polis.exe.xyz/version.json`. A skipped deploy is fine only if a newer preview includes the merge. For failed main CI inspect logs; fix your own regression forward in a [new PR](../pol-pr/SKILL.md). For unrelated or unclear failures, or a failed preview, report and wait. Never redeploy or roll back on your own. Report merge SHA, cleanup and preview run link/outcome.
