<!--
Read AGENTS.md before opening a PR.
- Keep one focused problem per PR.
- Use an English Conventional Commit PR title (e.g. "fix(host): reject expired auth nonce").
  PRs are merged with a merge commit, not squashed: the PR title becomes the merge commit's subject, and every
  commit on the branch lands on main as it is, so each needs an English message that reads on its own.
-->

## Problem

<!--
What problem does this solve, or what capability does it add?
Keep the line below when this PR finishes an issue: merging closes it and moves its card to Done.
Write "Refs #N" instead when the issue stays open; delete the line when there is no issue.
-->

Closes #

## Change

<!-- Briefly explain how the change works. If it touches multiple packages, explain why they belong in the same PR. -->

## Non-goals

<!-- What is intentionally out of scope for this PR? -->

## Verification

<!--
"Tests pass" alone is not enough. Describe:
- Exact commands and regression tests you ran (and what they proved)
- Offline / local-first behavior verified (if applicable)
- Before/after screenshots or a short recording for UI changes (upload to GitHub; do not commit media files)
-->

## Checklist

- [ ] One focused change; core/kernel design changes were discussed with the repo owner first (if applicable)
- [ ] Targeted tests (`npx vitest run <pkg-or-test>`) and changed-file checks (`npx biome check <changed-files>`, plus `node scripts/check-market.ts <name>` for `market/<name>`) pass locally (full `npm run verify:static` and test suite run in PR CI `Gates` and sharded `Tests`)
- [ ] Real browser verification run before opening PR when UI files changed (`dev-stack` + `browser` or `scripts/browse.ts`)
- [ ] Regression tests added/updated (including offline coverage where applicable)
- [ ] No package `version` or `CHANGELOG.md` changed (the owner changes them when cutting a version)
- [ ] No new entries added to `scripts/check-*-exempt.json`

<!-- If you used an AI agent, end with the model and harness used. -->
