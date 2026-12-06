# vendor/cordis-spec

Declarative component realization (`Spec` and `SpecRuntime`) for `pol`, vendored per zumind 0109 and pinned to the same upstream commit as `vendor/cordis`.

## Upstream Source

| Field | Value |
|---|---|
| Repository | https://github.com/cordiverse/cordis |
| Branch / Commit | `main` at `baf91e4c6cd97c405963af592c033766dfe5956f` (2026-12-06) |
| Directory | `packages/spec/src` -> `src/` here |
| License | MIT (`LICENSE`); `LICENSE.cosmokit` and `LICENSE.standard-schema` |

## Local Patches

- **Inline minimal dependencies（内联最小运行时与类型依赖）**: Upstream depends on `cosmokit` and `@standard-schema/spec`, and declares an optional peer dependency on `@cordisjs/fs`. `src/cosmokit.ts` extracts verbatim `Dict`, `noop`, `isNullable`, `valueMap`, and `deepEqual` from `cosmokit` 1.8.1's published `lib/`; `src/standard-schema.ts` is the verbatim `dist/index.d.ts` from `@standard-schema/spec` 1.1.0; `src/index.ts` reads `host.ctx.std?.fs?.baseUrl?.href` optionally without importing `@cordisjs/fs`. Retirement condition: permanent under zumind 0109.
- **Configuration never executes code（配置永不执行代码）**: `src/expression.ts` removes the `new Function` / `eval` wrapper completely: `evaluate()` always throws, and `isJsExpr()` always returns `false`, while preserving `isRawValue()` (`{ __rawValue }`) so nested `Group` declarations pass raw child arrays without walking them. `{ __jsExpr }` objects in untrusted or external layers remain inert plain data. Retirement condition: permanent security invariant of `pol`.
- **Browser-safe module resolution via `SpecHost`（浏览器端零 Node 内置模块导入与按树模块解析）**: `src/builtin.ts` and `src/import.ts` look up `node:module`, `node:path`, and `node:url` lazily via `process.getBuiltinModule` instead of static top-level `node:*` imports, so browser bundles never pull in Node built-ins. `SpecHost` in `src/index.ts` adds an optional per-tree `import(name, baseUrl, getStack)` hook (called by `SpecRuntime._import` in `src/runtime.ts`), and `Spec` exposes read-only `outerFiber`, `innerFiber`, and `resolvedInject` getters for `PolLoader` inspection without module-level global importer state. Retirement condition: retire `SpecHost.import` if upstream `cordiverse/cordis` adds per-host module resolution on `SpecHost`.

## Building

```bash
npm run build -w @cordisjs/spec
```
