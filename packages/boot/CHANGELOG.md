# @pol/boot

这个包自己管版本（semver），和别的包无关。0.1.0 之前的改动都算 0.0.x，不再逐条补记。

## 0.2.12 — 2026-11-24

- 缩小 `REQUIRED` 必需名单（决定 0171 第 2 步）：设备名单移除 `views`、`apps`，页面名单移除 `ui`；这些默认安装插件启动失败时只记警告，不再以 `BootError` 阻断整棵树启动。

## 0.2.11 — 2026-11-24

- 从设备内核搬入行授权纯函数 `@pol/boot/grant`，从主机搬入 `TooLarge` 与 `readLimited` 到 `@pol/boot/http`；行为不变。

## 0.2.10 — 2026-11-24

- Node HTTP 辅助函数（`listen`、`Peer`、`CORS`、`problem`）从 `@pol/host` 搬进 `@pol/boot/http`，行为不变。

## 0.2.9 — 2026-11-20

- 页面的必需名单 `REQUIRED.page` 加 `locale`、`ui-city`，照 dsh 的 `requiredClientEntryNames`：渲染器没有会话作用域画不出来，条目要语言（P1b）。

## 0.2.8 — 2026-11-20

- `PolLoader.has(名字)`：模块表里有没有这一行的代码。启动审计不把只在等 `model.*` 的行（应用的界面插件）算作没起来（P0b）。

## 0.2.7 — 2026-11-20

- 页面的必需名单 `REQUIRED.page` 加 `ui-layout`。

## 0.2.6 — 2026-11-20

- `TreeKind` 加 `page`：设备页面的必需名单是设备的名单加 `ui-renderer` 和 React 层 `ui`；设备名单里的 `slots` 改成 `views`。

## 0.2.5 — 2026-11-19

- 在 SES 之前去掉不是本 realm 做的 `Temporal`：Chrome 157 自带的 `Temporal` 连同它的类都属于另一个 realm，`lockdown()` 报「unexpected Temporal __proto__」，设备页面起不来。pol 不用 `Temporal`；正常的 `Temporal` 照旧交给 SES。

## 0.2.4 — 2026-11-19

- 门面：应用的 `inject` 可以写成 `{ required, optional }`。Cordis 只等 `required`；`optional` 里的服务在应用读它时取，设备没有时是 `undefined`。

## 0.2.3 — 2026-11-19

- 设备的必需名单加上 `files`。

## 0.2.2 — 2026-11-18

- 设备的必需名单加上 `link` 和 `sync`。

## 0.2.1 — 2026-11-18

- 启动器记下每一行的模块对自己的说明（`about`：名字、一句说明、版本、页面地址）和它的 inject，`loader.describe(名)` 读出。
- 日志这一行有了 `about`。

## 0.2.0 — 2026-11-18

- sandbox：evaluateBundle，在隔间里求值代码包并交回它的导出，不套门面；loadInCompartment 改用它。

## 0.1.0 — 2026-11-18

- 第一个独立版本。从 profile 启动一棵 Cordis 树；模块提供者（@app/ 前缀）；SES 隔间。
