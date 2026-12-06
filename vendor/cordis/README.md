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
- **Lifecycle hardening（卸载做牢）**: Adapted from `deepseek-ai/deepseek-harness` (`dsh-v0.2.3-alpha.4`, `src/fiber.ts` and `src/events.ts`). Rejects `effect()` while `state === FiberState.UNLOADING` with `CordisError('INACTIVE_EFFECT')` so teardown callbacks on non-disposed fibers (such as dependency-loss unload) cannot leak orphaned effects; isolates `internal/plugin` listener failures during disposal via `emitPluginDisposed` so observer errors never abort effect or option cleanup; registers the `effect()` wrapper on `_disposables` before executing setup (with a `setupBarrier`) so synchronous reentrant disposal during active setup still drains collected disposers; assigns `this.dispose` before initial `internal/plugin` publication; and drains pre-activation `_disposables` when a still-`PENDING` fiber is disposed. Retirement condition: drop once upstream `cordiverse/cordis` merges equivalent `UNLOADING` effect guards, `internal/plugin` teardown isolation, and pre-setup disposable registration.
- **Configuration accessors（读配置的口）**: Adapted from `deepseek-ai/deepseek-harness` (`dsh-v0.2.3-alpha.4`, `src/fiber.ts`). Adds `rawConfig` (getter/setter incrementing `_configRevision` without triggering an update), `effectiveConfig` (getter returning the resolved config object passed to activation or accepted by the latest non-superseded retained-instance `internal/update`), and `resolveConfig(candidate)` (evaluates `options.config`, `internal/config` waterfall hooks, and `StandardSchemaV1` validation without mutating `rawConfig` or `effectiveConfig`). Required by `pol` config preview and volatile hot-commit in `@cordisjs/spec`. Retirement condition: drop if upstream `cordiverse/cordis` adds native raw/effective/candidate configuration accessors on `Fiber`.
- **Volatile configuration protocol（易变配置引用协议）**: Adapted from `deepseek-ai/deepseek-harness` (`dsh-v0.2.3-alpha.4`, `packages/cosmokit/src/volatile.ts` and `types.ts`). Inlines the shared `Symbol.for('cosmokit.volatile.write')` reference protocol (`Volatile<T>`, `VolatileSnapshot<T>`, `createVolatile`, `isVolatile`, `volatileEntries`, `updateVolatile`), volatile-aware/cycle-safe `deepEqual`, and `'loader/volatile-update'(paths: string[][]): void` event typing into `src/cosmokit.ts`, `src/events.ts`, and `src/index.ts` with zero external `cosmokit` or `schemastery` dependencies. Retirement condition: drop if upstream `cordiverse/cordis` adopts native volatile config references.

## Building

Upstream source uses `namespace`, `enum`, and constructor parameter properties, which Node's built-in type stripping cannot run directly and `pol`'s strict root settings (`erasableSyntaxOnly`, etc.) reject. It is compiled separately using `tsconfig.json`, and the built `lib/` output (JS and `.d.ts`) is committed alongside `src/`.

```bash
npm run build -w cordis
```
