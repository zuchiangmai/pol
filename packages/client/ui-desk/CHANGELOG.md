# @pol/ui-desk

这个包自己管版本（semver），和别的包无关。

## 0.1.27 — 2026-11-26

- 收紧 `src/client/index.ts` 入口导出，仅暴露标准插件字段 `name`、`inject`、`apply`。

## 0.1.26 — 2026-11-25

- 首页桌面移除「数据舱」常驻磁贴，统一在「设置」页面展示入口。

## 0.1.25 — 2026-11-25

- 桌面常驻磁贴由「Pod」（`/settings/pod`）更名为「数据舱」（`/settings/vault`，英文 `Vault`）。

## 0.1.24 — 2026-11-25

- 桌面磁贴支持悬停与聚焦预热目标应用（`warmApp`）及点击前触发 `activate`，补齐身份按钮按压触感并同步 `city.button` 无障碍属性屏幕快照。

## 0.1.23 — 2026-11-25

- `tiles.test.ts` 对齐回声（`echo`）向全员开放后的磁贴可见性断言。

## 0.1.22 — 2026-11-25

- 未登录桌面右上角并列提供直达「登录」（`/receive`）与主按钮「注册」（`/new`）入口，一步分流新老用户。

## 0.1.21 — 2026-11-25

- 只给管理者看的应用（listing 写了 `for`）排在其他应用之后：它们要等城读完才出现，出现时不再把别的图标往后挤（决策 0172）。

## 0.1.20 — 2026-11-25

- 未登录桌面右上角入口文案由「登录」更新为兼顾新老用户的「登录 / 注册」。

## 0.1.19 — 2026-11-25

- 桌面新增外壳常驻磁贴「Pod」（`/settings/pod`，图标 `p-seal`），直接进入个人数据舱。

## 0.1.18 — 2026-11-24

- 从 `@layer` 声明中移除已退休的 `v02` 层。

## 0.1.17 — 2026-11-24

- 从 `@pol/views` 引入 `ViewService` 类型。

## 0.1.16 — 2026-11-24

- 从 `@pol/apps` 引入 `AppsService` 与 `AppStatus` 类型。

## 0.1.15 — 2026-11-24

- 语言、词典与权限文案改从 `@pol/locale` 引入；行为不变。

## 0.1.14 — 2026-11-24

- 改从 `@pol/ui-kit/tree` 引入 `TreeView`；行为不变。

## 0.1.13 — 2026-11-24

- 从 `@pol/contract/market` 引入 `isPicture` 与 `forPerson`，不再引用设备内核代码；行为不变。

## 0.1.12 — 2026-11-22

- 界面插件的测试改用新包 `@pol/page-testing` 的 `framed`（原来是 `@pol/ui-layout/testing`），写进 `devDependencies`；只改测试。

## 0.1.11 — 2026-11-22

- 数据树的检查改从契约包 `@pol/contract/view` 取（原来在设备内核），行为不变。

## 0.1.10 — 2026-11-21

- 屏幕对照跟上城的新样子：记录上的「未发送」「正在发送」前面多了城的小路标（`@pol/ui-kit` 的 `Unsent`）；桌面的城名按钮把状态放到城名下面一行。

## 0.1.9 — 2026-11-21

- 这台设备上没有身份时，顶栏末端画「登录」（部件库的 `Button`，和本人的印记一样高），按下请 `ui-identity` 去它的登录页；`ui-identity` 这一行不在时不画（新的源 `canLogin`）。负责人 2026-11-21：「右上角的登录按钮没有了」。以前照手画的桌面，那个位置对没有身份的人什么都不画。访客那一屏的快照多了这个按钮。

## 0.1.8 — 2026-11-21

- 普通图标的应用磁贴（带 `.app`）原来从工坊设计的 `.app` 拿到的盒子（内边距、竖排、间距）写在桌面自己的样式里，那条规则收窄到 `div.app` 以后磁贴不变。

## 0.1.7 — 2026-11-21

- 暂放在这里的保存恢复密钥卡片的样式搬到画它的 `@pol/ui-identity`；桌面给卡片让位的一条留着。

## 0.1.6 — 2026-11-21

- 保存恢复密钥的卡片（`ui-identity` 画，只叠在桌面上）的样式从 `apps/web/src/desk.css` 搬来，放在 `desk.css` 末尾的 `parts` 层里，等 `ui-identity` 重写时搬进它自己的样式；桌面给卡片让位的一条在层外。

## 0.1.5 — 2026-11-21

- 桌面引入 `@pol/ui-kit/kiln.css`：普通图标的应用磁贴带设计的 `.app`，一直拿着它的内边距和排法。

