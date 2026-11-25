# @pol/bundle-page

这个包自己管版本（semver），和别的包无关。

## 0.1.36 — 2026-11-25

- 页面行与 `pageModules` 由 `app-pod-ui`（`@pol/app-pod/client`）更名为 `app-vault-ui`（`@pol/app-vault/client`）。

## 0.1.35 — 2026-11-25

- 页面模块表注册工坊应用「播客」（`@pol-market/podcast/client`）与「播客 R2 托管」（`@pol-market/podcast-r2/client`）。

## 0.1.34 — 2026-11-25

- 新增行 `app-pod-ui`（`@pol/app-pod/client`，Pod 界面插件）并在 `pageModules` 注册。

## 0.1.33 — 2026-11-25

- 页面模块表注册工坊应用「空间」的界面插件 `@pol-market/spaces/client`。

## 0.1.32 — 2026-11-25

- 页面模块表注册工坊应用「发布」的界面插件 `@pol-market/post/client`。

## 0.1.31 — 2026-11-24

- `locale` 行改为指向 `@pol/locale`，并在模块表注册 `@pol/locale`；行为不变。

## 0.1.30 — 2026-11-22

- `package.json` 列出代码里用到、原来没写的包：`@pol-market/archive`、`@pol-market/curate`、`@pol-market/echo`、`@pol-market/embassy`、`@pol-market/events`、`@pol-market/garden`、`@pol-market/health`、`@pol-market/health-desk`、`@pol-market/live`、`@pol-market/local`、`@pol-market/plaza`、`@pol-market/sola`、`@pol-market/tape`、`@pol/app-hall`、`@pol/app-log`、`@pol/app-passport`、`@pol/app-services`、`@pol/upgrade`。只是补写，装的东西不变（都由别的包带着装上）。

## 0.1.29 — 2026-11-21

- 页面的模块表加上健康的界面插件 `@pol-market/health/client`。

## 0.1.28 — 2026-11-21

- 加一行 `ui-tree`（`@pol/ui-tree/client`）：装着的应用没有自己的页时画它的数据树，默认开；模块表跟上。

## 0.1.27 — 2026-11-21

- 加一行 `garden-ui`（`@pol/garden/client`）：居民的页 `/@名字`，默认开；模块表跟上。

## 0.1.26 — 2026-11-21

- 加升级引导的界面插件一行 `upgrade-ui`（`@pol/upgrade/client`，跟着设备的 `upgrade` 行提供的 `model.upgrade` 起）和模块表的一项。

## 0.1.25 — 2026-11-21

- 加设置的界面插件一行 `app-hall-ui`（`@pol/app-hall/client`）和它的模块。

## 0.1.24 — 2026-11-21

- 加 `app-workshop-ui` 一行（`@pol/app-workshop/client`，工坊的界面插件，跟着设备的 `app-workshop` 起）和模块表的一项。

## 0.1.23 — 2026-11-21

- 加一行 `app-log-ui`（`@pol/app-log/client`，日志的界面插件，等设备那一行 `app-log` 交出 `model.log` 才起来），模块表加上它。

## 0.1.22 — 2026-11-20

- 模块表 `pageModules` 加一项 `@pol-market/tape/client`（录制的界面插件）：名册装上录制时在它旁边加界面那一行。

## 0.1.21 — 2026-11-20

- `pol-page` 的 `ui-desk` 一行的模块换成 `@pol/ui-desk/client`（桌面照 dsh 式重写以后的界面插件），模块表跟着换。

## 0.1.20 — 2026-11-20

- 模块表 `pageModules` 加一项 `@pol-market/live/client`（现场的界面插件）：名册装上现场时在它旁边加界面那一行。

## 0.1.19 — 2026-11-21

- 模块表 `pageModules` 去掉 `@pol-market/sleep/client`：负责人 2026-11-21 定睡眠不做了（zumind 0167），它的界面插件随应用一起删掉。

## 0.1.18 — 2026-11-21

- 模块表 `pageModules` 加一项 `@pol-market/plaza/client`（广场的界面插件）：名册装上广场时在它旁边加界面那一行。

## 0.1.17 — 2026-11-21

