# market：工坊里的应用

这里每个文件夹是一个工坊应用的源码。应用不随 pol 启动：内置应用目录在构建期经 `virtual:pol-shipped` 编入页面（`scripts/shipped-catalog.ts`），本人装了才运行，经门面拿授权能力（zumind 0193、0194）。完整架构规范、标准模具与门禁见 [docs/插件开发指南.md](../docs/插件开发指南.md)。

## 一个应用的样子

```
market/<短名>/
  package.json     name: @pol-market/<短名>，version 从 0.1.0 起；pol 字段：name（短名）、title、summary（不超过 40 字）、category、icon、color；可选 for、desk
  CHANGELOG.md
  src/index.ts     仅导出 name、inject、grants、types、apply（无内部实现值导出）
  src/types.ts     它定义的记录类型（下面「声明类型」）
  src/records.ts   每种记录的 schema（测试复用走 ./records）
  src/units.ts     纯函数投影单元 Unit<S, V>（必须配 checkUnit 单测）
  src/model.ts     随 pol 来的应用：模型的类型（源和动作）
  src/client/      随 pol 来的应用：界面插件（./client 出口，仅导出 inject、apply）
  test/
```

数据驱动统一走 `ctx.projections.register(unit)` 纯折叠单元与 `deriveKept`；界面按发布者分两种交付方式：

- **随 pol 来的应用**（发布者是 `pol`）：两面均以原生模块随页面分包。对象层在 `src/`，登记纯投影单元并用 `ctx.provide("model.<短名>", 模型)` 交出模型；界面插件在 `src/client/`，用 `ctx.slots.inject("main", () => ctx.slots.register(…))` 登记纯 props React 组件。样板见 `market/bulletin` 与 `market/clock`，细则见 [packages/ui/README.md](../packages/ui/README.md) 与 [docs/前端质量标准.md](../docs/前端质量标准.md)。
- **别人发布的应用**：只有对象层，代码进不透明 Worker 沙箱，不能交 React 组件（门面拒绝 Worker 提供 `model.*`）。用 `@pol/app-kit/tree` 的投影驱动 `definePage(ctx, { state, units, render })`（需在 `inject` 加 `"views"`）登记纯投影单元并同步画出数据树，由外壳的 `TreeView` 画（`ctx.views.register("app.page", …)` 或授权伴生插槽）。

- `category` 取 活动、记录、AI、空间、工具 之一；`color` 取 blue、ink、green、violet、clay、teal、rose 之一；`icon` 取 a-wave、a-branch、a-book、a-caption、a-sheet、a-pin、a-quote、a-vote、a-cal 之一，或者取城里的一张图（V0.2 的图，名字见 `packages/contract/src/market.ts` 的 `APP_ART`，如 `p-heroes`）。取了图，磁贴用这张图自己的底色和字色，`color` 不起作用。
- `for` 写应用给谁用，取 resident、coordinator、curator、inviter 中的几个（`packages/contract/src/market.ts` 的 `AUDIENCES`），是其中任何一种人就算；inviter 要住在本城才算。写了，桌面的磁贴和工坊里的卡片只给这些人，城读到之前谁都不给；不写，给所有人。如大使馆写 `["coordinator", "inviter"]`。
- `desk` 写 `false` 的应用不上桌面，从别的应用的页面打开，或者出现在别的应用的页面里（现场、录制、Social Layer）。不写就有磁贴。
- `for`、`desk` 只管显示，不拦任何事：应用签的记录照城的规则判，不是协调者签的任命不算数（`specs/city.md`）。
- `inject` 写它要的服务。官方双面应用用 `PAGE_SERVICES`（`store`、`city`、`clock`、`projections`）；要本机数据再加 `"data"`。第三方数据树应用在 `inject` 里加 `"views"`（`ctx.views.register`）；按旧版 pol 打的包写的是 `slots`，出品不收，装了也不运行，工坊在它那一行写明要重新打包。
- `fills` 不手写：打包时从 `src/client/index.ts` 的 `ctx.slots.register({ name })` 读出它填了哪些应用的位置，读不出就报错（写法见 [packages/ui/README.md](../packages/ui/README.md)）。
- `grants` 写它要本人授权的：`keys.types` 是它签的记录种类；`data.read`、`data.write` 是它在本机读写的种类。没写的种类签不了。`near.topics` 是它经同网（`ctx.near`，可选的服务）和附近的设备收发的话题。

