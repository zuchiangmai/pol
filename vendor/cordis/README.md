# Cordis in Pol

The runtime combines two pinned sources. The earlier Pol snapshot at `baf91e4` is superseded. The application imports a single local `cordis` package. There is no second Cordis kernel at runtime.

| Input | Revision | Role |
| --- | --- | --- |
| [cordiverse/cordis v4.0.0-rc.15](https://github.com/cordiverse/cordis/tree/09f7b8f857b75aab7034398b69d943f46e61eba5/packages/core/src) | `09f7b8f857b75aab7034398b69d943f46e61eba5` | Context, events, reflection, registry, services, effects, thenable fibers, [Spec](../cordis-spec/README.md) and [Group](../cordis-group/README.md) |
| [DeepSeek Harness Cordis 4.2.0](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/vendor/cordis) | `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` | Fiber state and concurrent updates, lifecycle safeguards, configuration access, volatile references and logger behavior |

The source in `src/` includes the small cosmokit functions needed by the kernel, immutable volatile snapshots from the Harness cosmokit package, and the Standard Schema declarations. The MIT notices are in `LICENSE`, `LICENSE.deepseek`, `LICENSE.cosmokit` and `LICENSE.standard-schema`.

## Contract choices

- Keep the rc.15 module layout, including [events.ts](src/events.ts) and [reflect.ts](src/reflect.ts). Harness plugins can call `ctx.mixin` and `ctx.accessor` through the same reflection service. A component receives its committed services until its cleanup finishes. Service replacement and reentrant cleanup preserve Cordis ownership.
- Save the handle returned by `const fiber = ctx.use(plugin, config)`. The result of `await fiber` is the active class instance or `undefined`. The handle remains available for `update`, `restart` and `dispose`.
- The six Harness states are `PENDING`, `LOADING`, `ACTIVE`, `FAILED`, `DISPOSED` and `UNLOADING`. A retained update stays active. A rejected handler rejects its own update. A subsequent update can finish first. An older handler cannot publish over a later revision, restart or disposal. An in-flight activation can be superseded.
- Register ownership before announcing a new plugin. On disposal, `internal/plugin` runs before the runtime is removed so the Harness Loader can persist a disabled entry. The rc.15 `internal/fiber` event follows removal. A pending fiber may own effects before activation. Disposing it drains those effects. Unloading rejects new effects and isolates observer failures. The logger preserves empty aggregate errors.
- Use `rawConfig` for submitted input and `effectiveConfig` for the running value. Preview a candidate with `resolveConfig`. The `internal/commit` notification and the per-fiber commit callback preserve write-back. `field.volatile` changes use the shared cosmokit reference protocol and an instance-scoped `loader/volatile-update` notification.

## Rebuild and compare

Run from the repository root. The generated JavaScript and declarations under each `lib/` directory are tracked. Rebuild in dependency order.

```sh
npm run build -w cordis
npm run build -w @cordisjs/spec
npm run build -w @cordisjs/group
npx vitest run --no-cache packages/boot/test packages/bundle-host/test/svc-volatile.test.ts
npm run test:cordis -- /path/to/cordis /path/to/deepseek-harness
```

The last command needs two Git repositories containing the exact commits above. It archives their tests into a temporary directory. Seven Harness assignments are adapted to keep rc.15 thenable handles before awaiting them. The assertions remain unchanged. Decorator fixtures are transpiled with TypeScript.

[The comparison](../../scripts/test-cordis.ts) runs 102 selected Harness tests, including Timer, Loader, Include and entry commits, and 391 upstream core, Spec and Group tests. All 102 Harness tests must pass. The rc.15 results are 331 passes, 59 [named differences](upstream-differences.json) and one optional internal Node importer skip. Of the differences, 32 cover Fiber semantics, one covers logging and 26 require executable expressions in configuration. Five of these tests wait for transitions that cannot occur in this runtime. The runner checks the timeout names, counts, exact expected test statuses and unhandled errors. A successful comparison means this baseline matched. Review any change to the baseline against both pinned inputs.
