# @pol/cli

这个包自己管版本（semver），和别的包无关。0.1.0 之前的改动都算 0.0.x，不再逐条补记。

## 0.1.11 — 2026-11-21

- 组合测试 `test/notes.test.tsx`：经装载器起 `page` profile、断网，日志（`ui-notes`）写一条出现在列表里、标「未发送」，卸掉这一行就没了；没人登记的地址画「找不到这一页」；V0.2 应用的旧地址先说没装，装上以后换成那个应用的页（P2）。

## 0.1.10 — 2026-11-21

- `test/layout.test.tsx`：`/push` 的页是出品自己的界面插件登记的（键 `push`），测试的模块表加上 `@pol/app-push`。

## 0.1.9 — 2026-11-21

- `test/root.test.tsx`：没有身份时桌面上不盖东西；人点过以后写一条记录，弹出要身份的弹纸，关掉后写入以 `auth` 被拒，点「新建身份」去 `/new`；页面自己写的不问。换语言那一条改看护照磁贴的字。

## 0.1.8 — 2026-11-20

- 组合测试 `test/samples.test.tsx`：布告栏、水钟经装载器装上、卸掉、断网写（P0b）。

## 0.1.7 — 2026-11-20

- 新的组合测试 `test/layout.test.tsx`：经装载器起 `page` profile，换页和后退（滚动位置）、同源链接、旧地址和城的前缀、登记了地址的插件卸了地址就对不到页、保留名、根上的 `usePanelInfo` 和 `go`、`ui-theme` 的 sprite、断网启动、`ui-layout` 起不来就不启动。`test/page.test.tsx` 的模块表改用 `pageModules`。

## 0.1.6 — 2026-11-20

- 加 profile `page`（`base`、`device`、`page` 三层），设备页面起它；不画页面的地方仍起 `device`。新的组合测试 `test/page.test.tsx`：经装载器起 `page`，根上的 `slots` 是 dsh 的注册表；应用交的视图画出来，应用卸了就消失；没打开的位置不让放；`ui-renderer` 那一行起不来时启动失败；登记时写了 `locale` 的组件换语言后拿到新的 `t`，`ctx.locale` 发 `locale/change`；断网照样起得来。

## 0.1.5 — 2026-11-20

- 测试：主机挂的接口里不再有 `pol-log`（zumind 0158）。

## 0.1.4 — 2026-11-19

- 测试：开发 profile 的接口清单多了 `pol-log`（城的日志，zumind 0148）。

## 0.1.3 — 2026-11-19

- 测试：开发 profile 的接口清单多了 `pol-near`、`pol-near/`。

## 0.1.2 — 2026-11-18

- 测试：主机和目录都不回答时，设备从自己的 profile 启动，必需行全部激活，不等网络（zumind 0143）。

## 0.1.1 — 2026-11-18

- 测试：开发 profile 的接口清单多了 `pol-garden/`。

## 0.1.0 — 2026-11-18

- 第一个独立版本。pol 命令和随它发布的 profile；只经 profile 启动。
