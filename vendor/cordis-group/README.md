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

- **Inline minimal dependencies（内联最小运行时与类型依赖）**: Upstream depends on `cosmokit` and `@standard-schema/spec`. `src/cosmokit.ts` extracts verbatim `deepEqual` (and its `isNullable` helper) from `cosmokit` 1.8.1's published `lib/`, and `src/standard-schema.ts` is the verbatim `dist/index.d.ts` from `@standard-schema/spec` 1.1.0. Source imports in `src/index.ts` point to those local files; nothing else is modified. Retirement condition: permanent under zumind 0109.

## Building

```bash
npm run build -w @cordisjs/group
```
