# @pol/places

这个包自己管版本（semver），和别的包无关。

## 0.1.2 — 2026-11-24

- `key` 为空字符串（未登录访客视角）时不向 `localStorage` 落盘，退出后回到干净访客视角。

## 0.1.1 — 2026-11-24

- 移除未使用的导入以消除 Biome 警告。

## 0.1.0 — 2026-11-24

- 新包（决策 0171）：从 `@pol/device` 移出多城服务 `PlacesService`（`ctx.places`，行 id 保持 `places`），由 `@pol/bundle-device` 默认安装，纯搬，行为不变；并补测试证明 `places` 停用或卸载时本城记录照常读写与同步。
