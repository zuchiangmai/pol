# @pol/ui-desk

这个包自己管版本（semver），和别的包无关。

## 0.1.1 — 2026-11-21

- 没有身份时桌面就是访客的桌面，上面不盖欢迎层；要签东西时由 `ui-identity` 问（负责人 2026-11-20：「改成需要時才問」）。旧版留下身份的人照旧先去升级页（`identity.toUpgrade()`）。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-desk`。从 `apps/web` 原样搬来、这一期不重写的手写 DOM：桌面（`/`，原 `main.ts` 的 `home`、`top`、`tile`、`appTiles`、`addTile`，`home.apps` 的数据树还由 DOM 渲染器画），磁贴上的标记（`marks.ts`、`tiles.ts`、`tiles.css`，原 `shell/desk.ts`、`shell/tiles.ts`）。没有身份时桌面在 `ui-identity` 的欢迎底下。经 `@pol/ui/dom-page` 登记进 `main`；应用装卸改名、应用在磁贴上说的话、本人在城里的身份、城名、语言变了，只让桌面自己重画，停在原来的滚动位置。测试跟着搬。
