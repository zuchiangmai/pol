# @cordisjs/spec

Pol vendors [Spec 1.0.0-rc.0](https://github.com/cordiverse/cordis/tree/09f7b8f857b75aab7034398b69d943f46e61eba5/packages/spec/src) from the same rc.15 revision as [the kernel](../cordis/README.md). It owns each declaration, its isolation boundary, optional outer dependency fiber and inner component. The local copies of cosmokit helpers and Standard Schema declarations retain their license notices.

## Integration

- `SpecHost.import` lets each tree resolve its own module table. Pol supplies this hook through [PolLoader](../../packages/boot/src/loader.ts). Fallback dynamic imports are browser-compatible and use no Node loader internals. The base URL comes from the host context or its optional filesystem service.
- `outerFiber`, `innerFiber` and `resolvedInject` expose the declaration for inspection. Source locations remain available to the host for import and schema errors.
- Configuration is data. `isJsExpr` always returns false and `evaluate` rejects execution. The `__rawValue` wrapper passes nested group declarations through by reference.
- The [schema-aware comparison](src/diff.ts) reads Pol field metadata and the Harness Schemastery object dictionary, defaults and volatile markers. It compares other schemas strictly and runs no validators or expressions during comparison. Only validated volatile changes on an active instance with a stable envelope update existing references in place. Invalid volatile input leaves the running values intact. Other changes use the component's normal update path.
- A retained update runs while its fiber stays active. The declaration waits for the current update, including asynchronous handlers. Replacement, self-commit or unload releases the superseded waiters. Pending imports and teardown still settle before the next activation.

Build with `npm run build -w @cordisjs/spec` after rebuilding the kernel. Track both `src/` and `lib/`. The [cross-project check](../cordis/README.md#rebuild-and-compare) records all upstream cases affected by data-only configuration.
