# vendor/cordis

pol 装卸插件用的 Cordis 核心，按 zumind 0109 收进仓库：源码钉在上游一个提交上，本地改动逐条记在下面，不依赖 `@deepseek-ai/*` 的分叉包。

## 来源

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/cordiverse/cordis |
| 标签 | `v4.0.0-rc.13` |
| 提交 | `bc9fae7a92de7f74417e54eaf3decdecf71f937a`（2026-11-13） |
| 目录 | `packages/core/src` → 这里的 `src/` |
| 许可证 | MIT，见 `LICENSE` |

选 rc.13：它把 plugin 改名 component、`ctx.plugin` 改 `ctx.use`（`plugin` 还在，标了弃用）。pol 从空白写起，直接用新名字，免得以后再迁。

## 本地改动

- **V1**：上游依赖 `cosmokit` 和 `@standard-schema/spec` 两个包，这里不装。`src/cosmokit.ts` 是 cosmokit 1.8.1 里 Cordis 用到的三个函数（`defineProperty`、`isNullable`、`hyphenate`）和三个类型，照它发布的 `lib/` 原样摘出；`src/standard-schema.ts` 是 `@standard-schema/spec` 1.1.0 的 `dist/index.d.ts` 原文。`src/` 下其余文件只把这两处 import 改指本地文件，别的没动。许可证见 `LICENSE.cosmokit`、`LICENSE.standard-schema`。

## 编译

上游源码用了 `const enum`、`namespace`、构造参数属性，Node 自带的去类型跑不了，pol 根目录的严格设置（`erasableSyntaxOnly` 等）也不收。所以这里照上游 `packages/core/tsconfig.json` 的设置单独编译，产物 `lib/`（JS 和 `.d.ts`）一起提交，别的包经 `import … from "cordis"` 只用 `lib/`。

改了 `src/` 以后重编：

```bash
npm run build -w cordis
```

## 升级

换一个上游提交：把 `packages/core/src` 拷进 `src/`，重做 V1 的两处 import，重编，跑 `npm run verify`，改上面的「来源」表。上游的破坏性改动按提交记在 sibian-os `research_notes/插件-Cordis与Koishi-2026-11-15.md`「3.x 到 4.0」一节。
