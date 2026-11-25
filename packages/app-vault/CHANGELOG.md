# @pol/app-vault

这个包自己管版本（semver），和别的包无关。

## 0.1.0 — 2026-11-25

- 产品正式更名为 `Vault`（中文「数据舱」），包由 `@pol/app-pod` 迁为 `@pol/app-vault`：服务名改为 `model.vault`，路由改为 `/settings/vault`（兼容 `/settings/pod`），语言域改为 `pol-vault`，导出归档清单升级为 `pol/vault`（向后兼容读取旧 `pol/pod` 归档与 `self-key` 封包）。
