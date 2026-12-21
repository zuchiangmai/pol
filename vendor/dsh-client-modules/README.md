# Browser module loader

Pol vendors the browser half of [DeepSeek Harness 0.3.0-rc.4](https://github.com/deepseek-ai/deepseek-harness/tree/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/client/modules) at `9e7a0955611d0ce6ad198b8b750cbb90ee1d120b` under the accompanying MIT license.

## Source and local changes

- The ten files in `src/client/`, plus `src/chunks.ts` and `src/protocol.ts`, match upstream `packages/client/modules/src` byte for byte. Registration types in `src/client-module.ts` come unchanged from `packages/util/package-manifest/src/client-module.ts`.
- `src/combo.ts` extracts the route constant and three pure URL functions from `packages/client/modules/src/index.ts` lines 230–232 and 268–286. The only addition exports `comboReference`. This keeps server imports out of the browser. Use the upstream export if it becomes available.
- `entry.ts` selects the loader, manifest parser, release gate and URL function. `client.d.ts` narrows the public types to the browser surface used by Pol. The upstream host, Cordis loader plugin, iframe providers and synced configuration types stay outside this package's public contract.
- Import `@deepseek-ai/dsh-client-modules/client`. Pol supplies the bundle transport and owns authorization and plugin activation. Calling `ClientEntries.start` would mount a second graph. A release match compares version and commit only. It cannot establish file integrity or offline readiness.

## Rebuild and verify

Use the repository's locked tools. The committed browser ESM has no external imports.

```sh
npm run build -w @deepseek-ai/dsh-client-modules
npm run check -w @deepseek-ai/dsh-client-modules
npm run check:upstream -w @deepseek-ai/dsh-client-modules -- "$DSH_CHECKOUT"
```

The first two commands work offline after workspace setup. The third reads a local Git checkout containing the pinned commit. It compares sources and the license, then runs the upstream loader, chunk dependency and main realm suites against the built module system. Test copies in the ignored `dist/` use the workspace's Cordis and Happy DOM with external file loading disabled and simulated load events. Tests of the unexported entry plugin and internal helpers use the original source. No browser network requests are required.

On upgrade, change the pin and version, refresh the listed sources, check the public types against upstream and rebuild. Compare the package again before accepting the new generated artifact.

DocumentStyles and its scope helper come unchanged from the same revision under packages/client/ui-renderer/src/client/styles. The worker verifies and stores software. Only materialized dsh records contribute document styles.
