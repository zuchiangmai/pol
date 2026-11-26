# @pol/ui-layout

这个包自己管版本（semver），和别的包无关。

## 0.1.33 — 2026-11-27

- 首页（路径 `/`）的标签页标题在城有副标题时是「名称 · 副标题」（`homeTitle`，zumind 0180），别的页面仍是「页面名 · 城名」。副标题取 `useCity` 的；本机还不知道时取页面头部带来的 `<meta name="pol:tagline">`（主机填的，只在显示本站的城、头部填过时读）。`FrameFace.siteName` 换成 `site`（名称和副标题）。

## 0.1.32 — 2026-11-26

- 外城深链本地优先零等待（`shownCity`）：本地 `pol.places` 已存有目标外城 `host` 时（不论按 DID 还是按句柄打开）立即在 0 ms 内返回，不再在弱网或断网下阻塞最多 4 秒等待目录查询；目录刷新改为后台异步执行，仅在外城主机域名真正迁移时先更新本地存储再触发 `onMoved`。

## 0.1.31 — 2026-11-26

- 版面还不知道城名时，标签页标题用页面头部带来的城名（`og:site_name`，主机按名片填的，`@pol/city-head`，zumind 0173），没有才用「本城」：首页是城名，别的页面是「页面名 · 城名」。读页面的事在 `client/index.ts`，经 `FrameFace.siteName` 交给框架；页面在前缀下显示别的城时不用这个名字（站点的头部是本站城的）。

## 0.1.30 — 2026-11-25

- 外壳 `.home` 返回按钮补齐按压缩放触感与 `prefers-reduced-motion: reduce` 降级。

## 0.1.29 — 2026-11-25

- 修复：`addressOf` 遇到随 pol 来的应用（`/health/more` 这类）而名册里还没有它（没装，或页面刚开、名册还没读到）时，地址原样保留，交给按需打开；不再落到 `/workshop`。之前这会让工坊记下「为健康而来」，名册一到又跳回健康。

## 0.1.28 — 2026-11-25

- 路由单测对齐已发布的工坊应用 `"podcast"`（`/podcast` 按需直开）。

## 0.1.27 — 2026-11-25

- `LayoutService` 新增城内短名清单注册口 `knownListings`，支持本城工坊唯一同名应用在未安装时走 `workshop.opening` 原地按需直开。

## 0.1.26 — 2026-11-25

- `addresses.ts` 转出 `SHIPPED_APPS`，补充 `/spaces` 与 `/post` 未安装直达路由单测。

## 0.1.25 — 2026-11-25

- 未安装应用的深度链接（`missing.kind === "app"`，含短名与 `/app/<ID>/子路径`）优先交由 `OPENING_PAGE`（`workshop.opening`）原地按需打开，无工坊时回退到 `MISSING_PAGE`；首屏落在按需打开中的深度链接时推迟 `data-pol-ready` 直至目标应用渲染或打开流程落定（`openingSettled`）。

## 0.1.24 — 2026-11-24

- 将 `#toast` 样式迁入 `shell.css`，移除 `Toast` 外层的 `.v02` 类名并精简 `@layer` 声明。

## 0.1.23 — 2026-11-24

- 第一页画出来时的性能标记从 `sibian:desk` 改为 `pol:desk`（zumind 0170）。

## 0.1.22 — 2026-11-24

- `shownCity` 支持传入当前账户的 `placesKey`，按账户读取多城离线缓存。

## 0.1.21 — 2026-11-24

- 移除 `toast.tsx` 中失效的 biome-ignore 注释。

## 0.1.20 — 2026-11-24

- `base.css` 里的 `max-width: 40rem; margin: 0 auto` 收回到外壳根部的 `#app`，不再盖到设置、大使馆、策展、录制这些自己画 `<main>` 的多栏应用上（原来把它们右半边挤成 640px 居中一竖条）。

## 0.1.19 — 2026-11-24

