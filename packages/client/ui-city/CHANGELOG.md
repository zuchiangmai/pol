# @pol/ui-city

这个包自己管版本（semver），和别的包无关。

## 0.1.35 — 2026-11-27

- `status.test.ts` 改在 happy-dom 里跑，语言用 `pol.langs` 钉成简体中文：没存语言时界面是英文（`@pol/locale` 0.1.70），钉 `navigator.languages` 不再起作用。代码不变。

## 0.1.34 — 2026-11-27

- `useCity` 带上城的副标题：读本机存着的城签过的名片（`readCityTagline`，和名称、简介同一处读），读到以前不给 `tagline`（zumind 0180）。

## 0.1.33 — 2026-11-26

- 页面顶栏右端不再画城徽，也不再能打开城的面板：只有桌面的城名按钮切换城（负责人 2026-11-26「只有首页有切换城邦的需求，其他地方不应该出现这个icon」）。顶栏右端只在有话要说时写状态词（离线、正在连接…、正在发送 2 项、身份未注册），只有「身份未注册」可以按，按了要恢复密钥；别的城有新动静的点只在桌面的城名按钮上。
- 城的面板里，本城那一行只写城名，不再写城的简介（负责人 2026-11-26「这里不应该出现这么长的文字」）；简介仍在大使馆「城的资料」和搜索结果里。

## 0.1.32 — 2026-11-26

- 顶栏 `city.bar` 多一个可选的 `actions`，交给部件库 `PageBar` 的 `actions`：页面最常做的事画在右边、城的标记之前；开头是应用切换的那一种顶栏也画在同一处（`BarActions`），城的标记紧跟在它们后面。档案馆首页把「〈城名〉 | 我的」和「添加素材」放在这里。

## 0.1.31 — 2026-11-26

- 清理「城」门户弹纸对 `.grow`、`.chip`、`.btn`、`.link` 遗留类名的依赖，改用 `.city-*` 自包含样式。

## 0.1.30 — 2026-11-25

- 顶栏应用切换器移除独立的「数据舱」入口，归入「设置」名下。

## 0.1.29 — 2026-11-25

- 顶栏应用切换器入口由 `Pod`（`/settings/pod`）更名为「数据舱」（`/settings/vault`，英文 `Vault`）。

## 0.1.28 — 2026-11-25

- 左上角应用切换器 `CitySwitcher` 改用 `@pol/ui-kit/popover` 挂载至 `body > .ui-portals`，彻底脱离侧栏 `overflow: hidden` 裁切与毛玻璃顶栏 `backdrop-filter` 包含块限制；支持点击当前页即收起、`aria-current="page"`、悬停/聚焦预热目标应用；桌面 `CityButton` 同步 `aria-expanded` 与箭头翻转，城抽屉当前城改为可点击关闭按钮、空输入点「前往」自动聚焦搜索框；新增 `bootCity` 本地缓存优先零等待启动。

## 0.1.27 — 2026-11-25

- 顶栏工厂 `city.bar` 新增 `goBack` 属性：分步流程与子页面（登录、扫码、恢复密钥、按需打开应用等）画回 `PageBar` 的返回箭头而非应用切换器，城的标记仍在尾部；传入函数时按页内上一步返回。修复登录 / 扫码等页面没有返回按钮的问题，补 `bar-back` 屏幕快照。

## 0.1.26 — 2026-11-25

- 城的弹纸在未登录访客态新增「登录 / 注册」主按钮直达身份引导；在需协调者人工审核的城邦（`admit: "manual"`）申请加入时支持填写选填自我介绍并随申请一并签发。

## 0.1.25 — 2026-11-25

- 抽出独立的 `city.switcher` 组件工厂（支持 `compact` 紧凑态并解除样式对 `.v2bar` 的依赖），供自绘顶栏应用直接复用全站统一的灵动应用切换器。

## 0.1.24 — 2026-11-25

