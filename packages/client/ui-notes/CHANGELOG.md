# @pol/ui-notes

这个包自己管版本（semver），和别的包无关。

## 0.1.14 — 2026-11-25

- 重设计 `MissingPage`：移除左上角伪应用图标顶栏与白底卡片框，改为纸面底色上的单焦点居中画布（独立路径胶囊、人话标题与说明、按来源上下文展示「返回上一页 / 返回桌面 / 前往工坊」动作），并更新屏幕快照。

## 0.1.13 — 2026-11-25

- 缺失页与默认应用等待页移除「正在打开…」裸文字，改为 `<PageSkeleton>` 静默骨架与 `<EmptyState>` 居中状态卡片，并更新屏幕快照。

## 0.1.12 — 2026-11-25

- `MissingPage` 与 `appWait` 兼容仅携带应用 `id` 的未安装深度链接（`/app/<ID>/…`）作为无工坊时的回退视图。

## 0.1.11 — 2026-11-24

- 从 `@layer` 声明中移除已退休的 `v02` 层。

## 0.1.10 — 2026-11-24

- 新增纯投影单元 `notesUnit`，替换过渡期 `sliceUnit` 并补充 `checkUnit` 顺序无关性测试。

## 0.1.9 — 2026-11-24

- 便条列表改由 `ctx.projections.register` 与身份切换事件驱动，移除直接 `store.watch`。

## 0.1.8 — 2026-11-24

- 语言、词典与权限文案改从 `@pol/locale` 引入；行为不变。

## 0.1.7 — 2026-11-24

- 改从 `@pol/contract/routes` 和 `@pol/ui/helpers` 引入常量与纯函数，不再引用 `@pol/ui-layout` 或 `@pol/ui-city` 代码；行为不变。

## 0.1.6 — 2026-11-24

- 从 `@pol/contract/market` 引入 `appId`，不再引用设备内核代码；行为不变。

## 0.1.5 — 2026-11-22

- 界面插件的测试改用新包 `@pol/page-testing` 的 `framed`（原来是 `@pol/ui-layout/testing`），写进 `devDependencies`；只改测试。

## 0.1.4 — 2026-11-21

- 便条上那个词的注释改指 `@pol/ui-city` 的 `city.css`。

## 0.1.3 — 2026-11-21

- 日志一行一条的列表（`ul.records`）的样式搬进 `src/notes.css`，由 `notes-page.tsx` 引入，层叠层 `parts`；原来在 `apps/web` 的 `style.css`。

## 0.1.2 — 2026-11-21

- 日志和找不到的页的按钮是设计的 `.btn`、`.acts`：两页引入 `@pol/ui-kit/kiln.css`。

## 0.1.1 — 2026-11-21

- 照 dsh 式重写（P2）：日志（`/notes`）和找不到的页（`shell.missing`：找不到这一页、旧版的地址、还没装的旧应用）是只拿 props 的组件（`notes-page.tsx`、`missing-page.tsx`），经 `ctx.slots.register` 登记进 `main`，不再经过渡组件 `@pol/ui/dom-page`，包里没有手写 DOM；豁免表里这个包的一行删掉。
- 日志的模型（`notes.ts` 的 `notesModel`）：便条的列表是一个源，读只读本机（这一行只授权 `pol/note`，`ctx.store.watch` 只看这一种），一次只跑一趟读，中途又变了就读完再读一趟，没变的部分保持同一个引用；写一条是动作，断网照样写，没送到的标「未发送」，城不收的标「被拒绝」，写不成的话说在框下面（经 `withSaid` 换成本人的语言）。写了一半的字放在登记时声明的 `store` 里（`draft.ts`），离开这一页再回来还在。没有身份时照旧回桌面。
- 旧应用地址上的等待做成源（`missing.ts` 的 `appWait`）：地址说的是哪个应用、装着没有、还会不会自己来（城的默认应用，本机还没装过任何默认应用）、等够 `APP_WAIT_MS` 没有；定时器在行的 `apply` 旁边，不在组件里。从每次换页到这个地址起算（原来每次重画都重新起算）。应用装上以后由布局换成它自己的页。
- 页的顶栏用部件库的 `@pol/ui-kit/page-bar`。有意改了的样子：栏尾城的标记和正文顶上城的那一行暂时空着，等 `ui-city` 合进来再换成它的工厂 `city.bar`、`city.line`（`ShellPage` 的 `bar`、`line`，各一行；不抄 `ui-city` 的代码）；按钮写明 `type="button"`；写的框有名字（`aria-label`），便条的正文按内容定方向（`dir="auto"`）；列表和「暂无记录」不再靠 `hidden` 藏，读完之前两样都不画。每一屏的快照在 `test/screens/`，改动一起提交。
- 删掉：`listNotes` 和它的测试、`missing.ts` 里手写的三页和借给它们的 `Kit`、对 `@pol/ui-city/chrome` 的引用。新依赖 `@pol/app-kit`、`@pol/ui-kit`、`react`。
- 测试：模型（真设备的存储上：读、写、断网标出没送到、别处写的自己出现、没有身份）、等待（不会自己来的当场说没装、默认应用等 `APP_WAIT_MS`、每次换页重新等、装上了、停下以后不留东西）、组件（假的源）、每一屏的快照、行经布局的框架起来和卸掉；经装载器起 `page` profile 的组合测试在 `apps/cli/test/notes.test.tsx`。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-notes`（授权只有 `pol/note` 一种记录）。从 `apps/web` 原样搬来、这一期不重写的手写 DOM：日志（`/notes`，原 `main.ts` 的 `notes` 和 `notes.ts`；正在写的字记在插件里，不是模块变量）；找不到的页、旧版的地址、还没装的应用（`missing.ts`，原 `shell/pages.ts`），作为 `main` 里的 `shell.missing` 一项，`ctx.layout` 答不出一个地址时画它。经 `@pol/ui/dom-page` 登记。测试跟着搬；「从旧地址去工坊、装好了回去」的那条随 `cameForApp` 搬到 `@pol/ui`。
