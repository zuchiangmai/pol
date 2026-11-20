# packages/ui：React 层

- 全仓库只有这里 `import` dsh 的包（`@deepseek-ai/dsh-client-*`），`useSyncExternalStore` 也只在这里。`npm run check:ui` 会查（`dsh-import`、`sync-store`）。
- `src/views/` 和 `src/v02/` 是旧写法（`src/v02/ui/` 只转 `@pol/ui-kit` 的出口）：组件收 `{ os, api }`、`useTick`、`os.sheet(html)`、`.jsx`。不要照着写，也不要往 `src/views/` 加新视图；它们在 `scripts/check-ui-exempt.json` 里等着迁，那张表只许减。
- 新的应用界面写在应用自己的包里（`market/<应用>/src/client/`），登记进 `main`。样板：`market/bulletin`、`market/clock` 的 `src/client/`。
- `src/pages/` 登记外壳里由旧视图和数据树画的页，不往里加新的页。外壳的页都已照 dsh 式重写（`packages/client/`），把手写 DOM 的页挂进 `main` 的过渡组件 `DomPage` 已删。
- 界面插件的测试用 `@pol/ui-layout/testing` 的 `framed(root)` 和 `frame.open("<应用>")`（子页 `frame.open("<应用>", "<sub>")`）拿盒子，数 `main` 里的键时滤掉 `shell.` 开头的，`UiService` 已没有 `surface()`、`person()`、`leave()` 和类型 `Place`；写法见 `market/CLAUDE.md`。
- 别人发布的应用的数据树由 `packages/ui/src/pages/` 经 `TreeView` 画；不新加 `renderView`、`ctx.views.draw` 的调用。
- 界面插件从这里拿的：类型从 `@pol/ui`（`MainProps`、`Source`），`fmt`、`withSaid` 从 `@pol/ui/helpers`，测试用的从 `@pol/ui/testing`；部件从 `@pol/ui-kit`。
- 写法说明是本目录的 `README.md`，规矩是 `docs/前端质量标准.md`。
