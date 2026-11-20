# apps/web：设备页面的载体

- 这里是载体，只放启动（AGENTS.md「仓库布局」、zumind 0131）。`src/main.ts` 锁住页面、找出显示哪座城、起 `page` profile，最后把渲染器挂上 `<main id="app">`：整页是一棵 React 树，`ui-layout` 占 `root`。页面和它们的部件放进包里：应用的界面在 `market/<应用>/src/client/`，外壳的页在 `packages/client/`。
- 不往 `src/main.ts` 加页面、手写 DOM（`document.createElement`、`replaceChildren`、`h(…)`）。`npm run check:ui` 会查（`web-page`、`hand-dom`）。
- 留在这里的只有启动、落地页（`landing.ts`，降落动画，不用框架；`index.html` 里内联它要的那一小段样式）和页面的配置（`config.ts`）；后两样是 `scripts/check-ui-exempt.json` 里写明理由的长期例外，那张表只许减。
- 页面的样式不放这里：一个包画的类，样式在这个包里，由画它们的组件 `import`；几个包共用的在部件库（`@pol/ui-kit/kiln.css`）、`@pol/ui-layout`（底样式、外壳给每一页的）和 `@pol/ui-theme`（设计变量）。`src/` 里不放 `.css`，`index.html` 不链样式表（`docs/前端质量标准.md` 第 27、28 条；`npm run check:ui` 查：`web-style`）。
- 规矩：`docs/前端质量标准.md`。写法：`packages/ui/README.md`。样板：`market/bulletin`、`market/clock` 的 `src/client/`。
