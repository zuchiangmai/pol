# @pol/ui：写一个 dsh 式的应用

设备页面的 React 层（zumind 0144、0160）。界面照 DeepSeek Harness（dsh）写：一棵 React 树管整页，每一块界面是登记在 dsh 插槽里、只拿 props 的组件，数据只以「源」到达组件。dsh 有现成做法的照它的，dsh 没有的才写 pol 自己的，并在代码旁写明 dsh 为什么没有。

这份说明给写一个应用、或把一个旧应用迁成这种写法的人看。完整插件架构与门禁总览见 [docs/插件开发指南.md](../../docs/插件开发指南.md)，界面规矩在 [docs/前端质量标准.md](../../docs/前端质量标准.md)，`npm run check:ui` 与 `npm run check:explicit` 按它们扫代码。两个样板照着抄：

- **布告栏** `market/bulletin/`：纯投影单元 `bulletinUnit` + `derive` + `ctx.slots.register` 的标准样板（记录、表单、没送到的标记）。
- **水钟** `market/clock/`：浏览器能力放在界面插件的 `apply` 里，弹纸用部件库的 `Sheet`。

下面每一步都写了在样板里对应的文件。

## 一个应用的包长什么样

一个应用一个包，两面：对象层在 `src/`，界面在 `src/client/`。照 dsh 的包的形状（它的 `./client` 出口）。

```
market/<应用>/
  package.json        清单（pol 字段）；exports 有 "." 和 "./client"
  src/
    index.ts          对象层：在隔间里跑，读写记录，ctx.views.show("<应用>", 模型)
    model.ts          两面共用的类型：模型、快照；Context 上的 "model.<应用>"
    board.ts          模型本身：源和动作（水钟是 log.ts）
    client/
      index.ts        界面插件：只导出 inject、apply
      page.tsx        只拿 props 的组件
      <应用>.css       这个应用自己的样式，由 page.tsx import（不进层叠层）
  test/
```

| 哪一面 | 跑在哪 | 能做什么 | 样板 |
|---|---|---|---|
| 对象层 `src/` | 纯 dsh 共享平台模块并经门面拿 `ctx`（0193） | 读写记录、存本机数据、调城的服务；没有 DOM、网络、时钟 | `market/bulletin/src/index.ts`、`board.ts` |
| 共用的类型 `src/model.ts` | 只是类型（和一两个两面都要的常数） | 两面只靠它；不互相引用代码 | `market/bulletin/src/model.ts` |
| 界面插件 `src/client/` | 页面里，受信的代码，随 pol 发布 | 登记组件、接浏览器的能力 | `market/bulletin/src/client/index.ts`、`market/clock/src/client/index.ts` |

- `npm run build:market` 只打 `src/index.ts`：界面那一面不进应用包，进了就报错（`scripts/build-market.ts`）。
- 目录 `index.json` 的 `fills` 由 `build:market` 从 `src/client/index.ts` 的 `ctx.slots.register({ name })` 读出：名字写成字面量、不带插值的模板字符串，或 `for (const [name, …] of 表)` 里表中的字面量；读不出名字就报错，注释和别的元组不算。打开一个应用时，名册顺带挂上填它地方的已装应用（`packages/apps/src/index.ts` 的 `activate`）。
- 界面插件随页面发布：在 `packages/bundle-page/src/modules.ts` 加一行 `"@pol-market/<应用>/client": () => import("@pol-market/<应用>/client")`。
- 界面插件的行不用写：名册装上一个发布者是 `pol` 的应用时，在它的行旁边加一行 `app-<ID>-ui`，名字是 `@pol-market/<应用>/client`，行上写 `inject: ["model.<应用>"]`（`packages/apps/src/index.ts`）。应用起来、交出模型，这一行才起来；应用卸了，模型没了，它自己停，登记跟着撤。没装的应用不加这一行，它的界面代码也不下载。（装载器先导入行的模块、再等行上的 `inject`，`vendor/cordis-loader` 的 `entry.ts`；所以不把每个应用的界面行都放进组合包。）
- 发布者不是 `pol` 的应用不能交模型：门在 `show` 里拒绝（`packages/views/src/index.ts`）。别人发布的应用照旧交数据树（`ctx.views.register("app.page", …)`），由外壳 `ui-tree` 画。

## 模型怎么写

