# @pol/ui-identity

这个包自己管版本（semver），和别的包无关。

## 0.1.9 — 2026-11-21

- 保存恢复密钥卡片里按钮的重置放进层 `base`：部件库 `kiln.css` 的 `.btn`（层 `parts`）照旧压过它，卡片的两个按钮回到原来的细边框和字号（上一版放在层外时它压过了 `.btn`）。
- 保存恢复密钥卡片的规则放在 `identity.css` 开头、层外，和它原来在外壳样式里时一样：`.save-remind p` 照旧以权重压过 `.id-warn` 的颜色，本包同样重的规则在后面照旧赢。
- 保存恢复密钥的卡片（`save-card.tsx`，`.save-remind*`）的样式搬进 `client/identity.css` 末尾的 `parts` 层（原来是外壳 `apps/web/desk.css` 的，样式搬家时暂放在 `@pol/ui-desk`）；说页面铺满窗口的注释改指 `@pol/ui-kit` 的 `page-bar.css`。
- 取景框和二维码从 `@pol/ui/qr` 拿（原来 `@pol/ui/v02/ui`），自己那份 `v02-ui.d.ts` 删掉（类型在 `@pol/ui` 里）；城里名字的规则 `SITE_NAME` 从 `@pol/app-kit` 拿（`app-kit` 的 `views/garden.ts` 删了）。测试里的语言包路径跟着搬。

## 0.1.5 — 2026-11-21

- 从本机退出以后，页面回到桌面并重新载入：内核里这个人的签名钥、用他的钥匙读出来的东西、他的应用和职务都不留在页面里，共用设备上下一个人看到的是访客的桌面（走查 M7：原来退出只删了存着的钥匙，桌面要刷新才变）。组合测试证明退出后本机没有钥匙、页面回到 `/` 并重新载入。
- 用「连接新设备」登录：组合测试证明收下钥匙以后，标准钩子 `useMe`、`useApps` 的源不刷新就跟着变（走查 M6，重写后已不在：收下钥匙即装进内核，发 `keys/loaded`）。
- 从别的页打开的新建身份（那里要签东西，「需要时才问」带过来的），存好恢复密钥后回到那一页，不再落到桌面；从登录、找回这几页来的仍回桌面。
- 「我」的弹纸打开后键盘焦点在纸里（部件库的弹纸，测试补了一句）。

## 0.1.4 — 2026-11-21

- 身份各页照 dsh 式 React 重写（P2「身份」，zumind 0160），行为不变。对象层是服务 `uiIdentity`（`src/`，不碰 React）：钥匙照旧在 `keys.ts`；四个模型各出源和动作：本人和恢复密钥在哪（`person.ts`，原 `settings-api.ts`；源里只有身份号、名字、公钥、恢复密钥在哪，没有签名钥）、新建身份（`create.ts`：问城句柄是否可用，建身份、登记目录、取名字并等城确认；城或目录问不到时什么都不建，也不留半个身份）、设备之间接收和交出（`link.ts`：新设备的码和倒计时、核对的六位数、不一致不收、收到的对不上目录就不收；交出前问城和网址，一个按钮）、用恢复密钥登录（`recover.ts`：先看填的对不对，再轮换进本机的新签名钥，别的设备上的钥匙停用）。纯逻辑 `recovery.ts`、`link-check.ts`、`keeper.ts`、`wire.ts` 不变：确认恢复密钥只认完整的一把，恢复密钥只在本机时不让退出。
- 界面插件（`src/client/`，行的模块 `@pol/ui-identity/client`）：八页（`/new`、`/new/key`、`/receive`、`/receive/scan`、`/recover`、`/give`、`/link`、`/login`）是只拿 props 的组件，键和地址照旧（`shell.new` 等）；每一页的一次打开从人换到这一页开始，离开就结束（码的等待、登录页的 opener 消息跟着停），多步的流程是这一页自己的状态，刷新、后退都从头开始，和原来一样。剪贴板、旧版的取景框、密码管理器、主屏幕上的名字、登录页的 opener 和 `postMessage`、请浏览器保留存储都在 `apply` 里。顶栏和顶栏下那条线由 `ui-city` 的工厂 `city.bar`、`city.line` 画（`renderFactorySlot`，尾上带城的标记；这一行不在时是部件库的 `PageBar`，返回照旧）。「我」的弹纸是部件库的 `Sheet`，登记进 `shell.overlay`，桌面按本人的印记时经 `ctx.uiIdentity.openMe()` 打开。保存恢复密钥的卡片叠在桌面上（`shell.overlay`，只在桌面这一页），桌面不画它。没有身份、旧版留下身份的人从桌面带去升级页由这一行自己做（`toUpgrade()`，只在桌面上，问两次也只带一次）；桌面原来替它问的那段过渡代码删掉（`ui-desk`）。旧桌面用的 `meSheet`、`saveRemind` 删掉。设置里的「身份」一节从 `@pol/ui` 搬进来，照新写法登记进 `hall.section`（`id: identity`、排 0，属主给的 props 不变）。二维码用部件库的 `Qr`。需要时才问、身份未注册两张纸的登记换成这一行同一个 `locale`（`pol-identity`），各句仍在原来的域里说。要联网的按钮（新建、用恢复密钥登录、我可以用已登录的设备）读 `useLink`：断网时按不动，字后面写「 · 要联网」，不再用类名 `net`；身份未注册时按了问恢复密钥（`ctx.registration.need()`）。
- 「身份未注册」照负责人看过的画布（「身份未注册：提示与恢复」的「设置 › 身份」「头像弹纸」两块）：目录里没有这台设备的身份时，设置里身份一节的名片下面多一行「PLC 注册 · 未注册 ›」，按下问恢复密钥（`ctx.registration.need()`）；「我」的弹纸里本人卡的小字换成「身份未注册」。平时都不显示。状态读内核给的源 `ctx.registration.source`。「PLC 注册」「未注册」是这一行（`pol-identity`）的新句子，配了英文，繁体照脚本生成；「身份未注册」照旧在 `pol-shell`。快照加了这两屏。
- 有意改了样子的地方（快照在同一个提交里改）：二维码是内核的编码；「我」的弹纸是部件库的弹纸（标题「身份」、右上角关闭，宽屏居中）；设置里「高级」下身份号和公钥直接列出，不再点开（负责人：不做点击收缩）；登录弹出页的「交出」是主按钮；断网时要联网的按钮是按不动的样子（和别的按不动的按钮一样半透明），不再是 `net` 的灰底。
- 删掉：手写 DOM 的 `pages.ts`、`dom.ts`、`kit.ts`、`key-flow.ts`、`link-pages.ts`、`recover-page.ts`、`save-card.ts`、`settings-api.ts`，没人用的 `me-name.ts` 和它的句子，它们的测试；`DomPage` 的使用；`identity.css` 里欢迎层和旧弹纸的规则；豁免表里这个包的两行。`v02-ui.d.ts` 只剩旧版取景框和二维码的声明（活动、健康服务台也用）。
- 测试：模型（`person`、`create`、`link`、`recovery`、`keeper`），组件（`pages.test.tsx`），每一屏的快照（`screens.test.tsx`，签名钥的任何写法都不出现在任何一屏上），界面插件经布局的框架（`client.test.tsx`），英文（`words.test.tsx`），经装载器起 `page` profile、连着自己起的主机和目录的组合测试（`compose.test.ts`：新建到桌面、用恢复密钥登录让旧设备的钥匙停用、两台设备扫码连接、断网不建、卸掉这一行）。

