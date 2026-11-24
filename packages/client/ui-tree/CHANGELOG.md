# @pol/ui-tree

这个包自己管版本（semver），和别的包无关。

## 0.1.9 — 2026-11-25

- 应用数据树页在子地址（如 `/notes/42`）时顶栏改用 `city.bar` 的 `goBack` 显示返回按钮，应用首页仍为应用切换器。

## 0.1.8 — 2026-11-25

- 应用界面插件等待新模型期间不再渲染「正在打开…」文字，改为 `<PageSkeleton>` 静默骨架。

## 0.1.7 — 2026-11-24

- 从 `@pol/views` 引入 `ViewService` 类型。

## 0.1.6 — 2026-11-24

- 从 `@pol/apps` 引入 `AppsService` 与 `AppStatus` 类型。

## 0.1.5 — 2026-11-24

- 语言、词典与权限文案改从 `@pol/locale` 引入；行为不变。

## 0.1.4 — 2026-11-24

- 改从 `@pol/ui-kit/tree` 引入 `TreeView`；行为不变。

## 0.1.3 — 2026-11-24

- 改从 `@pol/contract/routes` 引入 `APP_PAGE`/`decodedRest`，顶栏属性类型改取 `@pol/ui` 的 `ShellFactories`，不再引用 `@pol/ui-city` 或 `@pol/ui-layout` 代码；行为不变。

## 0.1.2 — 2026-11-22

- 界面插件的测试改用新包 `@pol/page-testing` 的 `framed`（原来是 `@pol/ui-layout/testing`），写进 `devDependencies`；只改测试。

## 0.1.1 — 2026-11-22

- 数据树的类型和 `v` 改从契约包 `@pol/contract/view` 取（原来在设备内核），行为不变。

## 0.1.0 — 2026-11-21

- 新包，页面的行 `ui-tree`（`@pol/ui-tree/client`，默认开）：装着的应用在 `main` 里没有自己的页时，画它放进门上 `app.page` 的数据树，上面是外壳的顶栏（城的 `city.bar`）和城的那条线（`city.line`）；应用没起来、界面在等新的包、没有页、没有装，各说一句（「无法打开：…」「正在打开…」「{版本} 多要了授权，等你同意」「这个应用没有页面。」「没有装这个应用。」）。地址 `/app/<ID>` 由它登记（键 `shell.app`，`ui-layout` 的 `APP_PAGE`）。数据树在应用登记或说变了、名册变了、换了语言、一次回调做完时重画。原来这些都在 React 层（`@pol/ui` 的 `pages/index.tsx`），代码原样搬来，行为不变。
