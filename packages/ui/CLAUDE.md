# packages/ui：React 层

- 全仓库只有这里 `import` dsh 的包（`@deepseek-ai/dsh-client-*`），`useSyncExternalStore` 也只在这里。`npm run check:ui` 会查（`dsh-import`、`sync-store`）。
- 这里有的：接 dsh 的几样（`dsh.ts`、`renderer.ts`、`locale.ts` 和语言包 `locale/`、标准钩子 `standard.ts`、磁贴 `tile.ts`）、画数据树的部件（`tree/` 的 `TreeView`）、几样共用的库（`said/`、`perm.js`、`fresh.js`、`qr/`），和 `.v02` 盒子的两张底样式（`src/v02/style.css`、`v02.css`）。这里不登记任何页：每一页由它的插件自己登记（`ctx.layout.page`）。
- 应用的界面写在应用自己的包里（`market/<应用>/src/client/`），登记进 `main`。样板：`market/bulletin`、`market/clock` 的 `src/client/`。
- 界面插件的测试用 `@pol/ui-layout/testing` 的 `framed(root)` 和 `frame.open("<应用>")`（子页 `frame.open("<应用>", "<sub>")`）拿盒子，数 `main` 里的键时滤掉 `shell.` 开头的；写法见 `market/CLAUDE.md`。
- 装着的应用没有自己的页时，它的数据树由 `packages/client/ui-tree` 经 `TreeView` 画；不新加 `ctx.views.draw` 的调用。内核画 DOM 的 `renderView` 已删，`check:ui` 的 `render-view` 防它写回来。
- 界面插件从这里拿的：类型从 `@pol/ui`（`MainProps`、`Source`），`fmt`、`withSaid` 从 `@pol/ui/helpers`，二维码和取景框从 `@pol/ui/qr`，测试用的从 `@pol/ui/testing`；部件从 `@pol/ui-kit`。
- 写法说明是本目录的 `README.md`，规矩是 `docs/前端质量标准.md`。
