# Pol

Pol implements Zu in Cordis plugins. See [Architecture](ARCHITECTURE.md).

## Boundaries

- Never deploy, roll back or SSH to production (`zuchiangmai.com`) without the owner's explicit order this turn (local `--dry-run` only otherwise). Follow [pol-release](.agents/skills/pol-release/SKILL.md) and the [runbook](deploy/zuchiangmai.com/README.md).
- Never push to `main`. Use a feature branch and a merge-commit PR, never squash. Rebase only on conflict. If main breaks, fix forward in a new PR.
- Preview deploys only via merge. No manual deploy or reset, workflow dispatch, preview rerun or CI rerun on main.
- Obtain owner sign-off before changing `packages/zu`, `packages/boot`, `packages/contract`, sandbox/grant rules or product direction. V0.2 informs requirements only; import records as data via `packages/upgrade`.

## Verification

Run `npx vitest run <pkg-or-test>` and `npx biome check <changed-files>`. For a changed market app add `node scripts/check-market.ts <name>`. Leave full `npm run verify:static` and `npm run verify` to CI.

## Guides

- [Issues](.agents/skills/pol-issue/SKILL.md) → [Open PR](.agents/skills/pol-pr/SKILL.md) → [Merge](.agents/skills/pol-merge/SKILL.md)
- [Garden sites](.agents/skills/garden-creator-site/SKILL.md) · [Press](.agents/skills/press/SKILL.md)
- [Cordis](vendor/cordis/README.md) · [Specification](vendor/cordis-spec/README.md) · [Group](vendor/cordis-group/README.md)
