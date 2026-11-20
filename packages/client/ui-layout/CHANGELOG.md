# @pol/ui-layout

这个包自己管版本（semver），和别的包无关。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-layout` 的对象层，照 dsh 的 `ui-layout` 的名字和分工、pol 自己的实现：服务 `ctx.layout`。源 `panelInfo`（现在在哪：去掉城的前缀的路径、查询、`#`、对到的页的键和后面那一截、从哪里打开、第几次换页、回到哪里的滚动位置），两次变化之间是同一个引用，经 `ctx.slots.provideRoot` 成为根上的 `usePanelInfo` 和动作 `go`；`go(地址, { replace })`、`back()`；`history.state` 记 `{ from, y }`；同源链接的拦截和 `popstate`。页面用 `page()` 登记地址（登记它的插件卸了就没了），一个地址对到哪一页由它答；保留名是 `RESERVED_NAMES` 加登记的页占的第一段。旧地址的纯函数从 `apps/web` 原样搬来（`routes.ts`、`addresses.ts`、`back.ts`、`place.ts`，测试跟着搬），`appBase`、`appAt`、`leadOf` 多一个可选的保留名参数；`UiService` 的 V0.2 地址换算搬来成 `oldPath`、`addressOf`。这一期不画东西、不占 `root`。
