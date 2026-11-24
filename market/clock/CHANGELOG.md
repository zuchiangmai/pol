# 水钟

## 0.1.13 — 2026-11-24

- 读的性能标记从 `sibian:*` 改为 `pol:*`（`pol:landing`、`pol:boot`、`pol:desk`、`pol:landed` 等）；来访次数改读 `pol.visits`，没有时回退读 V0.2 的 `sibian-os:visits`（zumind 0170）。

## 0.1.12 — 2026-11-24

- 清理客户端 `index`、`page`、`perf` 中的存量 `as unknown` 强转，改用显式类型与缩窄。

## 0.1.11 — 2026-11-24

- 语言、词典与权限文案改从 `@pol/locale` 引入；行为不变。

## 0.1.10 — 2026-11-22

- 界面插件的测试改用新包 `@pol/page-testing` 的 `framed`（原来是 `@pol/ui-layout/testing`），写进 `devDependencies`；只改测试。

## 0.1.9 — 2026-11-22

- `package.json` 列出代码里用到、原来没写的包：`cordis`、`react`。只是补写，装的东西不变（都由别的包带着装上）。
- 列出 `react` 以后，Biome 照它对这个包打开 React 的规则，现有 3 处不合（effect 的依赖写得不全或多写、用下标当 key 这一类）。改完之前，`biome.json` 先对这个包不开这组规则（和列出之前一样）；改完一个，从那一条里删一个。

## 0.1.8 — 2026-11-21

- 页面画工坊设计的 `.btn`（和 `.field` 里的输入框等），由页面引入 `@pol/ui-kit/kiln.css`（原来在 `apps/web` 的 `kiln.css`，每一页都有）。

## 0.1.7 — 2026-11-21

- 声明自己的记录类型（`src/types.ts`，zumind 0168）。

## 0.1.6 — 2026-11-20

- 「详细」和「数据」不再折叠，平铺成两节；导出、清空改成 `type="button"` 的按钮；`Chevron` 从 `@pol/ui-kit/chevron` 引，`fmt`、`PAGE_VERSION` 从 `@pol/ui/helpers` 引。

## 0.1.5 — 2026-11-20

- 照 dsh 式重写成两面的包：模型（`src/log.ts`）和界面插件（`src/client/`：记这一次打开、测网络、导出、复制都在 `apply` 里，弹纸用部件库的 `Sheet`）；测量从 V0.2 的 `perf.js` 搬进 `src/client/perf.ts`；删掉 `definePage` 数据页和 `clock/open`（P0b，zumind 0160）。

## 0.1.4 — 2026-11-20

- 改用 `ctx.views`：pol 原来的插槽服务改名 `views`。按旧版 pol 打的包新版 pol 不再运行，要用这一版。

## 0.1.3 — 2026-11-19

- 工坊里的简介用回 V0.2 的原句（「记录每次启动的耗时与流量，仅存于本机」），各语言都有译文；原来那句只有简体，繁体、英文页面上也显示简体。

## 0.1.2 — 2026-11-19

- 能画视图的页面上，水钟是 V0.2 的界面：每次打开城邦花了多久、下了多少（打开水钟时记下这一次），测一次网络，导出 JSON、CSV，清空。量页面、测网络、导出都在视图那一侧；应用只把这些记录存在本机（`ctx.data` 的 `clock/log`，最多 400 笔）。
- 测网络问的是 pol 的页面和主机：往返用 `/.well-known/pol-city`，公告栏用 `/.well-known/zu-recs` 里本城的 `notice/post`。pol 的页面没有构建号，「版本」只写语言。

## 0.1.1 — 2026-11-19

- 磁贴换成这个应用在 V0.2 的图和底色（清单的 `icon` 写图的名字）。

## 0.1.0

- 新建：每次打开记一条，只存本机；看今天、近 7 天、总计和近 14 天每天的次数。
