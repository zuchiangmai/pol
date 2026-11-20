# @pol/bundle-page

这个包自己管版本（semver），和别的包无关。

## 0.1.0 — 2026-11-20

- 新建组合包 `pol-page`：设备页面在 `pol-device` 之上的三行，照 dsh 的名字：`ui-renderer`（`@pol/ui/renderer`，渲染器挂上根）、`locale`（`@pol/ui/locale`，语言）和 React 层 `ui`（`@pol/ui`）。由 profile `page` 叠上；不画页面的地方仍起 `device`。
