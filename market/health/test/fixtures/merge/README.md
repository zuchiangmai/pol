# Shared merge fixtures

Copied from the health desktop app's repository, `crates/health-core/tests/fixtures/merge/`, at commit `18d4e71`, except `01-r1-equal-uid.json` (its NULL moved to a level measure for R14) `23-r14-row-checks.json` (R14) and `24-r15-correction-values.json` (R15), changed and written here on 2026-11-28 as agreed with the native client side: pre-pol is the source for those three files, and the native client copies them unchanged.
Both apps run the same cases (that repository's `docs/merge-fixes.md` §9); its loader is
`crates/health-core/tests/merge_fixtures.rs`, this one `../../merge-fixtures.test.ts`.

`units.json` holds pairs of printed units that are, or are not, the same unit (`unit_key`, R4).

The files are not edited here (Biome leaves this folder alone, see `biome.json`). When the desktop adds or changes a case, copy the folder again and update the commit
above; `merge-fixtures.test.ts` compares this copy with the desktop's when that repository is checked out next to this
one (`../health`), and skips the comparison otherwise.
