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

- **Inline minimal dependencies（内联最小运行时与类型依赖）**: Upstream depends on `cosmokit` and `@standard-schema/spec`, and declares an optional peer dependency on `@cordisjs/fs`. `src/cosmokit.ts` re-exports shared `deepEqual` and volatile helpers from vendored `cordis` alongside `Dict`, `noop`, `isNullable`, and `valueMap`; `src/standard-schema.ts` is the verbatim `dist/index.d.ts` from `@standard-schema/spec` 1.1.0; `src/index.ts` reads `host.ctx.get('std:fs')?.baseUrl?.href` optionally without importing `@cordisjs/fs` or triggering strict `std` namespace proxy checks. Retirement condition: permanent under zumind 0109.
- **Configuration never executes code（配置永不执行代码）**: `src/expression.ts` removes the `new Function` / `eval` wrapper and unused `@cordisjs/include` YAML source-location formatters: `evaluate()` always throws, and `isJsExpr()` always returns `false`, while preserving `isRawValue()` (`{ __rawValue }`) so nested `Group` declarations pass raw child arrays without walking them. `{ __jsExpr }` objects in untrusted or external layers remain inert plain data. Retirement condition: permanent security invariant of `pol`.
- **Browser-safe module resolution via `SpecHost`（浏览器端零 Node 内置模块导入与按树模块解析）**: `src/import.ts` drops Node's internal CJS/ESM loader probes (`node:module`, `node:path`, `node:url`, `node-addon-require-builtin`) and uses standard dynamic `import()` so browser bundles pull in zero Node built-ins. `SpecHost` in `src/index.ts` adds an optional per-tree `import(name, baseUrl, getStack)` hook (called by `SpecRuntime._import` in `src/runtime.ts`), and `Spec` exposes read-only `outerFiber`, `innerFiber`, and `resolvedInject` getters for `PolLoader` inspection without module-level global importer state. Retirement condition: retire `SpecHost.import` if upstream `cordiverse/cordis` adds per-host module resolution on `SpecHost`.
- **Volatile configuration hot-commit（易变配置热提交）**: Adapted from `deepseek-ai/deepseek-harness` (`dsh-v0.2.3-alpha.4`, `diff.ts` and `entry.ts`). Adds `src/diff.ts` (`equalExceptVolatile` reading `Symbol.for('pol.config.meta')` attached by `@pol/boot/config`) and `_commitVolatile` in `src/runtime.ts` (`SpecRuntime.update`). When an `ACTIVE` component's declaration changes only in `field.volatile(...)` paths and passes `fiber.resolveConfig`, `SpecRuntime` updates the running `Volatile<T>` references in place without remounting and emits an instance-scoped `'loader/volatile-update'` event; invalid candidates log a warning and leave running references untouched, while ordinary config changes fall through to `fiber.update`. Retirement condition: drop if upstream `@cordisjs/spec` adopts native volatile hot-commit.

## Building

```bash
npm run build -w @cordisjs/spec
```
