# @pol/ui-theme

这个包自己管版本（semver），和别的包无关。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-theme`，照 dsh 的 `ui-theme`：服务 `ctx.theme`，`getTheme()` 给出现在是明还是暗（`preference`、`active.colorScheme`、`revision`，字段名照 dsh），跟着系统和 `<html data-theme>`，变了发 `theme/change`；把图标的 sprite（`icons.ts`）、V0.2 的图的 sprite 和每张图的底色（`art.ts`）放进页面，卸了就拿走。这几样以前是 `apps/web/src/main.ts` 的三行。
