# vendor/cordis-loader

Loader for `pol`: turns configuration rows into a live plugin tree. Vendored per zumind 0130 and pinned to the same upstream commit as `vendor/cordis`.

## Upstream Source

| Field | Value |
|---|---|
| Repository | https://github.com/cordiverse/cordis |
| Tag | `v4.0.0-rc.13` (the loader package version is `1.0.0-rc.10`) |
| Commit | `bc9fae7a92de7f74417e54eaf3decdecf71f937a` (2026-11-13) |
| Directory | `packages/loader/src` -> `src/` here |
| License | MIT (`LICENSE`); cosmokit license in `LICENSE.cosmokit` |

## Local Patches

- **V1**: Upstream depends on `cosmokit`, which is not installed here. `src/cosmokit.ts` extracts the functions (`isNullable`, `isNonNullable`, `defineProperty`, `valueMap`, `deepEqual`) and two types used by the loader from `cosmokit` 1.8.1's published `lib/`. Other files under `src/` only repoint their imports to the local file.
- **V2**: Configuration never executes code. `src/config/utils.ts` removes the `new Function` wrapper during module loading and expression stack tracing; `evaluate()` always throws, and `isJsExpr()` always returns `false`. As a result, `{ __jsExpr }` is treated as plain data and `disabled` only accepts booleans. Some layers of `pol`'s configuration come from untrusted or external sources (see `ARCHITECTURE.md`, "Boot, bundles, and profiles").
- **V3**: Loading the loader itself imports no Node built-in modules, allowing it to run in the browser. `src/builtin.ts` fetches `node:module` and `node:url` at runtime via `process.getBuiltinModule`; `index.ts` checks whether `process` exists before reading it; `resolve.ts` uses dynamic `import()` only on the Node resolution path.

## How `pol` Uses It

`pol` does not use upstream's config file I/O or default module resolution. `PolLoader` in `@pol/boot` extends `Loader` and overrides two methods:

- `import(name)`: the host resolves packages the Node way by package name; the device resolves modules from the page's module table and throws if a name is absent.
- `commit()`: keeps configuration in memory only and never writes back to disk.

Browsers cannot resolve arbitrary package names at runtime, so the device page passes `PolLoader` an explicit module table (after V3, the loader itself loads cleanly in the browser).

## Building

Same as `vendor/cordis`: upstream source uses TypeScript constructs that Node's built-in type stripping cannot run directly, so this package is compiled separately and its `lib/` output is committed. Rebuild after editing `src/`:

```bash
npm run build -w @cordisjs/loader
```

## Upgrading

To move to a new upstream commit: copy `packages/loader/src` into `src/`, re-apply V1, V2, and V3, rebuild, run `npm run verify`, and update the Upstream Source table above.