- 从 `@pol/apps` 引入 `AppsService` 类型。

## 0.1.18 — 2026-11-24

- 语言、词典与权限文案改从 `@pol/locale` 引入；行为不变。

## 0.1.17 — 2026-11-24

- 路由、地址与返回纯函数改从 `@pol/contract/routes` 与 `@pol/ui/helpers` 转出；行为不变。

## 0.1.16 — 2026-11-24

- 从 `@pol/contract/market` 和 `@pol/contract/places` 引入 `RESERVED_NAMES` 与多城路径函数，不再引用设备内核代码；行为不变。

## 0.1.15 — 2026-11-22

- `usePanelInfo` 的类型由自己加进 `@pol/ui` 的 `ShellKit`；给测试搭页面的框架（原来的 `@pol/ui-layout/testing`）搬到新包 `@pol/page-testing`，布局插件不再引用城的插件，`package.json` 也不再列它。行为不变。

## 0.1.14 — 2026-11-22

- `package.json` 列出代码里用到、原来没写的包：`@pol/ui-kit`。只是补写，装的东西不变（都由别的包带着装上）。

## 0.1.13 — 2026-11-21

- 新出口 `decodedRest`（`@pol/ui-layout/routes`）：页把地址后面那一截交给自己的条目当 `sub` 时，每一段先解码，解不了的照原样。设置、日志用它。

## 0.1.12 — 2026-11-21

- 有几页的前缀都对得上一个地址时，最长的前缀答它，和这几页登记的先后无关（`routes.ts` 的 `longestPrefix`，`pageFor` 和 `ctx.layout` 找页都用它）。原来是谁先登记谁答：`/settings/` 先登记，`/settings/log/` 就永远轮不到。为设置、日志这些页改由各自的插件登记做准备。

## 0.1.11 — 2026-11-21

- 「园地」改名为「花园」（负责人 2026-11-21：「园地应用，改名为：花园」）：界面上的字、说明和注释都改了。

## 0.1.10 — 2026-11-21

- 每个按钮先是素的（没有浏览器默认的边框、内边距和底色），对所有页面都生效（`base.css`，层 `base`）；V0.2 的文字样按钮 `button.link`（城的蓝、加粗、悬停下划线，`.danger` 用危险色）放进 `shell.css`。原来这两样只在 V0.2 的盒子 `.v02` 里有，重写后搬出 `.v02` 的页面上的按钮露出了浏览器的凸边灰底（走查 M1：各应用的返回桌面、活动的页签和取消报名、布告栏的张贴和撤回、水钟的导出、签名记录的类型筛选等）。
- `base.css` 里写明 `main` 为什么不收进 `#app`：策展、大使馆这些自己画 `<main>` 的应用也拿着它的宽度。
- 外壳给每一页的样式搬进 `src/client/shell.css`（层叠层 `parts`，框架引入）：宽页的宽度、读屏用的隐藏字、铺满窗口的应用的框 `.frame` 和回桌面的钮 `.home`、内核的确认框、`.muted`、`.mono`、`.row`、`.ok`、`.bad`。原来在 `apps/web` 的 `style.css`。
- 框架引入 `@pol/ui-kit/kiln.css`：内核的确认框（`packages/device` 的 `confirm.ts`）的按钮是设计的 `.btn`。
- 页面的底样式搬进这个包：`src/client/base.css`（给普通元素的默认样子：工坊设计的 `*`、`body`、`p`、标题、按钮、`svg`，外壳的 `body`、`main`、`h1`、`h2`、`p`、无类的按钮和 `.quiet`、`button:disabled`、输入框，和触屏上输入框字不小于 16px），在层叠层 `base` 里，由框架（`frame.tsx`）引入。它们不收进作用域：弹层和内核的确认框开在 `<body>` 上、框架之外，也要用。原来在 `apps/web` 的 `kiln.css`、`style.css`。