模型交给界面的只有两样：**源**和**动作**（`@pol/app-kit` 的 `Model`）。

```ts
// market/bulletin/src/model.ts
export interface BulletinModel {
  readonly sources: { readonly board: Source<Board> };
  post(text: string): Promise<boolean>;
  takeDown(id: string): Promise<boolean>;
}
```

- **源与投影**：记录切片通过纯折叠单元 `Unit<S, V>` 登记到 `ctx.projections.register(unit)`（见 `market/bulletin/src/units.ts`），再经 `derive([slice, slice.status, ctx.city.source, ...], compute)` 派生视图源；简单局部状态用 `@pol/app-kit/source` 的 `cell(初值)`。不要在领域代码里订阅 `ctx.store.watch` 或自己手写重入重读循环（`npm run check:explicit` 会拦截）。
- **快照里没变的部分保持同一个引用**，组件用选择器取，没变就不重画。布告栏用 `kept(旧, 新)` 逐部分比，全没变就保持原引用（`market/bulletin/src/board.ts`）。
- **顺序无关性**：所有 `Unit` 必须按 `(at, cid)` 确定性折叠（`latest()`），并用 `@pol/app-kit/projection` 的 `checkUnit(unit, records, unrelated)` 测顺序无关与忽略无关记录。
- **重读只读本机**：应用启动时可调用一次 `ctx.city.refresh()` 拉治理链，之后状态随 `ctx.city.source` 与 `ctx.projections` 自动刷新，不再向主机发请求；和主机对齐是同步服务的事。
- **动作**是异步函数。做不了就抛错，句子用中文原文（`refusal(…)` 或 `new Error("仅协调者可张贴告示")`），由界面插件包一层翻译（`withSaid`）。
- **本地优先**：断网时照样能写，记录先存本机，没送到的带 `pending`，界面标「未发送」。不要因为断网就拒绝写。
- **磁贴**上的数和点由模型的 `tile` 源给（`{ waiting, label, unread }`），没有就不写；React 层把它做成根上按应用名的钩子 `useTile`，桌面的磁贴读它。
- 交出去：`ctx.views.show("<应用>", 模型)`。门在应用自己的纤程上把它提供成 Cordis 服务 `model.<应用>`（和城的服务 `svc.<名>` 同样的起名），应用卸了就没了。
- 界面插件拿到的 `model.<应用>` 一定是新形状的：门只把有 `sources` 的模型提供成服务（`@pol/app-kit` 的 `isModel`），应用的旧包交的旧 `api` 不提供，界面插件就等着，页面先画静默骨架（`<PageSkeleton>`），名册跟到新包以后自己换成新界面。逻辑和界面分开发布，改模型的形状时旧界面、旧包会和新的一方短暂并存：新加的字段要能缺省。

## 界面插件怎么写

界面插件是普通的 Cordis 插件，照 dsh 的写法：`./client` 出口只导出 `inject` 和 `apply`（命名导出，不加默认导出）。

```ts
// market/bulletin/src/client/index.ts
export const inject = ["slots", "model.bulletin"];

export function apply(ctx: Context): void {
  const model = ctx["model.bulletin"];
  const actions = withSaid({ post: model.post, takeDown: model.takeDown }, "bulletin");
  const face = (): BulletinFace => ({ hooks: model.sources, post: actions.post, takeDown: actions.takeDown });
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "bulletin", locale: "bulletin", inject: face }, BulletinPage),
  );
}
```

- 登记进 `main`，键是应用的短名（dsh 的 `ui-layout` 的主区，按键分派）。外壳自己的页的键是 `shell.<名>`；短名里没有点（`SHORT_NAME`），所以两种不会撞。叠在上面的东西登记进 `shell.overlay`。不往 `root` 登记：`root` 是布局插件 `ui-layout` 的，它的框架画 `main` 里这个地址的那一项。
- `inject()` 返回的对象里，`hooks` 下的每个源变成组件的钩子 `use<名字>(选择器)`，其他成员原样给组件。
- **浏览器能力放在 `apply` 里**（dsh 的「界面适配器」那一层）：`fetch`、`localStorage`、`navigator.connection`、`performance`、下载文件、剪贴板、相机和麦克风。做成源和动作交给组件。水钟的测网络、记这一次打开、导出、复制都在这里（`market/clock/src/client/index.ts`），组件只调 `probe()`、`exportJson()`。
- 应用自己的位置（留给别的应用填的）在登记时的 `children` 里声明，名字 `<应用>.<位置>`，类型写进 `src/model.ts`（`SlotMap` 的声明合并）。声明了就得画，不画编译不过。