- 顶栏应用切换器新增 `Pod`（`/settings/pod`）入口，并将 `Escape` 键盘事件移至触发按钮与 `menu` 容器以通过无障碍与格式门禁。

## 0.1.23 — 2026-11-25

- 重做全站顶栏 `city.bar` 左侧入口：将原 `<` 返回按钮替换为「灵动应用切换器」胶囊（应用图标 + 页面名 + 下拉箭头），点击展开浮层，支持一键「回到本城桌面」及在 2 列网格中直接切换至已装可见应用、护照与设置。

## 0.1.22 — 2026-11-24

- 将 `ui-city` 的城职务链监听从 `allUnit` 替换为纯增量折叠单元 `cityRolesUnit`（`src/unit.ts`），直接产出 `CityFold` 状态并补充 `checkUnit` 顺序无关单测。

## 0.1.21 — 2026-11-24

- 从 `@layer` 声明中移除已退休的 `v02` 层。

## 0.1.20 — 2026-11-24

- 移除未使用的私有字段 `m`，消除 Biome 警告。

## 0.1.19 — 2026-11-24

- 治理角色变化监听改走 `ctx.projections.register`，移除直接 `store/changed` 监听。

## 0.1.18 — 2026-11-24

- 改从 `@pol/places` 引入 `Place`/`PlacesService` 类型；行为不变。

## 0.1.17 — 2026-11-24

- 语言、词典与权限文案改从 `@pol/locale` 引入；行为不变。

## 0.1.16 — 2026-11-24

- `clockOf` 改由 `@pol/ui/helpers` 提供并原样转出；行为不变。

## 0.1.15 — 2026-11-24

- 从 `@pol/contract/city` 和 `@pol/contract/market` 引入城的名片、读法与 `isPicture`，不再引用设备内核代码；行为不变。

## 0.1.14 — 2026-11-22

- 顶栏、那条线、城名按钮这三个工厂的类型由自己加进 `@pol/ui` 的 `ShellFactories`；顶栏判断是不是从外壳的页来的，直接读 `usePanelInfo` 的 `from`，不再引布局插件的 `cameFrom`。行为不变。

## 0.1.13 — 2026-11-22

- `package.json` 列出代码里用到、原来没写的包：`@pol/ui-kit`。只是补写，装的东西不变（都由别的包带着装上）。

## 0.1.12 — 2026-11-21

- 城的那条线在排成一列的页面里（设置的框）也一直一样高：页面比框高时它不再被压扁成 10px，内容不跳。

## 0.1.11 — 2026-11-21

- 页面打开时几个集合先后第一次读，每一个都是一次「第一次读」，线原来会「同步中」和变绿轮着来。现在一次读完后过两秒半还没有新的才算读完：「同步中」一直说到都读完，变绿只一次。

## 0.1.10 — 2026-11-21

- 城的状态照新的设计稿（Fable 5.2 画，`zumind` 记）重画：顶栏下那条线是本机到城的一条路，一直在、一直一样高，说什么都不推动内容；城徽固定在顶栏右端，状态词在它左边；有记录在送是一粒带尾迹的像素走向城，送到时路亮到城、城徽一圈涟漪（新的 `sent`）；第一次读从城那头铺过来并报进度（`progress`，读屏是进度条），读完三圈涟漪；离线是静止的虚线、城徽变灰，离线时写的记录在本机这头停成小点（`parked`）；身份未注册时路通着、记录停在本机这头（新的 `wait`）；暗色下路上的光是灯火色。桌面的城名按钮把状态放到城名下面一行（带小路标），不再挤城名。记录上的「未发送」「正在发送」前面加小路标，「正在发送」晚 0.4 秒出现。减少动效时不动也读得懂。

## 0.1.9 — 2026-11-21

