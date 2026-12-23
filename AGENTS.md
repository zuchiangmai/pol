# AGENTS.md

Pol implements Zu in Cordis plugins.

## Red Lines

- **Production deploys require an explicit owner order in the active conversation**: never deploy, roll back, or SSH into `zuchiangmai.com` unless ordered in the current turn (`deploy/zuchiangmai.com/deploy.sh --dry-run` only otherwise; [deploy/zuchiangmai.com/README.md](deploy/zuchiangmai.com/README.md)).
- **Branch + merge-commit PR workflow**: never push to `main`. Merge passing PRs with a **merge commit** (never squash), rebasing only on conflict (`CONFLICTING`). If `main` turns red, fix forward in a new PR.
- **Preview deploys happen only via merge**: never run `deploy/polis.exe.xyz/deploy.sh`, `reset.sh`, `gh workflow run deploy-preview.yml`, or re-run `CI` on `main`.
- **Owner sign-off before core boundary edits**: align with the owner before changing `packages/zu`, `packages/boot`, `packages/contract`, sandbox/grant rules, or product direction.
- **V0.2 is requirements only**: historical V0.2 records enter via `packages/upgrade` as data, never as code precedent.

## Verification

```sh
npx vitest run <pkg-or-dir>         # targeted tests
npm run verify:static               # pre-PR static gates
npm run test:affected -- --direct   # pre-PR affected tests
node scripts/check-market.ts <name> # bundle + offline + commands check
npm run build:cli                   # bundle apps/cli/dist/pol.mjs
node scripts/check-deps.ts --write  # sync package.json deps
npm run verify                      # full suite (sharded PR CI)
```

## Routing

- Architecture: [ARCHITECTURE.md](ARCHITECTURE.md)
- Skills: [Garden sites](.agents/skills/garden-creator-site/SKILL.md), [pol-issue](.agents/skills/pol-issue/SKILL.md), [pol-pr](.agents/skills/pol-pr/SKILL.md), [pol-merge](.agents/skills/pol-merge/SKILL.md), [pol-release](.agents/skills/pol-release/SKILL.md)
- Vendor: [vendor/cordis](vendor/cordis/README.md), [vendor/cordis-spec](vendor/cordis-spec/README.md), [vendor/cordis-group](vendor/cordis-group/README.md)
