# @pol/ui-identity

这个包自己管版本（semver），和别的包无关。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-identity`（授权只有 `garden/name` 一种记录），服务 `ctx.uiIdentity`：本机保管的钥匙（`keys.ts`，原 `apps/web/src/keys.ts`；页面没有 IndexedDB 时放在内存里，和设备的记录库 `auto` 一样，钥匙库归这个服务所有，不是模块级的），页面起来时就装进内核的 `keys`（`Service.init`，在画任何一页之前）；设置里的「身份」一节的外壳一面（`settings-api.ts`）；接着做 V0.2 的升级（`wire.ts`）；有身份以后请浏览器保留本站的存储（`keeper.ts`，原 `shell/installed.ts` 的一半）。
- 从 `apps/web` 原样搬来、这一期不重写的手写 DOM：新建身份和保存恢复密钥、登录（扫码和恢复密钥）、连接新设备（两头）、给别的站点的登录页、桌面下的欢迎、头像下的「我」、提醒保存恢复密钥的卡片（`pages.ts`，原 `main.ts` 的 `create`、`keyPage`、`receive`、`receiveScan`、`recoverPage`、`give`、`linkPage`、`loginPage`、`welcome`、`meSheet`、`saveRemind`，和 `identity/` 的各文件）。各页经 `@pol/ui/dom-page` 登记进 `main`，向 `ctx.layout` 登记自己的地址；城名核对过以后只让这一页重画。登录页的 `message` 监听在离开这一页时撤掉。测试跟着搬。
