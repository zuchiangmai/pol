# @pol/apps

这个包自己管版本（semver），和别的包无关。

## 0.1.4 — 2026-11-25

- `test/retire.test.ts` 对齐 `market/podcast` 已重新发布的目录现状：仅断言 `hack` 与 `aide` 退役，确认 `podcast` 随目录保留。

## 0.1.3 — 2026-11-25

- `AppsService` 新增 `types()` 运行时类型总表（决策 0168）：合并 `POL_TYPES` 与各已加载工坊应用在代码包中导出的 `types` 声明，卸载应用时自动移除。

## 0.1.2 — 2026-11-24

- `AppsService` 在 `key` 为空字符串（未登录访客视角）时只用内存、不读写 `localStorage`，每次退出都展示干净的本城默认应用；`roster` 锁定首次解锁的账户 `did`，防止多账户切换前跨账户串写应用选择。

## 0.1.1 — 2026-11-24

- 名册写入改为显式构造 `ValueMap`，移除 `as unknown` 强转。

## 0.1.0 — 2026-11-24

- 新包（决策 0171）：从 `@pol/device` 移出应用名册 `AppsService`（`ctx.apps`，行 id 保持 `apps`）、`roster`（行 id 保持 `roster`）与权限覆盖 `covers`，由 `@pol/bundle-device` 默认安装，纯搬，行为不变。