## 组件能拿到哪些 props

组件是只拿 props 的函数组件，`.tsx`，过仓库根的严格设置。props 的类型不手写，用 `@pol/ui` 的 `MainProps<登记的 inject 返回的类型, "<域>">`（dsh 的 `ComposedProps`）：

| 哪一份 | 有什么 | 谁给 |
|---|---|---|
| 标准钩子和动作 | `useMe`（本机的人）、`useCity`（这座城）、`useApps`（装着的应用，名字已按本人的语言）、`useLink`（到主机的路）；按键的 `useName(did)`、`useFile(cid, 媒体类型)`、`useTile(应用名)`（这个应用在桌面磁贴上说的话）；动作 `go(地址)`、`toast(句子, 坏消息?)` | React 层经 `ctx.slots.provideRoot`（`packages/ui/src/standard.ts`），每个组件都有 |
| 位置的主人给的 | `sub`：地址里应用后面那一截 | 根 |
| 自己的源和动作 | `useBoard(选择器)`；`post`、`takeDown` | 登记时的 `inject` |
| 文字 | `t` | 登记时的 `locale` |
| 界面状态 | `useStore`、`actions` | 登记时的 `store`（要的才写；在 `apply` 里用 `@pol/ui/helpers` 的 `defineStore` 声明，不放在模块级；样板 `packages/client/ui-notes/src/draft.ts`、`packages/app-push/src/client/draft.ts`） |
| 画子位置 | `renderSlot` | 登记时的 `children`（声明了的才有） |

- 钩子按要读的东西分：一条记录变了，只有读它的组件重画。不要在组件里 `useEffect` 订阅、`watch`、`onBatch`，也不要用 `useSyncExternalStore`（只在 `@pol/ui` 里）。
- 组件里不出现 `ctx`、服务对象、`os`；不查页面（要一个节点用 `ref`）；不拼 HTML。
- 子组件照样只拿 props：父组件把钩子、动作、`t` 往下传（`market/bulletin/src/client/page.tsx` 的 `BoardPart`、`Note`）。
- 外壳的顶栏和城的状态：`renderFactorySlot("city.bar", { title, picture: { art } })`（返回、页的图和名字，末尾是城的标记，按它开城的面板）、`renderFactorySlot("city.line", {})`（顶栏下那条线：同步中、离线和「更新于…」）、`renderFactorySlot("city.button", {})`（桌面的城名按钮）。它们是 `ui-city` 装的 dsh Component Factory（类型在 `src/dsh.ts` 的 `SlotFactoryMap`），页面不用 import 它，也不用拿城的钩子；`ui-city` 不在时画 `fallback`。
- 返回桌面的按钮：`<button type="button" className="home" data-home aria-label={t("返回桌面")}><Chevron /></button>`（`Chevron` 从 `@pol/ui-kit/chevron`），根接住 `data-home`。页面里的同源链接（`<a href="/events/abc">`，旧地址也行）由根接住换页；要在代码里换页用 `go(地址)`。

## 别的应用的位置：活动的 `events.*`

活动给别的应用留了一组列表位置（`market/events/src/model.ts` 的 `EventsPlaces`，登记在 `market/events/src/client/index.ts` 的 `PLACES`）。填的应用在自己的 `src/client/index.ts` 里 `ctx.slots.register({ name: "events.strip", … }, 组件)`，组件从 props 的 `owner` 拿到下面这些，只 `import type` 活动的类型：

| 位置 | 画在哪里 | `owner` |
|---|---|---|
| `events.strip` | 一个应用一个小标：管理页，和公开页的当天与之后（不论这个人签没签到） | `EventSlotOwner` |
| `events.next` | 这一阶段的下一步（准备或回顾） | `EventSlotOwner` |
| `events.promote` | 宣发与分享里的一行渠道 | `EventSlotOwner` |
| `events.recap` | 活动留下了什么：之后，和公开页 | `EventSlotOwner` |
| `events.toolbox` | 创建页、设置页里一个能力一行开关或设置 | `EventSlotOwner` |
| `events.banner` | 顶上的角色提示（待审、空间审批、协办备注） | `EventSlotOwner` |
| `events.duties` | 首页里这个角色等着办的数 | `{ city, role }` |
| `events.guest` | 名单上的一个人，只在主办和协办的管理页 | `EventGuestOwner` |
| `events.out`、`events.new` | 活动首页的外链与新建入口 | `{ sub }`、`{ sub, scope, review }` |

