# @pol/app-vault

这个包自己管版本（semver），和别的包无关。

## 0.1.3 — 2026-11-26

- 归档打包、自加密空间封存、跨城可携性同步、按城清缓存（`clearCityCache`）与每账号独立磁盘镜像句柄（`pod-fs:<did>`，重连先拉后推 Pull-Before-Push）统一委托给内核层 `ctx.pod`（`@pol/pod`）；数据舱仅展示与管理接入个人 Pod 的空间，完全隔离在外的 `health` 空间不再进入数据舱快照、`.car` 导出或磁盘镜像。

## 0.1.2 — 2026-11-25

- 在「设置」侧栏（`hall.section`）注册「数据舱」导航项，数据舱页面顶栏改为返回上一级设置页（`goBack`）。

## 0.1.1 — 2026-11-25

- 条目详情弹纸（`InspectSheet`）新增「送往发布台」入口，支持将个人数据舱中的记录、加密数据或照片直接送入「发布」草稿工作台（发布前仍仅保存在本机）。

## 0.1.0 — 2026-11-25

- 产品正式更名为 `Vault`（中文「数据舱」），包由 `@pol/app-pod` 迁为 `@pol/app-vault`：服务名改为 `model.vault`，路由改为 `/settings/vault`（兼容 `/settings/pod`），语言域改为 `pol-vault`，导出归档清单升级为 `pol/vault`（向后兼容读取旧 `pol/pod` 归档与 `self-key` 封包）。