## 0.1.3 — 2026-11-21

- 「身份未注册」的纸（负责人 2026-11-20 看过画布后说「请你开始实现」）：目录里没有这台设备的身份、设备自己又补不回来时，叠在页面上问本人要恢复密钥（`client/register.tsx`、`registerer.ts`，登记进 `shell.overlay`）。一句话「PLC 里没有这个身份，你写的内容暂时发不出去。」，一格恢复密钥（带着身份号，密码管理器能照账号填），「重新注册」和「以后」。内核发现时自己弹一次；按了「以后」，这次打开不再自己弹，内核发 `registration/needed`（按了城名旁的「身份未注册」、按了要城答复的按钮）时再弹。不是恢复密钥的字和别的身份的钥匙都说「恢复密钥不匹配」，目录没收下说「无法连接到 PLC。这一步需要联网。」；正在注册时按钮写「正在 PLC 注册…」、不能再按也不能关；注册好，或者身份从别处回到了目录，纸自己收起。设置里的那一行和头像弹纸的小字还没有，等身份各页的重写带上。

## 0.1.2 — 2026-11-21

- 这个源还留着恢复密钥（本人没存到别处）时，内核问就给（`registration/recovery-key`，`wire.ts` 的 `lendRecoveryKey`）：目录丢了这个身份，设备用它自己重新注册。

## 0.1.1 — 2026-11-21

- 没有身份时「需要时才问」（负责人 2026-11-20：「改成需要時才問」）：行 `ui-identity` 的模块换成 `@pol/ui-identity/client`，照 `ui-layout` 的写法先起服务、再登记界面。界面插件挂内核的能力事件 `store/no-identity`：人刚点过或按过键（10 秒内）时，写入因为没有身份被拒之前，先在 `shell.overlay` 打开一张 ui-kit 的弹纸（「欢迎来到本城」「这台设备上还没有身份。」，登录、新建身份），写入等它结束再拒；页面自己写的不问。新建身份、登录去各自的页，关掉、换页、卸掉这一行都结束这一问。弹纸是只拿 props 的组件（`src/client/ask.tsx`），开关是源（`src/client/asker.ts`）。桌面下的手写欢迎卡去掉：`welcome()` 改成 `toUpgrade()`，只剩把旧版留下身份的人带去升级页。测试 `test/ask.test.tsx`，屏幕 `test/screens/ask.html`。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-identity`（授权只有 `garden/name` 一种记录），服务 `ctx.uiIdentity`：本机保管的钥匙（`keys.ts`，原 `apps/web/src/keys.ts`；页面没有 IndexedDB 时放在内存里，和设备的记录库 `auto` 一样，钥匙库归这个服务所有，不是模块级的），页面起来时就装进内核的 `keys`（`Service.init`，在画任何一页之前）；设置里的「身份」一节的外壳一面（`settings-api.ts`）；接着做 V0.2 的升级（`wire.ts`）；有身份以后请浏览器保留本站的存储（`keeper.ts`，原 `shell/installed.ts` 的一半）。
- 从 `apps/web` 原样搬来、这一期不重写的手写 DOM：新建身份和保存恢复密钥、登录（扫码和恢复密钥）、连接新设备（两头）、给别的站点的登录页、桌面下的欢迎、头像下的「我」、提醒保存恢复密钥的卡片（`pages.ts`，原 `main.ts` 的 `create`、`keyPage`、`receive`、`receiveScan`、`recoverPage`、`give`、`linkPage`、`loginPage`、`welcome`、`meSheet`、`saveRemind`，和 `identity/` 的各文件）。各页经 `@pol/ui/dom-page` 登记进 `main`，向 `ctx.layout` 登记自己的地址；城名核对过以后只让这一页重画。登录页的 `message` 监听在离开这一页时撤掉。测试跟着搬。
