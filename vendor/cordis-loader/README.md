# vendor/cordis-loader

pol 的装载器：把配置行变成插件树。按 zumind 0130 收进仓库，和 `vendor/cordis` 钉同一个上游提交。

## 来源

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/cordiverse/cordis |
| 标签 | `v4.0.0-rc.13`（装载器自己的版本是 `1.0.0-rc.10`） |
| 提交 | `bc9fae7a92de7f74417e54eaf3decdecf71f937a`（2026-11-13） |
| 目录 | `packages/loader/src` → 这里的 `src/` |
| 许可证 | MIT，见 `LICENSE`；cosmokit 的见 `LICENSE.cosmokit` |

## 本地改动

- **V1**：上游依赖 `cosmokit` 包，这里不装。`src/cosmokit.ts` 是 cosmokit 1.8.1 里装载器用到的函数（`isNullable`、`isNonNullable`、`defineProperty`、`valueMap`、`deepEqual`）和两个类型，照它发布的 `lib/` 摘出。`src/` 下其余文件只把 import 改指本地文件。
- **V2**：配置不跑代码。`src/config/utils.ts` 去掉了模块加载时的 `new Function` 包装和表达式的栈追踪；`evaluate()` 一律抛错，`isJsExpr()` 一律返回 `false`。所以 `{ __jsExpr }` 只是普通数据，`disabled` 只收布尔值。pol 的配置有些层来自别人（ARCHITECTURE.md「组合包与 profile」）。

## pol 怎么用

pol 不用上游的文件读写和模块解析。`@pol/boot` 的 `PolLoader` 继承 `Loader`，改写两处：

- `import(name)`：只从组合包给的模块表里取，表里没有就报错；
- `commit()`：配置只在内存里，不写回文件。

`src/internal.ts`、`src/resolve.ts` 和 `EntryTree.import()` 用到 Node 的模块，浏览器里跑不了。设备启动（迁移第 4 步）再处理。

## 编译

同 `vendor/cordis`：上游源码用了 Node 去类型跑不了的写法，这里单独编译，产物 `lib/` 一起提交。改了 `src/` 以后重编：

```bash
npm run build -w @cordisjs/loader
```

## 升级

换一个上游提交：把 `packages/loader/src` 拷进 `src/`，重做 V1、V2，重编，跑 `npm run verify`，改上面的「来源」表。
