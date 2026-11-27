# @pol/landing

pol 的落地页：开机时一个戴竹蜻蜓的人从天上降落到这座城（zumind 0170）。种类是 `kit`（`scripts/check-deps.ts` 的 `KINDS`），不依赖别的包。

## 入口

| 入口 | 谁用 | 做什么 |
|---|---|---|
| `@pol/landing/boot` | `apps/web/index.html`，先于 `src/main.ts` 载入 | 在 `#landing` 上开始降落（或只铺底色） |
| `@pol/landing` | `apps/web/src/main.ts` | `setBootProgress(0..1 \| "failed")` 回报启动进度；`flyLanding()` 换城时再放一次 |
| `@pol/landing/signals` | 需要只读信号的地方 | `<html>` 上 `data-pol-boot`、`data-pol-ready` 的读写 |

## 它读写的东西

- 页面：`<html data-pol-boot>`（启动进度，`failed` 是没起来）、`<html data-pol-ready="1">`（第一页画出来了，`@pol/ui-layout` 写）。
- 这台设备：`pol.city`（`apps/web` 记下的城）、`pol.langs`、`pol.l10n-os` / `pol.l10n`（`@pol/locale` 存的译文）、`pol.city-seed`、`pol.visits`、`pol.landed-day`；会话里 `pol.boot-retry`。V0.2 的 `sibian-os:*` 只在新键没有时读一次，语言的选择、来访次数不丢。
- 语言：和 `@pol/locale` 一样，没选过语言的人跟随浏览器的语言（zumind 0185），`pol.langs` 是空列表时是选了「跟随浏览器」，也一样；落地页自己带着这几句的英文（`BOOT_DICTS`），浏览器的语言没有这几句时用英文。
- 事件：`pol:l10n`（`@pol/locale` 换了译文）；性能标记 `pol:landing`、`pol:landed`（水钟读）。

## 为什么手写 DOM、不用 React

它在 React 树挂上之前画，入口脚本还没下载完就要盖住白屏，所以只用画布和几行 DOM，不依赖框架。`check:ui` 的 `hand-dom` 只管壳的页面（`packages/client/`、`apps/web/src/`）；落地页不是页面，是启动前的一层，所以放在 `packages/landing`，不放 `packages/client`，也不用豁免。
