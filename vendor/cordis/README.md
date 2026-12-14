# Cordis in Pol

The runtime combines two pinned sources. The earlier Pol snapshot at `baf91e4` is superseded. The application imports a single local `cordis` package. There is no second Cordis kernel at runtime.

| Input | Revision | Role |
| --- | --- | --- |
| [cordiverse/cordis v4.0.0-rc.15](https://github.com/cordiverse/cordis/tree/09f7b8f857b75aab7034398b69d943f46e61eba5/packages/core/src) | `09f7b8f857b75aab7034398b69d943f46e61eba5` | Context, events, reflection, registry, services, effects, thenable fibers, [Spec](../cordis-spec/README.md) and [Group](../cordis-group/README.md) |
| [DeepSeek Harness Cordis 4.2.0](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/vendor/cordis) | `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` | Fiber state and concurrent updates, lifecycle safeguards, configuration access, volatile references and logger behavior |

The source in `src/` includes the small cosmokit functions needed by the kernel, immutable volatile snapshots from the Harness cosmokit package, and the Standard Schema declarations. The MIT notices are in `LICENSE`, `LICENSE.deepseek`, `LICENSE.cosmokit` and `LICENSE.standard-schema`.

## Contract choices

- Keep the rc.15 module layout, including [events.ts](src/events.ts) and [reflect.ts](src/reflect.ts). Harness plugins can call `ctx.mixin` and `ctx.accessor` through the same reflection service. A component receives its committed services until its cleanup finishes. Service replacement and reentrant cleanup preserve Cordis ownership.
- Use `const fiber = ctx.use(component, config)` for rc.15. Awaiting this `ComponentFiber` returns the active class instance or `undefined`. An invalid update rejects its promise.
- Harness code can use `const fiber = await ctx.plugin(plugin, config)` or `await ctx.inject(...)`. The registration resolves to the same `PluginFiber` stored in the registry and in the child context. The loader can pass its stack callback to `registry.plugin`. Invalid updates throw at the call site. Both APIs validate before committing.
- Both registration paths use the same runtime, state machine and ownership rules. Keep the registration to dispose while loading. For a generic `Fiber`, wait with `await fiber.await()`. Its `update`, `restart` and `dispose` methods work through either entry point.
- `Plugin` and `Component` describe the same entry points. `fiber.assertActive()` checks that ownership still exists. `fiber.assertRunning()` also requires an active or loading instance. `ctx.registry.delete(plugin)` detaches the current runtime and starts teardown of its fibers. A replacement registered during teardown has its own lifetime.
- The six Harness states are `PENDING`, `LOADING`, `ACTIVE`, `FAILED`, `DISPOSED` and `UNLOADING`. A retained update stays active. A rejected handler rejects its own update. A subsequent update can finish first. An older handler cannot publish over a later revision, restart or disposal. An in-flight activation can be superseded.
- Register ownership before announcing a new plugin. On disposal, `internal/plugin` runs before the runtime is removed so the Harness Loader can persist a disabled entry. The rc.15 `internal/fiber` event follows removal. A pending fiber may own effects before activation. Disposing it drains those effects. Unloading rejects new effects and isolates observer failures. The logger preserves empty aggregate errors.
- An effect enters the owning fiber before setup runs. Its disposer carries the Harness `symbols.effect` metadata. Synchronous cleanup runs immediately, and the returned promise joins any pending work. Owners also wait for rollback if setup fails after collecting a disposer. A failed registration disappears from `getEffects()` immediately.
- Use `rawConfig` for submitted input and `effectiveConfig` for the running value. Preview a candidate with `resolveConfig`. The `internal/commit` notification and the per-fiber commit callback preserve write-back. `field.volatile` changes use a private `WeakMap`-branded reference protocol (forged global symbols cannot spoof `isVolatile`, `deepEqual`, or `updateVolatile`) and an instance-scoped `loader/volatile-update` notification. Strict `deepEqual` requires matching own-key sets on plain objects.
- Registry preparation rejects `UNLOADING` parents before inserting a runtime and removes any newly created empty runtime if fiber construction throws. `fiber.update()` does not run `internal/update` while `UNLOADING`, waits for an in-flight `LOADING` phase before invoking a registered `internal/update` listener, and re-checks fiber ownership and state after `internal/commit` and `options.commit` before invoking `internal/update` or publishing `effectiveConfig`.
- Non-internal event dispatch skips listeners once their owning fiber starts draining its own disposables, while keeping provider listeners alive until dependent consumers finish teardown.
- `reflect.provide` reference-counts service property declarations across isolation realms and deletes `props[name]` once the last provision finishes disposal. `locate()` checks `provision.isolate` rather than the provider context's current isolate map so blocked isolation transfers do not leak stranded provisions across realms.

## Rebuild and compare

Run from the repository root. The generated JavaScript and declarations under each `lib/` directory are tracked. Rebuild in dependency order.

```sh
npm run build -w cordis
npm run build -w @cordisjs/spec
npm run build -w @cordisjs/group
npx vitest run --no-cache packages/boot/test packages/bundle-host/test/svc-volatile.test.ts
npm run test:cordis -- /path/to/cordis /path/to/deepseek-harness
```

The comparison archives tests from the two pinned commits. Harness tests run unchanged against this kernel. The temporary Harness loader uses [Pol's Spec comparator](../cordis-spec/src/diff.ts) for both schema comparisons and live updates. TypeScript transpiles the upstream decorator fixtures. The default suite runs 113 Harness cases and 391 rc.15 cases. Pass a third path to an installed Harness workspace at the pinned revision to add 27 cases for volatile updates, hot reload and configuration write-back. This path supplies dependencies only. The command installs nothing.

```sh
npm run test:cordis -- /path/to/cordis /path/to/deepseek-harness /path/to/installed-harness
```

[The runner](../../scripts/test-cordis.ts) requires all selected Harness tests to pass. The rc.15 baseline has 331 passes, 59 [named differences](upstream-differences.json) and one optional internal Node importer skip. Of the differences, 33 cover Fiber behavior, one covers empty aggregate errors and 25 require executable expressions in configuration. Five cases wait for transitions that cannot occur with Harness states. The runner checks timeout names, test counts, statuses and unhandled errors.

One Fiber difference concerns listener errors. The deprecated rc.15 `plugin()` alias expects the logger to identify the registration object. Harness identifies the owning fiber returned by awaiting that registration. [Local tests](../../packages/boot/test/cordis-handles.test.ts) check ownership, lifecycle and validation through both APIs.

## Check Harness plugins against the built package

Use an installed Harness workspace at the pinned revision with its host file-locking addon built. The second path can be omitted if the repository contains these dependencies.

```sh
npm run build -w cordis
npm run test:cordis:plugins -- /path/to/deepseek-harness /path/to/installed-harness
```

[This check](../../scripts/test-cordis-plugins.ts) extracts the pinned sources to a temporary directory. It compiles the Harness consumers against the local Cordis declarations and runs their original tests against the matching JavaScript. The 59 files cover the Agent loop, tool registry, plugin inventory, working directory and hot reload. All 1,166 cases must pass. The suite omits two tests for documentation and catalog generators. It installs no dependencies and needs no account or model provider.