## 0.1.4 — 2026-11-21

- 桌面把按钮还原成素的那条（`:where(#desk) button`）放进 `base` 层，设计的部件（应用磁贴带的 `.app`）照旧压过它。

## 0.1.3 — 2026-11-21

- 删掉等身份重写的过渡代码：打开桌面时替 `ui-identity` 带旧版留下身份的人去升级页的那段（`ui-identity` 自己在桌面上做了），和印记按下时退回 `meSheet(did)` 的两行（`ui-identity` 有了 `openMe`）。桌面对身份只要 `openMe()`。

## 0.1.2 — 2026-11-21

- 桌面照 dsh 式重写（P2，zumind 0160）：界面插件在 `src/client/`（行的模块 `@pol/ui-desk/client`），页面是只拿 props 的组件，登记进 `main`，键照旧 `shell.home`，地址 `/`。数据只以源到组件：标准钩子 `useApps`（装着哪些应用、名字）、`useCity`（本人在城里的身份，给谁用的磁贴等城读到再画）、`useMe`、`useTile`（应用在磁贴上说的话，按应用分开）；这一行自己的两个源在 `src/desk.ts`：各应用的图标、颜色、出没出错、给谁用、有没有磁贴（没变的应用保持同一个对象），和别人发布的应用放进 `home.apps` 的数据树（只在桌面显示、有人登录时画，用 `TreeView` 画；画不了的树写成出了什么错，不拖垮整个桌面）。都只读本机。
- 顶栏中间是 `ui-city` 的组件工厂 `city.button`（`renderFactorySlot("city.button", {})`），桌面不 import 它，它不在时那里什么都不画、本人的印记照样靠右。顶栏末端本人的印记照旧由桌面画（`useMe`），按下请 `ui-identity` 打开关于本人的弹纸（`openMe`，它还没有时用 `meSheet(did)`）；保存恢复密钥的卡片改由 `ui-identity` 自己叠在页面上，桌面不再画。桌面不再调 `ui-city` 的服务，也不再自己把钥匙装进内核。城按钮本身的样子从桌面的样式里删掉（在 `ui-city` 的 `city.css`），桌面只管它在顶栏里的摆法。过渡：V0.2 留下身份的人打开桌面时还由桌面请 `ui-identity` 带去升级页（`toUpgrade`），P2「身份」接手后删。
- 有意改的样子（`test/screens/` 同一提交里改）：每块磁贴加 `type="button"`；印记按钮也加 `type="button"`；城按钮由 `ui-city` 画，它的 `type="button"` 写在最前；不给这个人的磁贴不再画成 `hidden` 的按钮，干脆不画；保存恢复密钥的卡片不在桌面的 HTML 里了（`ui-identity` 叠在页面上）。
- 删掉：手写 DOM 的 `src/index.ts`（`home`、`top`、`tile`、`appTiles`、`addTile`、`slotBox`，`DomPage`、`renderView`、`ctx.ui` 的调用）、`src/marks.ts`、`src/tiles.css`；`apps/web/src/desk.css` 里只有桌面用的规则搬进 `src/client/desk.css`。应用的图标和颜色的换算搬成 `src/mark.ts`（不碰 DOM）。豁免表里桌面的三行删掉。
- 测试：对象层 `test/desk.test.ts`，组件 `test/page.test.tsx`（假的源；一个应用的数变了只有它的磁贴重画），界面插件 `test/client.test.tsx`（布局框架下登记、`useTile`、城按钮、`home.apps`、卸载），每一屏 `test/screens.test.tsx`；组合测试在 `apps/cli/test/desk.test.tsx`。

## 0.1.1 — 2026-11-21

- 没有身份时桌面就是访客的桌面，上面不盖欢迎层；要签东西时由 `ui-identity` 问（负责人 2026-11-20：「改成需要時才問」）。旧版留下身份的人照旧先去升级页（`identity.toUpgrade()`）。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-desk`。从 `apps/web` 原样搬来、这一期不重写的手写 DOM：桌面（`/`，原 `main.ts` 的 `home`、`top`、`tile`、`appTiles`、`addTile`，`home.apps` 的数据树还由 DOM 渲染器画），磁贴上的标记（`marks.ts`、`tiles.ts`、`tiles.css`，原 `shell/desk.ts`、`shell/tiles.ts`）。没有身份时桌面在 `ui-identity` 的欢迎底下。经 `@pol/ui/dom-page` 登记进 `main`；应用装卸改名、应用在磁贴上说的话、本人在城里的身份、城名、语言变了，只让桌面自己重画，停在原来的滚动位置。测试跟着搬。