## 0.1.5 — 2026-11-21

- 删掉 `later`、`late`：自己晚画的页（手写 DOM 的外壳页，经已删的 `DomPage` 挂）都没了，框架在 React 提交以后就算这一页画好。

## 0.1.4 — 2026-11-21

- V0.2 应用的旧地址表 `V02_APPS` 去掉黑客松（`hack`）：负责人 2026-11-21 定黑客松不做了（zumind 0167），`/hack/…` 现在答「找不到这一页」（`none`）。
- `V02_APPS` 也去掉助手（`aide`）：`/aide` 答「找不到这一页」。
- `V02_APPS` 也去掉播客（`podcast`）：`/podcast/…` 答「找不到这一页」。

## 0.1.3 — 2026-11-21

- 测试注释改指工坊自己的地址文件。

## 0.1.2 — 2026-11-21

- V0.2 应用的旧地址表 `V02_APPS` 去掉睡眠（`sleep`）：负责人 2026-11-21 定睡眠不做了（zumind 0167），`/sleep/…` 现在答「找不到这一页」（`none`），不再是「未安装，去工坊」。
- `V02_APPS` 也去掉友人（`friends`）：`/friends` 答「找不到这一页」。

## 0.1.1 — 2026-11-20

- 行的模块换成 `@pol/ui-layout/client`，照 dsh 的 `ui-layout` 的浏览器一半：提供 `ctx.layout`，并且只有它往 `root` 登记框架（`client/frame.tsx`，dsh 的 `AppFrame`），声明 `main`（按键分派的页）和 `shell.overlay`（叠在上面的一列）；提示条是 `shell.overlay` 里的一项（`said.ts`、`client/toast.tsx`，从 `@pol/ui` 搬来），`toast` 和 `go`、`usePanelInfo` 一起放在根上（P1b）。
- 框架画 `main` 里这个地址的那一项：`entriesAt` 给出候选（装着的应用、它的数据树 `shell.app`，登记的页用 `PageSpec.draws` 说由哪一项画、给什么 `sub`），最后是 `shell.missing`。换页以后、页画好了（React 的页提交就算，手写的页自己说：`later`、`landed`、源 `landing`）才恢复滚动位置、移焦点、朗读页面名；标签页标题、朗读、焦点在页旁边的一个组件里，它们变了页面不重画。第一页画好时给 `<html>` 打 `data-pol-ready`。`history.scrollRestoration` 和 `data-home` 也在这里接。
- `PanelInfo`、`Missing` 放进不依赖别的的 `panel.ts`（出口 `./panel`），给 `@pol/ui` 的类型用。新出口 `./testing`：`framed(root)` 在测试的根上起框架和城、挂上渲染器，`open(键, sub)` 换到那一项画的页。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-layout` 的对象层，照 dsh 的 `ui-layout` 的名字和分工、pol 自己的实现：服务 `ctx.layout`。源 `panelInfo`（现在在哪：去掉城的前缀的路径、查询、`#`、对到的页的键和后面那一截、从哪里打开、第几次换页、回到哪里的滚动位置），两次变化之间是同一个引用，经 `ctx.slots.provideRoot` 成为根上的 `usePanelInfo` 和动作 `go`；`go(地址, { replace })`、`back()`；`history.state` 记 `{ from, y }`；同源链接的拦截和 `popstate`。页面用 `page()` 登记地址（登记它的插件卸了就没了），一个地址对到哪一页由它答；保留名是 `RESERVED_NAMES` 加登记的页占的第一段。旧地址的纯函数从 `apps/web` 原样搬来（`routes.ts`、`addresses.ts`、`back.ts`、`place.ts`，测试跟着搬），`appBase`、`appAt`、`leadOf` 多一个可选的保留名参数；`UiService` 的 V0.2 地址换算搬来成 `oldPath`、`addressOf`。这一期不画东西、不占 `root`。
