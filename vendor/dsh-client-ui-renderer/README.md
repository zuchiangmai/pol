# vendor/dsh-client-ui-renderer

Browser UI renderer (`SlotRegistry`, React slot/factory bindings, and `ctx.uiRenderer`) used by `@pol/ui`, vendored per zumind 0109.

## Upstream Source

| Field | Value |
|---|---|
| Repository | https://github.com/deepseek-ai/deepseek-harness |
| Tag / Commit | `dsh-v0.2.3-alpha.4` at `da0d9842537f4ce472691d53ad9467eaa5a0b0a8` |
| Directory | `packages/client/ui-renderer/{src,locale}` -> `{src,locale}/` here |
| License | MIT (`LICENSE` and `LICENSE.react`) |

## Local Patches

- **Standard ESM output and direct `cordis` imports（标准 ESM 编译产物与直连 `cordis`）**: Upstream published `lib/client.js` as a `window.__ModuleLoader__.load(...)` bundle targeting DSH's runtime module loader and `'@deepseek-ai/cordis'`. `src/client/{index.ts,app.tsx,registry.ts}` repoint `'@deepseek-ai/cordis'` to `'cordis'` and `tsc` compiles directly to standard ESM in `lib/`, allowing `@pol/ui` to load `@deepseek-ai/dsh-client-ui-renderer/client` without global `__ModuleLoader__` shims. Retirement condition: permanent under zumind 0109.
- **Native React 19 `useSyncExternalStoreWithSelector`（基于 React 19 原生 `useSyncExternalStore` 内联选择器桥接）**: `src/client/bind.ts` inlines React's MIT selector wrapper (`LICENSE.react`) directly over `react`'s built-in `useSyncExternalStore` instead of importing the CJS React 16/17 compatibility shim `use-sync-external-store/shim/with-selector`. Retirement condition: permanent under zumind 0109.

## Building

```bash
npm run build -w @deepseek-ai/dsh-client-ui-renderer
```
