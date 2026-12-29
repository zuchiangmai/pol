---
name: pol-pr
description: Check a finished Pol branch, open its PR and hand it to pol-merge.
---

# Open a Pol PR

Follow [AGENTS.md](../../../AGENTS.md). Once ready, open your PR without waiting for another prompt.

## Preflight

1. `git fetch origin main`, `git status -sb`, `git diff --stat origin/main...HEAD`. Use a clean feature branch for one problem. Flag unrelated work or unapproved core changes. For conflicts only, follow [pol-merge](../pol-merge/SKILL.md).
2. Check release hygiene: standalone English commits, unversioned root, no changes to existing changelogs or internal library versions, no growth in `scripts/check-*-exempt.json`. Only explicitly versioned apps (`market/*`, `apps/*`, `packages/app-*`) may bump forward in `X.Y.Z` form. See `npm run check:commits`.
3. Run the targeted checks in AGENTS.md. Cover regressions and offline behavior for new user-facing writes or flows. Fix failures; never bypass gates.
4. For UI changes (`apps/web`, `packages/ui-*`, `packages/app-*`, TSX or CSS), verify in a real browser **before opening** unless the owner explicitly says `[skip-browser]`. Use isolated `dev-stack` with the `browser` subagent (flash, record `BROWSER_HOST_FACTS`), `scripts/browse.ts` or `npm run fuzz:ui`. Record routes, widths, themes, timings and observations. Upload before/after images to GitHub when possible, never to git.

## Submit

Use an English Conventional Commit title and the [PR template](../../../.github/PULL_REQUEST_TEMPLATE.md). Include exact commands and results, not just “tests pass”. Use `Closes #<n>` for a completed [issue](../pol-issue/SKILL.md), `Refs #<n>` for partial work, otherwise neither.

```sh
git push -u origin <branch>
gh pr create --base main --title "<title>" --body-file <file>
```

Proceed immediately to [pol-merge](../pol-merge/SKILL.md) for CI, risk assessment and its stopping rules. Report the PR URL and any unverified items.
