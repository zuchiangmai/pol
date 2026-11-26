# @pol/bundle-device

这个包自己管版本（semver），和别的包无关。0.1.0 之前的改动都算 0.0.x，不再逐条补记。

## 0.2.38 — 2026-11-26

- 默认设备树安装统一内核服务行 `pod`（`@pol/pod`，授予 `me/box` 签名权限以同步漫游城邦列表）并在 `deviceModules` 注册；`data-health` 行显式配置 `attachToPod: false`，将健康应用本地空间与个人 Pod 彻底隔离。

## 0.2.37 — 2026-11-25

- 默认设备行与 `deviceModules` 由 `app-pod`（`@pol/app-pod`）更名为 `app-vault`（`@pol/app-vault`，数据舱）。

## 0.2.36 — 2026-11-25

- 新增默认行 `app-pod`（`@pol/app-pod`，Pod 个人数据舱）并在 `deviceModules` 注册。

## 0.2.35 — 2026-11-25

- 为 `app-workshop` 行补充 `app/desk` 签名授权，供协调者在大使馆「本城的应用」中切换首页显示状态。

## 0.2.34 — 2026-11-24

- 默认行 `views` 改指向独立插件包 `@pol/views`，并在 `deviceModules` 注册。

## 0.2.33 — 2026-11-24

- 默认行 `apps` 与 `roster` 改指向独立插件包 `@pol/apps` 与 `@pol/apps/roster`，并在 `deviceModules` 注册。

## 0.2.32 — 2026-11-24

- `places` 行改为指向 `@pol/places`（行 id 与默认配置不变），并加入模块表；行为不变。

## 0.2.31 — 2026-11-24

- `near` 行改为指向 `@pol/near/device`（行 id 与默认配置不变），并加入模块表；行为不变。

## 0.2.30 — 2026-11-24

- `names` 行改为指向 `@pol/names`（行 id 不变），并新增 `./modules` 出口提供设备组合包的模块表；行为不变。

## 0.2.29 — 2026-11-21

- 升级一行的授权去掉 `tape/part`、`tape/text`、`tape/mark`、`tape/speaker`、`tape/translation`、`tape/turn`：一段录音只剩一条 `tape/take`。

## 0.2.28 — 2026-11-21

- 门（`views`）开着的位置去掉 `person.page`：「未找到花园」改由 `@pol/garden` 的界面插件画。

## 0.2.27 — 2026-11-21

- 门（`views`）开着的位置去掉 `passport.page`：护照的数据树后备页删了，没有东西往里放过。

## 0.2.26 — 2026-11-21

- 注释：日志和设置的地址由它们自己的界面插件登记。

## 0.2.25 — 2026-11-21

- 升级那一行的签名许可照 0168 的类型清单。

## 0.2.24 — 2026-11-21

- `views` 一行的 `open` 去掉 `workshop.page`：工坊不再画数据树。

## 0.2.23 — 2026-11-21

- `views` 一行不再打开 `push.page`：出品的页由它的界面插件画（`app-push-ui`），数据树的页删了。

## 0.2.22 — 2026-11-21

- `pol-device` 多一行 `registration`（`@pol/device/registration`）：身份不在目录里时重新注册，注册好之前不往城里发。

## 0.2.21 — 2026-11-21

- `views` 一行不再打开 `settings.pages`：没有谁往里放，也没有谁画（设置整页早已由 `app-hall` 的视图画）。

## 0.2.20 — 2026-11-21

- 升级那一行可以签 0166 的新类型和 `me/box`。

## 0.2.19 — 2026-11-20

- `roster` 行的签名许可改成 `me/box`（zumind 0164）。

## 0.2.18 — 2026-11-20

- 加一行 `names`（`@pol/device/names`，`ctx.names`）（P0b）。

## 0.2.17 — 2026-11-20

- 设备多一行 `roster`（`@pol/device/roster`），许可是签 `id/sealed`：本人对应用的选择跟着人走（zumind 0163）。

## 0.2.16 — 2026-11-20

- `upgrade` 一行的授权多了 `city/role`（自动申请入城）和本机数据 `upgrade/steps`（升级的步骤表）。

## 0.2.15 — 2026-11-20

- 插槽服务那一行改名 `views`（`@pol/device/views`）。

## 0.2.14 — 2026-11-20

- `upgrade` 一行的授权加上 `pod/show`、`pod/episode`。

## 0.2.13 — 2026-11-20

- `upgrade` 一行的授权加上 `site/page`、`site/index`、`garden/name`。

## 0.2.12 — 2026-11-20

- 加一行 `places`（`@pol/device/places`）。

## 0.2.11 — 2026-11-19

- 新增行 `near`（`@pol/device/near`，同网）：授权只有 `keys.types: ["near/card"]`，签它自己的名片。应用要用，自己那一行另要 `near.topics`。

## 0.2.10 — 2026-11-19

- `upgrade` 一行的授权加上录音和档案馆文件的类型（`tape/take`、`tape/part`、`tape/text`、`tape/mark`、`arc/file`）：转换已经在出这几种，没有授权的话录的人升级时签不了。

## 0.2.9 — 2026-11-19

- `upgrade` 一行的授权跟着 `@pol/upgrade` 的 `WRITES`：加上 `ev/hosts`、`ev/ok` 和 Social Layer 的 `sola/auto`、`sola/follow`、`sola/rule`、`sola/bind`、`sola/pick`、`sola/skip`、`sola/account`。

## 0.2.7 — 2026-11-19

- 新增行 `upgrade`（`@pol/upgrade/device`）：本人设备上从 V0.2 升级，授权写 `@pol/upgrade` 的 `WRITES` 那几种；旧城号从城的 `v02/roster` 读。

- 新增行 `app-log`（`@pol/app-log`，日志）和 `app-hall`（`@pol/app-hall`，设置的语言与数据）。

## 0.2.6 — 2026-11-19

- 新增行 `files`（`@pol/device/files`）：应用的文件，先存本机，再送本城。

## 0.2.5 — 2026-11-18

- 新增行 `link`（`@pol/device/link`）和 `sync`（`@pol/device/sync`）；`store` 行的配置去掉 `origin`，主机的地址写在 `link` 行。

## 0.2.4 — 2026-11-18

- 发布和撤下应用（`app/listing`、`app/withdrawal`）也不再弹确认框（zumind 0142 的修订）。每次要本人点头的只剩 `cap/grant`。名单仍是 `keys` 一行的配置，哪一层想问可以加回去。

## 0.2.3 — 2026-11-18

- 签 `city/role`（申请入城、准入、任免、离开）不再弹确认框（zumind 0142）。每次要本人点头的只剩 `cap/grant`、`app/listing`、`app/withdrawal`。

## 0.2.2 — 2026-11-18

- 设备 profile 新增 `garden` 一行（`@pol/garden/device`），插槽多开一个 `person.page`。

## 0.2.1 — 2026-11-18

- 设备 profile 新增 `city`、`clock`、`random` 三行，插槽多开一个 `app.page`。

## 0.2.0 — 2026-11-18

- 加「出品」一行（@pol/app-push，签 app/listing、app/withdrawal），开放 push.page 插槽。
- 工坊一行不再能签 app/listing。
- app/listing、app/withdrawal 进 sensitive：每次要本人确认。

## 0.1.0 — 2026-11-18

- 第一个独立版本。设备内核的行、健康组、引导组应用（服务、工坊、护照）。
