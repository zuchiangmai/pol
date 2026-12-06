# vendor/dsh-client-ui-slots

Slot registry pure core (`SlotCore`, `SlotMap`, `SlotFactoryMap`, and derived prop/store contracts) used by `@pol/ui` and declaration-merged by client/market packages, vendored per zumind 0109.

## Upstream Source

| Field | Value |
|---|---|
| Repository | https://github.com/deepseek-ai/deepseek-harness |
| Tag / Commit | `dsh-v0.2.3-alpha.4` at `da0d9842537f4ce472691d53ad9467eaa5a0b0a8` |
| Directory | `packages/client/ui-slots/src` -> `src/` here |
| License | MIT (`LICENSE`) |

## Local Patches

- **Direct `cordis` import（直连 vendored `cordis`）**: `src/renderer.ts` imports `Context` from `'cordis'` instead of `'@deepseek-ai/cordis'`, removing the need for a `tsconfig.json` `paths` alias and hoisting `@deepseek-ai/dsh-client-ui-slots` into the workspace root so downstream packages augment `"@deepseek-ai/dsh-client-ui-slots"` directly without deep `node_modules` relative paths. Retirement condition: permanent under zumind 0109.

## Building

```bash
npm run build -w @deepseek-ai/dsh-client-ui-slots
```