- `EventSlotOwner` 是 `{ event: { city, event }, sub, phase, surface, role, from }`：`event` 是活动的键（创建页上是本机草稿的键），`sub` 等于 `event.event`，`from` 是回来的安全地址。键叫 `event` 不叫 `key`，因为 React 自己留着 `key`。
- `events.guest` 的 `owner.at` 说画在哪：`"detail"` 是打开的那个人的详情，只有这里可以放动作；`"row"` 是名单的每一行，`"feed"` 是现场「刚签到」的每一行，这两处每人至多一个只读的小标，或者 `null`，不放按钮、弹层，不为一行扫整张表（选择器按键取值或按活动记住）。旧的 owner 没有 `at`，当作 `"detail"`。
- 一个位置谁都没填（或填的组件出错，只剩 `[data-slot-error]`），活动就不留那块地方。

### 去别处再回来：`?from=`

带人去别的页面再回来，用 `@pol/contract/routes`：`withFrom(目标, 回来的地址)` 给目标加上 `?from=`，保留它原来的查询和 `#`；回来的地址不安全、或加上后超过 `INTERNAL_ROUTE_MAX`，就不加（原有的 `from` 也拿掉）；目标本身不安全是调用方写错了，抛 `RangeError`。到了那一页用 `readSafeFrom(location.search, 默认地址)` 读回来，只认站内安全地址。工坊的「去启用」、未入城的人报名去护照登录，都走这一条。

## 弹层、文字、文件

- **弹层**用部件库 `@pol/ui-kit`（`packages/client/ui-kit`）的 React 部件，开关是状态：`@pol/ui-kit/sheet` 的 `Sheet`（`open`、`onOpenChange`、`title`、`actions`）。水钟的「清空本机记录？」和导出的复制纸都是它（`market/clock/src/client/page.tsx` 的 `Clear`、`Copy`）。不写 `os.sheet(html)`。
- **文字**都过 `t`。中文原文一个字不改，域名不改：15 门语言包按「域 + 原文」查。域里没有的句子，`t` 再查共用的词（V0.2 的 `os` 域，dsh 的 `common`）。新句子在 `packages/locale/src/locale/l10n/added.json` 补英文。换语言时组件拿到新的 `t`，树不卸，打了一半的字还在。
- **日期、数字**用 `@pol/ui/helpers` 的 `fmt`；活动的时间和时区用 `@pol/ui-kit/zone-picker` 的 `zoneSuffix`（布告栏的 `src/client/time.ts`）。
- **文件**：组件用 `useFile(cid, 媒体类型)` 拿一个地址给 `<img>`、`<audio>`、`<a>`，没拿到是 `undefined`。存文件是对象层的事：`ctx.files.put(字节, 类型)`，把 `kept.ref` 写进记录。读本机文件、缩图这类要 DOM 的事放在界面插件的 `apply` 里，做成动作。
- **没送到的记录**：`@pol/ui-kit/unsent` 的 `<Unsent pending={…} />`。
- **看起来像按钮的链接**：换页仍是 `<a>`（能在新标签打开、读作链接），样子用 `@pol/ui-kit/button` 的 `<ButtonLink href={…} variant="primary">`，不手写 `className="ui-button"`。
- **必须写理由的驳回**：用 `@pol/ui-kit/reason-sheet` 的 `<ReasonSheet>`，`onSubmit` 回 `""` 即关闭，否则当错误显示。
- **要等主机回答的按钮**（入城申请、管城的写入）：组件读 `useLink((link) => link === "down")`，离线时 `disabled`，字后面接「 · 要联网」（样子见 `ui-city` 的城的面板）。不用类名 `net`。
- **应用的名字**（顶栏）：`useApps((apps) => apps.find((a) => a.name === "<应用>")?.title ?? "<应用>")`。

部件从 `@pol/ui-kit` 引（一个部件一个出口，返回的箭头是 `@pol/ui-kit/chevron` 的 `Chevron`）；`@pol/ui/helpers` 是 React 层给界面插件的几样：`fmt`、`withSaid`、`PAGE_VERSION`、`defineStore`。

