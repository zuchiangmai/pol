# @pol/ui-identity

这个包自己管版本（semver），和别的包无关。

## 0.1.3 — 2026-11-21

- 「身份未注册」的纸（负责人 2026-11-20 看过画布后说「请你开始实现」）：目录里没有这台设备的身份、设备自己又补不回来时，叠在页面上问本人要恢复密钥（`client/register.tsx`、`registerer.ts`，登记进 `shell.overlay`）。一句话「PLC 里没有这个身份，你写的内容暂时发不出去。」，一格恢复密钥（带着身份号，密码管理器能照账号填），「重新注册」和「以后」。内核发现时自己弹一次；按了「以后」，这次打开不再自己弹，内核发 `registration/needed`（按了城名旁的「身份未注册」、按了要城答复的按钮）时再弹。不是恢复密钥的字和别的身份的钥匙都说「恢复密钥不匹配」，目录没收下说「无法连接到 PLC。这一步需要联网。」；正在注册时按钮写「正在 PLC 注册…」、不能再按也不能关；注册好，或者身份从别处回到了目录，纸自己收起。设置里的那一行和头像弹纸的小字还没有，等身份各页的重写带上。

## 0.1.2 — 2026-11-21

- 这个源还留着恢复密钥（本人没存到别处）时，内核问就给（`registration/recovery-key`，`wire.ts` 的 `lendRecoveryKey`）：目录丢了这个身份，设备用它自己重新注册。

## 0.1.1 — 2026-11-21

- 没有身份时「需要时才问」（负责人 2026-11-20：「改成需要時才問」）：行 `ui-identity` 的模块换成 `@pol/ui-identity/client`，照 `ui-layout` 的写法先起服务、再登记界面。界面插件挂内核的能力事件 `store/no-identity`：人刚点过或按过键（10 秒内）时，写入因为没有身份被拒之前，先在 `shell.overlay` 打开一张 ui-kit 的弹纸（「欢迎来到本城」「这台设备上还没有身份。」，登录、新建身份），写入等它结束再拒；页面自己写的不问。新建身份、登录去各自的页，关掉、换页、卸掉这一行都结束这一问。弹纸是只拿 props 的组件（`src/client/ask.tsx`），开关是源（`src/client/asker.ts`）。桌面下的手写欢迎卡去掉：`welcome()` 改成 `toUpgrade()`，只剩把旧版留下身份的人带去升级页。测试 `test/ask.test.tsx`，屏幕 `test/screens/ask.html`。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-identity`（授权只有 `garden/name` 一种记录），服务 `ctx.uiIdentity`：本机保管的钥匙（`keys.ts`，原 `apps/web/src/keys.ts`；页面没有 IndexedDB 时放在内存里，和设备的记录库 `auto` 一样，钥匙库归这个服务所有，不是模块级的），页面起来时就装进内核的 `keys`（`Service.init`，在画任何一页之前）；设置里的「身份」一节的外壳一面（`settings-api.ts`）；接着做 V0.2 的升级（`wire.ts`）；有身份以后请浏览器保留本站的存储（`keeper.ts`，原 `shell/installed.ts` 的一半）。
- 从 `apps/web` 原样搬来、这一期不重写的手写 DOM：新建身份和保存恢复密钥、登录（扫码和恢复密钥）、连接新设备（两头）、给别的站点的登录页、桌面下的欢迎、头像下的「我」、提醒保存恢复密钥的卡片（`pages.ts`，原 `main.ts` 的 `create`、`keyPage`、`receive`、`receiveScan`、`recoverPage`、`give`、`linkPage`、`loginPage`、`welcome`、`meSheet`、`saveRemind`，和 `identity/` 的各文件）。各页经 `@pol/ui/dom-page` 登记进 `main`，向 `ctx.layout` 登记自己的地址；城名核对过以后只让这一页重画。登录页的 `message` 监听在离开这一页时撤掉。测试跟着搬。
