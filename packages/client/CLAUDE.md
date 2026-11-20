# packages/client：界面插件

- 照 dsh 的 `packages/client/`：一个插件一个包，`@pol/<名>`（`ui-kit` 部件库、`ui-theme`、`ui-layout`，之后的外壳页面）。
- 组件是只拿 props 的 `.tsx`，过仓库根的严格设置；不查页面、不拼 HTML、不直接调浏览器能力、不在 `useEffect` 里自己订阅，数据来自 props 里的钩子。`npm run check:ui` 会查。
- dsh 的包只在 `@pol/ui` 里 `import`（`check:ui`：`dsh-import`）。只有布局插件往 `root` 登记；页面登记进 `main`，叠在上面的进 `shell.overlay`。
- 给每个组件一样东西用 `ctx.slots.provideRoot`，类型并进 `GlobalStandardProps`（`packages/ui/src/dsh.ts`）。
- 规矩：`docs/前端质量标准.md`。写法：`packages/ui/README.md`。样板：`market/bulletin`、`market/clock` 的 `src/client/`。