- 模块表 `pageModules` 加一项 `@pol-market/garden/client`（园地的界面插件）：名册装上园地时在它旁边加界面那一行。

## 0.1.16 — 2026-11-21

- 模块表 `pageModules` 加一项 `@pol-market/curate/client`（策展的界面插件）：名册装上策展时在它旁边加界面那一行。

## 0.1.15 — 2026-11-21

- 加出品的界面插件一行 `app-push-ui`（`@pol/app-push/client`）和它的模块；依赖加 `@pol/app-push`。

## 0.1.14 — 2026-11-21

- 模块表 `pageModules` 加一项 `@pol-market/embassy/client`：大使馆照 dsh 式重写后的界面插件，随页面发布。

## 0.1.13 — 2026-11-21

- 模块表 `pageModules` 加一项 `@pol-market/sola/client`（Social Layer 的界面插件）：名册装上 Social Layer 时在它旁边加界面那一行。

## 0.1.12 — 2026-11-21

- 模块表 `pageModules` 加一项 `@pol-market/sleep/client`（睡眠的界面插件）：名册装上睡眠时在它旁边加界面那一行。

## 0.1.11 — 2026-11-21

- 加一行 `app-passport-ui`（`@pol/app-passport/client`，护照的界面插件），模块表加同名一项：设备的 `app-passport` 交出模型以后它起来，把本子登记进 `main`。

## 0.1.10 — 2026-11-21

- 模块表 `pageModules` 加一项 `@pol-market/echo/client`（回声的界面插件）：名册装上回声时在它旁边加界面那一行。

## 0.1.9 — 2026-11-21

- 模块表 `pageModules` 加一项 `@pol-market/health-desk/client`（健康服务台的界面插件）：名册装上健康服务台时在它旁边加界面那一行。

## 0.1.8 — 2026-11-21

- `ui-identity` 一行的模块换成 `@pol/ui-identity/client`：它起身份服务，并在页面上登记没有身份时问人的那张弹纸。

## 0.1.7 — 2026-11-21

- `pol-page` 的 `ui-layout` 一行的模块换成 `@pol/ui-layout/client`（占 `root`）；加 `ui-city`、`ui-identity`（只授权 `garden/name`）、`ui-desk`、`ui-notes`（只授权 `pol/note`）四行和它们的模块（P1b）。

## 0.1.6 — 2026-11-21

- 模块表 `pageModules` 加一项 `@pol-market/events/client`（活动的界面插件）：名册装上活动时在它旁边加界面那一行。

## 0.1.5 — 2026-11-21

- 模块表 `pageModules` 加一项 `@pol-market/local/client`：在地传输照 dsh 式重写后的界面插件，随页面发布。

## 0.1.4 — 2026-11-20

- 模块表 `pageModules` 加一项 `@pol-market/archive/client`（档案馆的界面插件）：名册装上档案馆时在它旁边加界面那一行。

## 0.1.3 — 2026-11-20

- `pol-page` 加一行 `app-services-ui`（`@pol/app-services/client`，设置里的「服务」一节），模块表 `pageModules` 跟着加一项；它等设备那一行 `app-services` 交出模型才起来。

## 0.1.2 — 2026-11-20

- 新出口 `@pol/bundle-page/modules`：页面带着的、pol 发布的应用的界面插件（布告栏、水钟），给模块表（P0b）。

## 0.1.1 — 2026-11-20

- `pol-page` 加两行，照 dsh 的名字：`ui-theme`（`@pol/ui-theme`）和 `ui-layout`（`@pol/ui-layout`）。新出口 `@pol/bundle-page/modules`：`pol-page` 各行的模块表 `pageModules`（含 `@pol/ui/modules` 的 `uiModules`），页面和测试都用它。

## 0.1.0 — 2026-11-20

- 新建组合包 `pol-page`：设备页面在 `pol-device` 之上的三行，照 dsh 的名字：`ui-renderer`（`@pol/ui/renderer`，渲染器挂上根）、`locale`（`@pol/ui/locale`，语言）和 React 层 `ui`（`@pol/ui`）。由 profile `page` 叠上；不画页面的地方仍起 `device`。
