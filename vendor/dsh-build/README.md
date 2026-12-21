# Browser factory preset

Pinned [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/tree/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/client) at `9e7a0955611d0ce6ad198b8b750cbb90ee1d120b`, under its MIT license.

The client preset is upstream `packages/client/tsdown.client.ts` with three edits. It exports `clientConfig` for independent model and view builds. The chunk and protocol imports share the existing copies in `vendor/dsh-client-modules`. Other sources under `packages/` and `scripts/` match upstream. The local `index.mjs` and declaration expose just the preset needed by Pol.

Run `node vendor/dsh-build/upstream.mjs "$DSH_CHECKOUT"` to compare against a checkout containing the pinned commit. Update both dsh pins together. Run `npx vitest run apps/web/test/plugin-build.test.ts` to verify registration, deferred styles and local chunks using the locked tsdown toolchain.

Pol supplies shared imports, browser worker URLs, raw text imports and content-addressed output in `apps/web/plugin-build.ts`. The dsh preset builds factories, stylesheets and lazy chunks. Its Node package layout, release profiles and package installation logic are outside the browser build.
