# @pol/app-vault：数据舱（Vault）

个人数据舱核心插件，提供本机个人数据的目录浏览、DASL `.car` 可携带归档导入导出，以及基于 `did_zu_<id>/`（工作树 JSON + `blobs/` + `.zu/` 真值层）的本机磁盘增量双向同步。

## 边界

- 对象层（`src/`）运行在设备树（`pol-device`），登记纯折叠单元并提供 `model.vault` 服务。
- 界面插件（`src/client/`）运行在页面树（`pol-page`），登记 `/settings/vault`（兼容旧地址 `/settings/pod`）与本机磁盘（File System Access API）桥接，React 组件只接收纯 props。
- 跨城导入时，仅将本人签名的无 `to` 记录（如 `me/box`）和写给当前城邦的记录排入主机投递队列；写给其他城邦的历史记录完整保留在本机。