工具在 `packages/app-kit/src/`（可按子路径引入），先读完再动手：

| 文件 / 子路径 | 给什么 |
|---|---|
| `context.ts` | `AppContext`：隔间里看得到的服务和它们的方法 |
| `schema.ts`、`record.ts` | 每种记录一份 schema：`record(种类, s.object({...}))`，给出类型，也检查读到的记录；`list`、`put`、`remove` |
| `local.ts` | 只留在本机的数据：`local(种类, schema)`，经 `ctx.data`，加密、不外传 |
| `keep.ts` | 引用保持与派生辅助：`deriveKept`、`sameData`、`keepSame`、`keepFields`、`dayBounds`（不走 `JSON.stringify`） |
| `@pol/app-kit/projection` | 纯投影单元工具：`Unit`、`latest`、`entriesOf`、`derive`、`localReady`、`sliceUnit`、`allUnit`、`checkUnit` |
| `@pol/app-kit/source` | 模型交给界面插件的源：`cell`、`Source`（随 pol 来的应用） |
| `@pol/app-kit/tree` | 投影驱动 `definePage({ state, units, render })`、`ui`、`v`：数据树页面与部件（别人发布的应用） |
| `time.ts` | 时间的显示。隔间里没有时钟：`ctx.clock.now()`、`ctx.clock.zone()` |
| `@pol/app-kit/kinds` | 几个应用共用的记录种类与同步纯折叠：`events`、`archive`、`site`、`tape`、`v02`。`events` 里有 `ev/capability`（一场活动的现场互动开或关，键是 `capabilityKey(活动 ref, "live")`，即 `<ref>~live`；主办或当时在任的协办签的才算，别的插件不按场开关）：只要读活动的应用登记 `eventHeldUnit(城, 自己的 key)`，再用 `calendarFromHeld` 读 |
| `@pol/app-kit/testing` | 测试用的假设备：`start(app, {...})`，按按钮上的字点、按标签填 |

## 声明类型

应用定义的每一种记录类型，在 `src/types.ts` 里声明一行，从入口导出 `types`（zumind 0168，写法见 `packages/app-kit/src/types.ts`）：

```ts
export const types = declareTypes([
  { type: "note/text", word: "笔记", reach: "public", growth: "event" },
]);
```

- `word`：给人看的词，签名记录里按它分类。
- `reach`：`public` 公开；`self` 只本人读（封好的）；`device` 只存在本机（`ctx.data`），不成记录。
- `growth`：`state` 同一个位置只留最新的一条；`event` 发生一次记一条。能从记录算出来的东西不成记录。
- 一种类型只归一个应用。要签别的应用的类型，在 `grants` 里写明；不用再声明。
- 改格式：只加可选字段；意思变了开新类型；类型不改名。

`npm run check:market` 卡住：被授权的类型没有应用声明、两个应用声明同一种、存在本机的没声明成 `device`，都不过。

## 规矩