## 测试怎么写

| 测什么 | 怎么测 | 样板 |
|---|---|---|
| 模型 | `@pol/app-kit/testing`：`start(应用)` 起一台测试设备，`device.model<模型>("<应用>")` 拿到模型，读源、调动作；`device.settle()` 等读完；`seed` 放记录，`online(false/true)` 断网和恢复；重读不问主机：`vi.spyOn(device.ctx.city, "refresh")` | `market/bulletin/test/board.test.ts`、`market/clock/test/log.test.ts` |
| 组件 | `@pol/ui/testing`：`standardKit()` 给标准钩子，`hookOf(源或值)` 给自己的钩子；用 `react-dom/client` 画，假的动作记下被叫了什么 | `market/bulletin/test/page.test.tsx` |
| 每一屏的对照 | 给每一屏存一份同样假数据下的 HTML（`test/screens/*.html`，数据在 `screens/data.ts`），画出来比，逐字相等；有意改样子时连快照一起改 | `market/bulletin/test/screens.test.tsx`、`market/clock/test/screens.test.tsx` |
| 界面插件 | 在根上起 `ViewService`、渲染器、`locale`，再用 `@pol/page-testing` 的 `framed(root)` 起布局的框架和城（会话作用域、`useCity`）并把渲染器挂上一个盒子，然后起 `UiService`；应用经门交模型，插件起来、登记进 `main`，`open("<应用>", sub)` 换到它画的页；应用卸了，登记没了；`apply` 里的浏览器能力用 `vi.stubGlobal` 换掉 | `market/bulletin/test/client.test.tsx`、`market/clock/test/client.test.tsx` |
| 组合 | 经装载器起 `page` profile，把渲染器挂上一个盒子，应用照工坊打包、以 `pol` 发布者装上：`ctx.layout.go("/<短名>")` 就画出来，卸掉就消失；断网时照样打开、能写、标出没送到的 | `apps/cli/test/samples.test.tsx`、`apps/cli/test/root.test.tsx` |

视图测试的文件开头写 `// @vitest-environment happy-dom`，语言钉成原文：`vi.hoisted(() => globalThis.localStorage?.setItem("pol.langs", JSON.stringify(["zh-Hans"])))`。和时间有关的屏幕对照钉 `process.env.TZ = "UTC"`。

交回之前在自己的工作树里跑 `npm run verify`（格式、类型检查、启动入口、`check:ui`、`check:market`、全部测试），再在 `apps/web` 下 `npx vite build`。

## 健康

健康和别的应用一样两面（`market/health`）：对象层交出模型（本人和城的源、健康空间的密钥和草稿区），界面插件在 `src/client/`。它的数据在页面这一面：一个加密的 SQLite 库（浏览器的私有文件系统，由 worker 开）、化验单识别、Apple 健康导入、WHOOP；这些在插件的 `apply` 里接（`src/client/wire.ts`，第一次画页时才载入），交给组件的是源和动作。它画在 V0.2 的盒子 `.ui-root.v02` 里，底样式是 `packages/ui/src/v02/` 的两张。

外壳的页在 `packages/client/`：日志和找不到的页（`ui-notes`）、城的面板和状态（`ui-city`）、桌面（`ui-desk`）、身份各页（`ui-identity`）。外壳的页照它们写，顶栏用 `ui-city` 的 `city.bar`（它画的是 `@pol/ui-kit/page-bar` 的 `PageBar`，尾上带城的标记）。核心插件的页（设置、日志、出品、工坊、护照、升级）在各自包的 `src/client/`，地址也由它自己的界面插件登记（`ctx.layout.page`）；一个地址要给条目不同的 `sub` 时，用 `draws` 说（升级的 `/upgrade/key`、设置的 `/me`）。居民的页 `/@名字` 是 `@pol/garden` 的界面插件的；装着的应用没有自己的页时，`ui-tree` 画它的数据树。

## 版本和提交

- 包的 `version` 和 `CHANGELOG.md` 不在 PR 里改，owner 决定出一版时才升。应用的版本在 `market/<应用>/package.json`。
- 提交信息是英文的一句话，说清做了什么。不加署名行。
- 要新的 npm 包：精确版本装进用它的包，并写进报告。

## 交回的报告

写清：做到了什么、怎么核对的；没核对的；动了自己范围以外的哪些文件。
