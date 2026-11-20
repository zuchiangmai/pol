# @pol/ui-city

这个包自己管版本（semver），和别的包无关。

## 0.1.2 — 2026-11-21

- 只有本人能把身份注册回来时（`<html data-held="unregistered">`），按城名旁的「身份未注册」、按城的面板里那一行、按要城答复的按钮（`.net`，如「申请加入」），都不做原来的事，改成请内核去问本人（`ctx.registration.need()`）；城的面板先收起。写在原有的点击拦截里，没有加手写 DOM；城的面板那一行这时多一个类 `held`。

## 0.1.1 — 2026-11-21

- 城名旁的字认得「身份不在目录里」（`ctx.sync.status()` 的 `held`）：要本人给恢复密钥时说「身份未注册」（红色，`tone: "bad"`），不再说「正在发送 N 项」，因为那时什么都不送；设备自己在重新注册时，超过一秒半说「正在 PLC 注册」。城的面板那一行说「身份未注册 · N 项未发送」。顶栏下那条线这时不往城的方向走。`<html>` 上多了 `data-held`，记录上的标记照它显示「未发送」。离线时照旧只说「离线」。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-city`，照 dsh 的 `ui-session` 的分工、pol 自己的实现：把这一页显示的城装成 dsh 的会话作用域（`installScope("session", …)`），键是城的 DID，没有城时不绑定；会话作用域里的位置拿到 `cityId`。根上的 `useCity` 由它提供（原来在 `@pol/ui` 的标准钩子里），名字是外壳显示的城名（主机的话，核过城自己签的名片以后换成签的）。服务 `ctx.uiCity`。
- 从 `apps/web` 原样搬来、这一期不重写的手写 DOM：城的状态词、状态行和城的面板（`status.ts`，原 `city-status.ts`；面板经 `@pol/ui/dom-page` 放进 `shell.overlay`，不再自己挂到 `body`），城的列表（`cities.ts`，原 `shell/cities.ts`），外壳的顶栏、页面框、应用的标记（`chrome.ts`，原 `main.ts` 的 `bar`、`v2page`、`dotOf`、`sprite`、`sigilOf`、`markOf`），本人在这座城的身份和职务的重读、城签的名字和说明的核对、别的城的站点带来的城、旧页面记下的城（原 `main.ts`）。有变化时发 `ui-city/standing`、`ui-city/named`，只让在意的页自己重画。测试跟着搬（`status.test.ts`、`status-quiet.test.ts`、`cities.test.ts`）。
