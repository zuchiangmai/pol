# @pol/ui-kit

这个包自己管版本（semver），和别的包无关。

## 0.1.24 — 2026-11-26

- 顶栏 `PageBar` 多一个可选的 `actions`：页面最常做的事，画在名字之后、城的标记之前的右边（`.v2bar-acts`）；另导出 `BarActions`，开头不是返回键的顶栏（`ui-city` 的应用切换）也把它们放在同一处。档案馆的「〈城名〉 | 我的」和「添加素材」放在这里。

## 0.1.23 — 2026-11-26

- 清理 `scopeHost` 门户挂载点中过时的 `.v02` 遗留注释说明。

## 0.1.22 — 2026-11-25

- 为 `Button`、`Popover`、`Menu` 与 `Sheet` 补齐按压回弹及进出场过渡动效（`Sheet` 仅入场关键帧使用位移/缩放且不设 `forwards`，保持静止态无 `transform` 不变量），统一遵循 `prefers-reduced-motion: reduce`。

## 0.1.21 — 2026-11-25

- `<EmptyState>` 移除白底描边圆角外框，改为直接落于页面画布底色的黄金偏上居中排版；`.v2page > .body` 包含整页空状态时自动纵向撑满剩余高度。

## 0.1.20 — 2026-11-25

- 新增 `./page-state` 部件：延迟 160ms 渐入、无裸文字的页面骨架 `<PageSkeleton>`（含 `page`、`workbench`、`gallery`、`reader` 四种几何布局，兼容明暗主题与减少动态效果）与居中状态卡片 `<EmptyState>`。

## 0.1.19 — 2026-11-24

- 从 `@layer` 声明中移除已退休的 `v02` 层。
- `Sheet` 支持透传 `onOpenAutoFocus`，让调用方在抽屉打开时显式指定初始焦点。

## 0.1.18 — 2026-11-24

- 移除 `package.json` 中未使用的 `@pol/device` 依赖。

## 0.1.17 — 2026-11-24

- 时区选择器字符串拼接改为模板字面量，消除 Biome 提示。

## 0.1.16 — 2026-11-24

- 从 `@pol/ui` 搬入数据树渲染器 `@pol/ui-kit/tree`（`TreeView`、`Icon`、`Qr`、`Sigil`）；行为不变。

## 0.1.15 — 2026-11-22

- 图标、二维码、徽记的图形函数改从契约包 `@pol/contract/view` 取（原来在设备内核），部件库不再引用内核。

## 0.1.14 — 2026-11-22

- `package.json` 列出代码里用到、原来没写的包：`@pol/ui-theme`。只是补写，装的东西不变（都由别的包带着装上）。

## 0.1.13 — 2026-11-21

- `ShellPage` 把城的那条线放在顶栏正下方、和顶栏一样宽（右端对着城的标记），不再放在正文里。`Unsent` 前面加城的小路标（本机的一粒像素、路、城）。

## 0.1.12 — 2026-11-21

- 「园地」改名为「花园」（负责人 2026-11-21：「园地应用，改名为：花园」）：界面上的字、说明和注释都改了。

## 0.1.11 — 2026-11-21

- 工坊设计里给工坊、出品整页的盒子的规则只认 `div.app`：页面顶栏里应用的标记（`span.dot.app`）不再被它撑成 52×54（走查 S11）。
- 外壳的页和它的顶栏的样子（V0.2 的 `.v2page`、`.v2bar`、`.sq`、`.dot`、`.body`，页里的按钮）从 `apps/web/src/desk.css` 搬进 `page-bar.css` 的 `parts` 层；页里按钮的那条写成 `.v2page .btn.btn`，和设计的两个类的按钮规则一样重，不靠在同一层里后到取胜。
- 页面顶栏从右往左写时返回的箭头转过来（`[dir=rtl] .v2bar > .sq svg`）搬进 `page-bar.css`。
- 工坊设计里几个包共用的类搬进部件库：`src/kiln.css`（出口 `@pol/ui-kit/kiln.css`，层叠层 `parts`），画它们的包各自引入；`page-bar` 引入它（应用的标记带 `.app`）。外壳给设计加的几条（`a.btn`、`.empty`、从右往左写时面包屑的箭头）也在这里。
- 删掉自己的 `tokens.css`（和 `apps/web` 那份一字不差的副本），各部件改为 `import "@pol/ui-theme/tokens.css"`：设计变量只有一份。

## 0.1.6 — 2026-11-21

- `figures.tsx` 的注释不再指已删的 `render.ts`。只改注释。

## 0.1.5 — 2026-11-21

- `avatar-art.ts` 的注释不再指 `packages/ui` 已删的 `card-core.ts`，改指园地自己的 `Avatar`（`market/garden/src/model.ts`）。只改注释。

## 0.1.4 — 2026-11-21

- `page-bar.css` 的注释不再提手写的页的盒子（`.dom-page`）：过渡组件 `DomPage` 已删，规则不变。

## 0.1.3 — 2026-11-21

- 新出口 `./page-bar`：外壳的页的顶栏 `PageBar`（返回、图、名字，尾上留给城的标记的位置 `city`）、顶栏下的页 `ShellPage`（顶栏作为一个节点给它：`PageBar`，或 `ui-city` 自己画的带城标记的顶栏 `city.bar`；正文最上面留给城的那一行的位置 `line`）、城的图 `Picture`。只拿 props；城的标记和那一行由 `ui-city` 画，页面把它给的放进这两个位置。样子照外壳原来的（`apps/web` 的 `desk.css`：`.v2page`、`.v2bar`、`.dot`）；`page-bar.css` 只让 React 画的这种页像原来手写的一样铺满窗口。原来每一页经 `ui-city` 的 `chrome.ts` 手拼一遍（P2，`ui-notes` 先用）。

## 0.1.2 — 2026-11-20

- 日期框按 ↓ 进月历时经 `ref` 找月历里的那一天，不再查整个页面（`check:ui` 扫到 `packages/client/` 以后的 `dom-query`）。

## 0.1.1 — 2026-11-20

- 新出口 `./chevron`：页面返回的箭头，原来在 `@pol/ui/kit`。

## 0.1.0 — 2026-11-20

- 新包。pol 的部件库，照计划放在 `packages/client/`：V0.2 的 18 个部件（Radix 打底）和各自的样式、设计变量 `tokens.css`、`host.ts`、`zone-country.ts`，从 `packages/ui/src/v02/ui/` 搬来；「未送出」的标记 `Unsent`；内核画的 `Icon`、`Qr`、`Sigil`（从 `packages/ui/src/tree/figures.tsx`）；头像的画法 `avatar-art.ts` 和 DiceBear 的风格文件。一个部件一个出口（`@pol/ui-kit/button` 等），样式文件按 `@pol/ui-kit/<名>.css` 引。样子、类名、样式不变；为过仓库根的严格设置，可选的属性写明可以是 `undefined`，交给 Radix、cmdk、react-day-picker 的属性先去掉没有值的（`given.ts`），月历的翻月箭头挪到模块顶层，导入写全扩展名，格式按根的 140 列。头像的类型按形状写（`AvatarChoice`），不再引 V0.2 的名片模块。