- 连接时断时续时，城的标记、顶栏下的线、城的面板和 `<html data-link>` 不再跟着每一次变化改口（`src/steady.ts`）：断了持续一秒半才说「离线」；连回来先说「正在连接…」（线是朝城走的虚线，新的 `seek`），连上持续三秒才算回来，中途又断就回到「离线」。`CityMark` 多一项 `link`（照这个说法），`data-link` 由它写。

## 0.1.8 — 2026-11-21

- 新增 `@pol/ui-city/start`：页面启动时定本城（主机说的、这台设备上次见过的、构建写的，三样都没有就隔一会儿再问），给 `apps/web` 的 `main.ts` 用；不再退到写死的开发用城。

## 0.1.7 — 2026-11-21

- 一条记录等着什么（`.unsent`、`.unkept`）和还标 `net` 的按钮，照 `<html data-link>`、`data-held`（这个包管）怎么说，从 `apps/web/src/city.css` 搬进 `src/client/city.css` 开头的 `parts` 层；画它们的是部件库的 `Unsent`、日志、签名记录、数据树、`ui-identity` 和升级页。

## 0.1.6 — 2026-11-21

- `city.css` 里说顶栏的样子在哪的注释改指 `@pol/ui-kit/page-bar.css`。

## 0.1.5 — 2026-11-21

- 城的面板里的按钮和标签是设计的 `.btn`、`.chip`：界面引入 `@pol/ui-kit/kiln.css`。

## 0.1.4 — 2026-11-21

- 删掉过渡代码：`src/chrome.ts`（`h`、`sprite`、`sigilOf`、`markOf`、`colorInto`、`statusOf`、`pageOf`）和出口 `./chrome`，服务上的 `status`、`page`、`label`、`shown`、`about`、`waits`，事件 `ui-city/standing`，豁免表里它的两行，快照 `page`。桌面、身份、便条都已改画 `city.button`、`city.bar`、`city.line`，没有包再用它们。这个提交要在 `feat/ui-identity` 合进 main 以后合。
- 城签的名字读到以后，看别的城时也马上换上（原来只有本站的城会，别的城要等下一次变化）。

## 0.1.3 — 2026-11-21

- 照 dsh 式重写（P2「城的面板和状态」）。对象层：模型 `src/state.ts` 把 `sync/status`、`link/state`、`ctx.places`、本人在城里的身份、搜城、入城申请折成两个源（`mark`：城名旁的字、顶栏下那条线、参观或待准入；`sheet`：城的面板）和面板的动作（去一座城、移除、按名字或网址找、前往、申请加入）；快照没变就不通知，没变的部分保持同一个引用（`sync/status` 每秒来很多次）。类型在 `src/model.ts`，只装类型，`@pol/ui` 的类型检查也读它。`status.ts` 只剩纯函数（`wordOf`、`clockOf`、`noteOf`、`lineOf`）。
- 界面（`src/client/`，只拿 props 的 `.tsx`）：城的面板是部件库的 `Sheet`，登记在 `shell.overlay`，打了一半的搜索词在登记时声明的 `store` 里；三个 dsh 的 Component Factory 给别的页画：`city.bar`（页面顶栏：部件库的 `PageBar` 和 `Picture`，尾上的位置放城的标记；应用自己的标记 `BarImage` 是这里的）、`city.line`（顶栏下那条线）、`city.button`（桌面的城名按钮），页面用 `renderFactorySlot` 画，不 import 这个包。样式随界面搬进 `src/client/city.css`（顶栏本身的样子照旧在 `apps/web/src/desk.css`，这里只有它在外壳那一栏里贴边的一条；桌面城名按钮 `.city-btn` 的样子在这里）。
- 「申请加入」读 `useLink`：离线时不能按，字后面写「 · 要联网」。全局的点击拦截删了；`<html data-link>`、`data-held` 还由这一行写，留给还没迁的 `Unsent` 和类名 `net`（`apps/web/src/city.css`：离线时 `pointer-events: none`）。
- 0.1.2 的「身份未注册时问恢复密钥」照旧：按城名旁的「身份未注册」（只按那几个字，按钮别处照旧开面板）、按面板里那一行（现在是一个按钮）、按「申请加入」，都改成请内核去问本人（模型的 `need`，先收起面板）。还没迁的、带类名 `net` 的按钮（`ui-identity` 的）这时不再改成问，只在离线时按不动；它们重写时自己读 `useLink` 和 `ctx.registration`。
- 有意改了样子的：按钮都写了 `type="button"`；城的面板换成部件库的 `Sheet`（没有拖柄，标题「城」，按钮排在下面，申请失败的话用 `Sheet` 的错误行）；别的城有新动静的点改成读屏念一段看不见的字（原来是 `aria-label`）；每次前往先清掉上一次的错。没有城列表的那种面板（生产里不会出现）删了。
- 删掉：`mountCityStatus` 和它画的 `<dialog>`、`DomPage` 的使用、`chrome.ts` 的 `barOf`、`dotOf`、`appDotOf`，服务的 `bar`、`dot`、`appDot`、`status.refresh`，`cities.ts` 的 `rememberCity`、`forgetCity`、`switchTo`；测试 `status-quiet.test.ts` 并进 `client.test.tsx`、`state.test.ts`。
- 过渡留下的：`src/chrome.ts`（`h`、`sprite`、`sigilOf` 等和服务的 `page`、`status`、`label`、`shown`、`about`、`waits`，事件 `ui-city/standing`、`ui-city/named`）只给还手写的 `ui-desk`、`ui-identity`、`ui-notes`，它们重写完一起删。

