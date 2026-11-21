# market：工坊里的应用

- 先读写法说明 `packages/ui/README.md` 和两个样板 `market/bulletin`、`market/clock`；规矩是 `docs/前端质量标准.md`。
- 一个应用一个包，两面：`src/` 是对象层，在隔间里跑（没有 DOM、网络、时钟）；`src/client/` 是界面，随页面发布。`npm run build:market` 只打 `src/index.ts`，界面进了应用包就报错。
- 模型只出源（`@pol/app-kit` 的 `cell`）和动作（异步函数，句子用中文原文），用 `ctx.views.show("<应用>", 模型)` 交出。记录变了引起的重读只读本机：城的状态用 `ctx.city.settled()`，不向主机发请求。
- 要写记录的动作不自己先挡「没有身份」：不写 `if (!me) throw "请先登录"`、`mustMe()` 这一类，直接写。记录库在拒绝之前先发 `store/no-identity`，页面问人新建身份或登录，再以 `auth` 拒绝，模型把这个拒绝照常抛给界面（负责人 2026-11-20：「改成需要時才問」；质量标准第 12 条）。只读、不写的动作不在此列。重写时去掉的先挡，没人再用的句子连语言包一起删。
- 界面插件拿到的 `model.<应用>` 一定是新形状的（门只提供有 `sources` 的模型）。逻辑和界面分开发布，改模型的形状时旧界面、旧包会和新的一方短暂并存：新加的字段要能缺省。
- 界面插件的 `src/client/index.ts` 只导出 `inject`、`apply`；组件是只拿 props 的 `.tsx`。`npm run check:ui` 会查（`js-in-client`、`dom-query`、`self-subscribe`、`browser-in-component`、`react-in-object` 等）。
- 新的界面插件在 `packages/bundle-page/src/modules.ts` 加一行。
- 位置：页面登记进 `main`，键是应用的短名（外壳自己的页才是 `shell.<名>`）；叠层登记进 `shell.overlay`。`root` 归布局插件（`@pol/ui-layout` 的 `Frame`）；`city.overlay` 已并进 `shell.overlay`，`city.app` 不再是位置；`/@名字` 那一页归 `@pol/garden` 的界面插件，它留给读者的位置叫 `garden.reader`。
- 界面插件的测试照 `market/local/test/client.test.tsx`、`market/events/test/client.test.tsx` 写：`import { framed } from "@pol/ui-layout/testing"`；在 `await root.plugin(locale)` 之后、`await root.plugin(UiService)` 之前 `const frame = await framed(root)`；用 `const { box } = frame; frame.open("<应用>")`（子页 `frame.open("<应用>", "<sub>")`）拿盒子。`root.ui.surface()`、`person()`、`leave()` 和类型 `Place` 已删。数 `main` 里的键时滤掉 `shell.` 开头的；卸载后断言 `entriesOfSlot("main").some((e) => e.options.key === "<应用>")` 为 `false`。
- `check:ui` 也扫 `packages/client/`；豁免表的条目可带 `was`（搬家不算新增），总行数不得多于 `main` 上的。
- 别人发布的应用的数据树由 `packages/client/ui-tree` 经 `TreeView` 画；不新加 `ctx.views.draw` 的调用（内核画 DOM 的 `renderView` 已删）。
- 健康（`market/health`）的页的数据在本机的加密库里，库、worker、化验单识别都在页面这一面，接在界面插件的 `apply` 里（`src/client/wire.ts`）；它的测试和别的应用一样放在 `test/`。
