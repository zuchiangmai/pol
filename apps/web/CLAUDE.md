# apps/web：设备页面的载体

- 这里是载体，只放启动（AGENTS.md「仓库布局」、zumind 0131）。`src/main.ts` 锁住页面、找出显示哪座城、起 `page` profile，最后把渲染器挂上 `<main id="app">`：整页是一棵 React 树，`ui-layout` 占 `root`。页面和它们的部件放进包里：应用的界面在 `market/<应用>/src/client/`，外壳的页在 `packages/client/`。
- 不往 `src/main.ts` 加页面、手写 DOM（`document.createElement`、`replaceChildren`、`h(…)`）。`npm run check:ui` 会查（`web-page`、`hand-dom`）。
- 留在这里的只有启动、落地页（`landing.ts`，降落动画，不用框架）、页面的配置（`config.ts`）和样式表；落地页和配置是 `scripts/check-ui-exempt.json` 里写明理由的长期例外，那张表只许减。
- 规矩：`docs/前端质量标准.md`。写法：`packages/ui/README.md`。样板：`market/bulletin`、`market/clock` 的 `src/client/`。
