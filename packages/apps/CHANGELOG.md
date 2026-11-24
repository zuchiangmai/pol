# @pol/apps

这个包自己管版本（semver），和别的包无关。

## 0.1.1 — 2026-11-24

- 名册写入改为显式构造 `ValueMap`，移除 `as unknown` 强转。

## 0.1.0 — 2026-11-24

- 新包（决策 0171）：从 `@pol/device` 移出应用名册 `AppsService`（`ctx.apps`，行 id 保持 `apps`）、`roster`（行 id 保持 `roster`）与权限覆盖 `covers`，由 `@pol/bundle-device` 默认安装，纯搬，行为不变。
