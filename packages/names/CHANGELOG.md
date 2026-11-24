# @pol/names

这个包自己管版本（semver），和别的包无关。

## 0.1.2 — 2026-11-24

- 新增纯投影单元 `namesUnit`，直接折叠名片与旧版链接，替换过渡期 `sliceUnit` 并补充 `checkUnit` 顺序无关性测试。

## 0.1.1 — 2026-11-24

- 名字表刷新改由 `ctx.projections.register` 驱动，移除直接 `store.watch`。

## 0.1.0 — 2026-11-24

- 新包（决策 0171）：从 `@pol/device` 移出 `NameService`（`ctx.names`，行 id 保持 `names`），由 `@pol/bundle-device` 默认安装，纯搬，行为不变。
