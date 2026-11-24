# @pol/app-pod：Pod

个人数据舱核心插件，提供本机全量个人数据的主权可视化、校验、DASL `.car` 可携带归档导入导出，以及连接本地磁盘文件夹的实时镜像能力。

## 边界

- 对象层（`src/`）运行在设备树（`pol-device`），登记纯折叠单元并提供 `model.pod` 服务。
- 界面插件（`src/client/`）运行在页面树（`pol-page`），登记 `/settings/pod` 页面与本地文件夹（File System Access API）桥接，React 组件只接收纯 props。
- 跨城导入时，仅将本人签名的无 `to` 记录（如 `me/box`）和写给当前城邦的记录排入主机投递队列；写给其他城邦的历史记录完整保留在本机。
