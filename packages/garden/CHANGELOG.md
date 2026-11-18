# @pol/garden

这个包自己管版本，和别的包无关。

## 0.1.1 — 2026-11-18

- 城不替非居民存数据：非居民只有入城申请（写给本城的 `city/role`）被收下，别的记录回「deny」。去掉 `guestQuota` 配置项。撤回照收。

## 0.1.0 — 2026-11-18

- 新建：居民在城里的空间。
- 主机面（`@pol/garden/host`）：居民签一条 `garden/name` 记录取一个名字，先到先得，一人一个；每个人存了多少、额度多少；超了额度的记录不收。接口在 `/.well-known/pol-garden/`。
- 设备面（`@pol/garden/device`）：`ctx.garden`（按名字找人、看一个人的空间），和 `/@名字` 的个人页（`person.page`）。
