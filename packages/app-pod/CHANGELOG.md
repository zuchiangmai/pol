# @pol/app-pod

这个包自己管版本（semver），和别的包无关。

## 0.1.0 — 2026-11-25

- 新包：Pod 个人数据舱核心插件（`@pol/app-pod` 对象层与 `./client` 界面插件）。可视化本机三圈隐私数据（本机独享 `ctx.data` 含 `health` 隔离空间、本人私密自封 `me/box` 明文检视、公开签名记录与多媒体附件）、多城镜像与无应用孤儿数据；支持一步到位 DASL `.car` 归档导入导出（含 `self-key` 默认自动封包与可选口令加密 `ctx.data`，跨城仅同步无 `to` 与当前城记录、其余留存本地）、可读文件导出，以及照 Logseq File System Access API 设计的本地文件夹实时镜像同步。
