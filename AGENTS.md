# AGENTS.md

`pol` is an all-plugin Cordis application implementing the Zu protocol.

## Red Lines

- **Production deploys require an explicit owner order in the active conversation**: never deploy, roll back, or SSH into `zuchiangmai.com` unless explicitly ordered in the current turn (`deploy/zuchiangmai.com/deploy.sh --dry-run` only otherwise; see [deploy/zuchiangmai.com/RUNBOOK.md](deploy/zuchiangmai.com/RUNBOOK.md)).
- **Branch + merge-commit PR workflow**: never push directly to `main`. Merge your own PR automatically once CI `Verify` is green and `MERGEABLE`, using a **merge commit** (never squash). Rebase onto `origin/main` only on conflict (`CONFLICTING`). If `main` turns red after your merge, fix forward in a follow-up PR rather than reverting.
- **Preview deploys happen only via merge**: never manually run `deploy/polis.exe.xyz/deploy.sh`, `reset.sh`, `gh workflow run`, or re-run `CI` on `main`.
- **Owner sign-off before core boundary edits**: align with the owner before changing kernel packages (`packages/zu`, `packages/boot`, `packages/contract`), sandbox/grant rules, or product direction.
- **V0.2 is requirements context only**: historical V0.2 records enter via `packages/upgrade` as data, never as UI or code precedent.

## Commands

```sh
npm run dev                         # local directory + host
npx vitest run <pkg-or-dir>         # targeted tests
node scripts/check-market.ts <name> # bundle + sandbox + dead-host offline check
node scripts/check-deps.ts --write  # sync package.json dependencies from imports
npm run verify                      # all static gates + full test suite
```

## Domain Guides

- [ARCHITECTURE.md](ARCHITECTURE.md) — runtime trees, package kinds, extension seams
- [docs/plugin-guide.md](docs/plugin-guide.md) — local-first projections, authority, workshop app surfaces
- [docs/frontend-standards.md](docs/frontend-standards.md) — dsh React UI, slots, stores, i18n, CSS layers
- Vendor patches: [vendor/cordis/README.md](vendor/cordis/README.md), [vendor/cordis-loader/README.md](vendor/cordis-loader/README.md)
- Team workflow skills: [pol-issue](.agents/skills/pol-issue/SKILL.md), [pol-pr](.agents/skills/pol-pr/SKILL.md), [pol-merge](.agents/skills/pol-merge/SKILL.md), [pol-release](.agents/skills/pol-release/SKILL.md)

## Policy Notes

- All gates live in `scripts/check-*.ts` and run in `npm run verify`; never grow `scripts/check-*-exempt.json`.
- Leave existing package `version` fields and `CHANGELOG.md` files untouched in PRs (enforced by `check:commits`).
- Keep commit messages and PR titles in English (`check:commits`), and write zero `//` or `/* */` implementation comments (`check:comments`).
