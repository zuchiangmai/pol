# vendor/cordis-group

Declarative child-list reconciliation (`Group`) over `@cordisjs/spec` for `pol`, vendored per zumind 0109 and pinned to the same upstream commit as `vendor/cordis`.

## Upstream Source

| Field | Value |
|---|---|
| Repository | https://github.com/cordiverse/cordis |
| Branch / Commit | `main` at `baf91e4c6cd97c405963af592c033766dfe5956f` (2026-12-06) |
| Directory | `packages/group/src` -> `src/` here |
| License | MIT (`LICENSE`); `LICENSE.cosmokit` and `LICENSE.standard-schema` |

## Local Patches

- **Inline minimal dependencies & strict declaration diff（内联最小依赖与严格声明比较）**: Upstream depends on `cosmokit` and `@standard-schema/spec`. `src/cosmokit.ts` re-exports `deepEqual` from vendored `cordis`, `src/standard-schema.ts` is the verbatim `dist/index.d.ts` from `@standard-schema/spec` 1.1.0, and `Group._update` in `src/index.ts` passes `strict = true` to `deepEqual` so `undefined` vs `null` changes inside child `SpecConfig` entries propagate cleanly to `Spec`. Retirement condition: permanent under zumind 0109.

## Building

```bash
npm run build -w @cordisjs/group
```
