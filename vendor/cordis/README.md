# vendor/cordis

Cordis core used by `pol` to load and unload components, vendored per zumind 0109: pinned to an upstream commit with every local patch named below, without depending on `@deepseek-ai/*` forks, `cosmokit`, or `schemastery`.

## Upstream Source

| Field | Value |
|---|---|
| Repository | https://github.com/cordiverse/cordis |
| Branch / Commit | `main` at `baf91e4c6cd97c405963af592c033766dfe5956f` (2026-12-06, post-`v4.0.0-rc.14`: includes Thenable `Fiber<T>` `#410`, `@cordisjs/spec` `#407`, `@cordisjs/group` `#412`, and reentrant effect teardown `#353`) |
| Directory | `packages/core/src` -> `src/` here |
| License | MIT (`LICENSE`); `LICENSE.cosmokit` and `LICENSE.standard-schema` |

## Local Patches

- **Inline minimal dependencies（内联最小运行时与类型依赖）**: Upstream depends on `cosmokit` and `@standard-schema/spec`, which are not installed in `pol`. `src/cosmokit.ts` extracts verbatim the functions (`defineProperty`, `isNullable`, `hyphenate`) and types (`Dict`, `Promisify`, `Awaitable`) Cordis uses from `cosmokit` 1.8.1's published `lib/`. `src/standard-schema.ts` is the verbatim `dist/index.d.ts` from `@standard-schema/spec` 1.1.0. Source files under `src/` repoint imports of `'cosmokit'` and `'@standard-schema/spec'` to those local files. Retirement condition: permanent under zumind 0109 (zero external `cosmokit` / `@standard-schema/spec` runtime dependencies).

## Building

Upstream source uses `namespace`, `enum`, and constructor parameter properties, which Node's built-in type stripping cannot run directly and `pol`'s strict root settings (`erasableSyntaxOnly`, etc.) reject. It is compiled separately using `tsconfig.json`, and the built `lib/` output (JS and `.d.ts`) is committed alongside `src/`.

```bash
npm run build -w cordis
```
