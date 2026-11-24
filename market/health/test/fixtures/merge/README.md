# Shared merge fixtures

Copied from the health desktop app's repository, `crates/health-core/tests/fixtures/merge/`, at commit `18d4e71`.
Both apps run the same cases (that repository's `docs/merge-fixes.md` §9); its loader is
`crates/health-core/tests/merge_fixtures.rs`, this one `../../merge-fixtures.test.ts`.

`units.json` holds pairs of printed units that are, or are not, the same unit (`unit_key`, R4).

The files are not edited here (Biome leaves this folder alone, see `biome.json`). When the desktop adds or changes a case, copy the folder again and update the commit
above; `merge-fixtures.test.ts` compares this copy with the desktop's when that repository is checked out next to this
one (`../health`), and skips the comparison otherwise.
