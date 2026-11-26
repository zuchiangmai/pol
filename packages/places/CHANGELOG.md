# @pol/places

这个包自己管版本（semver），和别的包无关。

## 0.1.3 — 2026-11-26

- 新增首城同步锚点 `anchor` 配置与 `setAnchor(did)`：无 `to` 的个人随身记录（`me/box` 槽位）在读写两端一致路由至账号的首座城邦主机（`anchor`），浏览外城时保持首城后台同步组在线，消除跨城切换时的读写脑裂；`remove(did)` 保护 `anchor` 并通知 `ctx.pod` 同步撤城状态。

## 0.1.2 — 2026-11-24

- `key` 为空字符串（未登录访客视角）时不向 `localStorage` 落盘，退出后回到干净访客视角。

## 0.1.1 — 2026-11-24

- 移除未使用的导入以消除 Biome 警告。

## 0.1.0 — 2026-11-24

- 新包（决策 0171）：从 `@pol/device` 移出多城服务 `PlacesService`（`ctx.places`，行 id 保持 `places`），由 `@pol/bundle-device` 默认安装，纯搬，行为不变；并补测试证明 `places` 停用或卸载时本城记录照常读写与同步。
