# market：工坊里的应用

- 先读写法说明 `packages/ui/README.md` 和两个样板 `market/bulletin`、`market/clock`；规矩是 `docs/前端质量标准.md`。
- 一个应用一个包，两面：`src/` 是对象层，在隔间里跑（没有 DOM、网络、时钟）；`src/client/` 是界面，随页面发布。`npm run build:market` 只打 `src/index.ts`，界面进了应用包就报错。
- 模型只出源（`@pol/app-kit` 的 `cell`）和动作（异步函数，句子用中文原文），用 `ctx.views.show("<应用>", 模型)` 交出。记录变了引起的重读只读本机：城的状态用 `ctx.city.settled()`，不向主机发请求。
- 界面插件的 `src/client/index.ts` 只导出 `inject`、`apply`；组件是只拿 props 的 `.tsx`。`npm run check:ui` 会查（`js-in-client`、`dom-query`、`self-subscribe`、`browser-in-component`、`react-in-object` 等）。
- 新的界面插件在 `packages/bundle-page/src/modules.ts` 加一行。
- 健康（`market/health`）负责人说先不动：不迁，也不拿它当样板。
