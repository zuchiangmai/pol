# apps/web：设备页面的载体

- 这里是载体，只放启动（AGENTS.md「仓库布局」、zumind 0131）。页面和它们的部件放进包里：应用的界面在 `market/<应用>/src/client/`，外壳的页面在 `packages/client/`。
- 不往 `src/main.ts` 加新页面、新的手写 DOM（`document.createElement`、`replaceChildren`、`h(…)`）。`npm run check:ui` 会查（`web-page`、`hand-dom`）。
- 现有的手写页面（`main.ts` 里的各页、`identity/`、`shell/`、`city-status.ts`、`notes.ts`）登记在 `scripts/check-ui-exempt.json`，是等着照 dsh 式重写的，不是参照；那张表只许减。
- 规矩：`docs/前端质量标准.md`。写法：`packages/ui/README.md`。样板：`market/bulletin`、`market/clock` 的 `src/client/`。
