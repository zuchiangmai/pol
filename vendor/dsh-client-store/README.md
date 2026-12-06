# vendor/dsh-client-store

React-free observable and snapshot-store contracts with the Zustand/Immer engine used by `@pol/ui`, vendored per zumind 0109 so `pol` carries zero external `@deepseek-ai/*` registry dependencies.

## Upstream Source

| Field | Value |
|---|---|
| Repository | https://github.com/deepseek-ai/deepseek-harness |
| Tag / Commit | `dsh-v0.2.3-alpha.4` at `da0d9842537f4ce472691d53ad9467eaa5a0b0a8` |
| Directory | `packages/client/store/src` -> `src/` here |
| License | MIT (`LICENSE`) |

## Local Patches

- **Explicit runtime dependencies and ESM build（补齐直接运行时依赖并输出标准 ESM `lib/`）**: Upstream listed `immer` and `zustand` under `devDependencies` and `peerDependencies` on `@deepseek-ai/cordis`. `package.json` declares `immer` and `zustand` in `dependencies` and peers on `cordis`, and replaces `process.env.NODE_ENV` typing via a minimal inline global check so `tsc` compiles `src/` directly into committed `lib/` with `types: []`. Retirement condition: permanent under zumind 0109.

## Building

```bash
npm run build -w @deepseek-ai/dsh-client-store
```