1. **隔间里没有** `fetch`、`document`、`crypto`、`Date.now()`、`Math.random()`。时间问 `ctx.clock`；要不可预测的字节（密文）在 `inject` 里加 `"random"`，问 `ctx.random.bytes(n)`；新记录的键用 `newKey(now, 一段文字)`。
2. **交数据树的应用，界面只用 `@pol/app-kit/tree` 的部件**和它导出的 `v`。标签只有 `packages/contract/src/view.ts` 的 `TAGS` 那些，没有图片。`class` 只写 `k-` 开头、`packages/client/ui-kit/src/tree/kit.css` 里有的。缺部件就报告，不自己造样式。
3. **持久的状态都是记录**。页面上的状态只放草稿、筛选这类。只属于本人、不该公开的（健康的读数这类）用 `local`，不签成记录。
4. **职权在读的地方判**。谁都能签任何种类的记录，所以只显示在任的人签的：协调者、策展人从 `ctx.city.now().holders` 取，主办是活动记录的签名人。按钮藏起来不算拦住，读的时候要过滤。
5. **应用之间不互相引用代码**。要读别的应用的记录，用 `kinds/` 里共用的定义；那里没有的种类归签它的那个应用自己定义。
6. **一条记录写给城**：`to: ctx.city.now().did`。同一个键再写一次是替换；`remove` 是撤掉。一人对一件事只有一条的（报名、点赞、评分），键用那件事的 `ref`。
7. **城还没提供的能力**（文件与图片、AI、转写、录音、设备直连、网站托管、外部平台）：界面照画，那一处用 `ui.needs("服务名")` 写明在等什么，按钮不可点。不要假装做了。
8. **文字**：中文，短，不解释。按钮是动词（发布、报名、撤下）。空状态一句话。不写口号，不写「轻松」「一键」这类词。
9. **TypeScript**：`strict`，只用可擦除的语法（不用 `enum`、`namespace`、构造函数参数属性），只引类型时写 `import type`，import 带 `.ts` 后缀。不用 `any`。代码里的注释写英文，只写这一处的事实。文件开头用几行英文注释说明这个应用是什么、有哪些记录种类、职权怎么判。
10. **测试**：交数据树的应用经 `start()` 像人一样用页面（点、填），断言写出的记录和页面上的字；随 pol 来的应用经 `start()` 拿到模型（`device.model`）驱动它，界面另测（`packages/ui/README.md`「测试怎么写」）。至少覆盖：主要流程一遍；一条没有职权的人签的记录不被显示。

## 没有网络的时候

应用不用为没有网络写任何代码，但要知道三件事：

- `ctx.store` 读的是这台设备存着的记录，写的也先落在这台设备。连不上本城时照常读写，连上后内核自己送出、自己取回别人写的。
- 读到的记录带 `pending` 的，是写在本机、本城还没收下的。列出自己写的记录时，在那一条的时间旁边放「没送到」的标记（数据树里是 `ui.unsent(item)`，界面插件里是 `@pol/ui-kit/unsent` 的 `Unsent`）：离线时它写「未送出」，在线时写「送出中」，送到了什么都不写。
- 只有本城的主机收下才算数的记录（先到先得的名字这一类），`put` 时带 `confirmed: true`：这一步等主机的回答，连不上时直接失败，页面上会显示内核给的那句话。做这一步的按钮离线时写「… · 要联网」，按不动（数据树里是 `ui.button(..., { net: true })`，界面插件里读 `useLink`）。
- 离线、正在送出、内容截至几点，由外壳在城名旁边和顶栏下面说。应用不要自己再写一遍。

页面不用自己刷新：记录在本机变了，内核 `store/batch` 自动驱动该应用登记的 `Unit` 折叠，源或数据树 `slices` 更新后界面自动重画。严禁在首屏就绪前等待主机 `svc.*` 或 `garden` 接口（`npm run check:market` 在死主机挂起环境下逐包校验）。

## 命令

```sh
npx vitest run market/<短名>/             # 只跑这个应用的测试
node scripts/check-market.ts <短名>        # 打包，沙箱求值并验死主机离线首屏
npx biome check --write market/<短名>
npx tsc -p tsconfig.json                   # 全仓库；只管自己文件夹里的错
npm run build:market                       # 全部打包到 market/dist/
```
