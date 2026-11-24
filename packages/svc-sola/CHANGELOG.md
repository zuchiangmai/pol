# @pol/svc-sola

这个包自己管版本（semver），和别的包无关。

## 0.1.1 — 2026-11-24

- 用 `provider(..., wards)` 声明式角色权限表取代 6 处散落在处理函数内的 `need()` 校验。

## 0.1.0 — 2026-11-24

- 从 `@pol/host` 拆出独立主机服务包 `@pol/svc-sola`，保持行 id `sola` 与 `ctx.svc` 服务名不变。
