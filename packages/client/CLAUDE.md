# packages/client：界面插件

- 照 dsh 的 `packages/client/`：一个插件一个包，`@pol/<名>`（`ui-kit` 部件库、`ui-theme`、`ui-layout`、`ui-city`，外壳的页 `ui-identity`、`ui-desk`、`ui-notes`）。一个包的 `src/` 整个是界面，`check:ui` 照 `src/client/` 的规矩查。
- `main` 里的键：应用是它的短名，外壳自己的页是 `shell.<名>`（`shell.home`、`shell.notes`）。应用的短名里没有点（`SHORT_NAME`），所以不会和外壳的页撞。地址经 `ctx.layout.page` 登记，写在这一页的插件里。
- 城的部分是 `ui-city` 的：页面顶栏（部件库的 `PageBar`，尾上是城的标记）、顶栏下那条线、桌面的城名按钮由它装成 dsh 的 Component Factory，页面里 `renderFactorySlot("city.bar", { title, picture })`、`renderFactorySlot("city.line", {})`、`renderFactorySlot("city.button", {})` 画，不 import 它；城的面板它自己登记在 `shell.overlay`。城名读 `useCity`；要联网的按钮读 `useLink`，不用类名 `net`。
- `ui-identity` 里的页还是从 `apps/web` 原样搬来的手写 DOM，经过渡组件 `@pol/ui/dom-page` 挂进 `main`，在豁免表里（`hand-dom`），P2 照 dsh 式重写：不往里加新的手写 DOM，也不照它写。`DomPage` 只许减不许加：不拿它挂新的页。`ui-notes`、`ui-city`、`ui-desk` 已重写（只拿 props 的组件，模型和等待是源），可以照它们写。 `ui-desk`（桌面）的界面在 `src/client/`，行的模块是 `@pol/ui-desk/client`。
- 外壳的页的顶栏用 `ui-city` 的 `city.bar`（带城的标记）；不带城的标记的页才直接用部件库的 `@pol/ui-kit/page-bar`（`ShellPage`、`PageBar`、`Picture`）。不再经 `ui-city` 的 `chrome.ts` 手拼。
- 组件是只拿 props 的 `.tsx`，过仓库根的严格设置；不查页面、不拼 HTML、不直接调浏览器能力、不在 `useEffect` 里自己订阅，数据来自 props 里的钩子。`npm run check:ui` 会查。
- dsh 的包只在 `@pol/ui` 里 `import`（`check:ui`：`dsh-import`）。只有布局插件往 `root` 登记；页面登记进 `main`，叠在上面的进 `shell.overlay`（`city.overlay` 已并进来，`city.app` 不再是位置）。
- 别人发布的应用的数据树由 `packages/ui/src/pages/` 经 `TreeView` 画；不新加 `renderView`、`ctx.views.draw` 的调用。
- 给每个组件一样东西用 `ctx.slots.provideRoot`，类型并进 `GlobalStandardProps`（`packages/ui/src/dsh.ts`）。
- 样式：一个包画的类，样式在这个包里，由画它们的组件 `import "./x.css"`。几个包都画的放一处，用的包各自引入，不复制：设计变量 `ui-theme` 的 `tokens.css`；页面给普通元素的底样式和外壳给每一页的 `ui-layout` 的 `base.css`、`shell.css`（框架引入）；工坊设计里共用的类 `ui-kit` 的 `kiln.css`，外壳的页的顶栏的样子 `ui-kit` 的 `page-bar.css`。共用的规则在层叠层里，次序 `tokens, base, v02, parts`，带层的样式表开头都写这一行；包自己的规则不进层，不论样式表到达的先后都压过层里的（`docs/前端质量标准.md` 第 27、28 条）。不往 `apps/web` 放样式。
- 规矩：`docs/前端质量标准.md`。写法：`packages/ui/README.md`。样板：`market/bulletin`、`market/clock` 的 `src/client/`。