## 0.1.2 — 2026-11-21

- 只有本人能把身份注册回来时（`<html data-held="unregistered">`），按城名旁的「身份未注册」、按城的面板里那一行、按要城答复的按钮（`.net`，如「申请加入」），都不做原来的事，改成请内核去问本人（`ctx.registration.need()`）；城的面板先收起。写在原有的点击拦截里，没有加手写 DOM；城的面板那一行这时多一个类 `held`。

## 0.1.1 — 2026-11-21

- 城名旁的字认得「身份不在目录里」（`ctx.sync.status()` 的 `held`）：要本人给恢复密钥时说「身份未注册」（红色，`tone: "bad"`），不再说「正在发送 N 项」，因为那时什么都不送；设备自己在重新注册时，超过一秒半说「正在 PLC 注册」。城的面板那一行说「身份未注册 · N 项未发送」。顶栏下那条线这时不往城的方向走。`<html>` 上多了 `data-held`，记录上的标记照它显示「未发送」。离线时照旧只说「离线」。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-city`，照 dsh 的 `ui-session` 的分工、pol 自己的实现：把这一页显示的城装成 dsh 的会话作用域（`installScope("session", …)`），键是城的 DID，没有城时不绑定；会话作用域里的位置拿到 `cityId`。根上的 `useCity` 由它提供（原来在 `@pol/ui` 的标准钩子里），名字是外壳显示的城名（主机的话，核过城自己签的名片以后换成签的）。服务 `ctx.uiCity`。
- 从 `apps/web` 原样搬来、这一期不重写的手写 DOM：城的状态词、状态行和城的面板（`status.ts`，原 `city-status.ts`；面板经 `@pol/ui/dom-page` 放进 `shell.overlay`，不再自己挂到 `body`），城的列表（`cities.ts`，原 `shell/cities.ts`），外壳的顶栏、页面框、应用的标记（`chrome.ts`，原 `main.ts` 的 `bar`、`v2page`、`dotOf`、`sprite`、`sigilOf`、`markOf`），本人在这座城的身份和职务的重读、城签的名字和说明的核对、别的城的站点带来的城、旧页面记下的城（原 `main.ts`）。有变化时发 `ui-city/standing`、`ui-city/named`，只让在意的页自己重画。测试跟着搬（`status.test.ts`、`status-quiet.test.ts`、`cities.test.ts`）。
