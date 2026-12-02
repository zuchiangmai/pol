# vendor/cordis

Cordis core used by `pol` to load and unload plugins, vendored per zumind 0109: pinned to an upstream commit with every local patch listed below, without depending on `@deepseek-ai/*` forks.

## Upstream Source

| Field | Value |
|---|---|
| Repository | https://github.com/cordiverse/cordis |
| Tag | `v4.0.0-rc.13` |
| Commit | `bc9fae7a92de7f74417e54eaf3decdecf71f937a` (2026-11-13) |
| Directory | `packages/core/src` -> `src/` here |
| License | MIT (`LICENSE`) |

Why `rc.13`: it renames `plugin` to `component` and `ctx.plugin` to `ctx.use` (`plugin` remains as a deprecated alias). Because `pol` was written from scratch, it adopts the new names directly to avoid a later migration.

## Local Patches

- **V1**: Upstream depends on `cosmokit` and `@standard-schema/spec`, which are not installed here. `src/cosmokit.ts` extracts verbatim the three functions (`defineProperty`, `isNullable`, `hyphenate`) and three types Cordis uses from `cosmokit` 1.8.1's published `lib/`. `src/standard-schema.ts` is the verbatim `dist/index.d.ts` from `@standard-schema/spec` 1.1.0. Other files under `src/` only repoint those two imports to the local files; nothing else is modified. See `LICENSE.cosmokit` and `LICENSE.standard-schema` for their licenses.

## Building

Upstream source uses `const enum`, `namespace`, and constructor parameter properties, which Node's built-in type stripping cannot run directly and `pol`'s strict root settings (`erasableSyntaxOnly`, etc.) reject. It is therefore compiled separately using settings matching upstream `packages/core/tsconfig.json`, and the built `lib/` output (JS and `.d.ts`) is committed alongside `src/`. Other packages consume `lib/` via `import ... from "cordis"`.

Rebuild after editing `src/`:

```bash
npm run build -w cordis
```

## Upgrading

To move to a new upstream commit: copy `packages/core/src` into `src/`, re-apply V1's two local imports, rebuild, run `npm run verify`, and update the Upstream Source table above. Upstream breaking changes by commit are documented in the `zuchiangmai/pol-v02` (`sibian-os`) Cordis/Koishi research notes (3.x to 4.0 section).
