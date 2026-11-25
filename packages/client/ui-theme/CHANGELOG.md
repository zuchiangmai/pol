# @pol/ui-theme

这个包自己管版本（semver），和别的包无关。

## 0.1.4 — 2026-11-25

- 加一张图 `health`（健康的应用图标，负责人 2026-11-25），底色 #EE6656。

## 0.1.3 — 2026-11-25

- `@layer tokens` 新增全局动效与按压设计变量（`--ui-ease-out`、`--ui-ease-in`、`--ui-ease-sheet`、`--ui-press-scale`）。

## 0.1.2 — 2026-11-24

- 从 `@layer` 声明中移除已退休的 `v02` 层。

## 0.1.1 — 2026-11-21

- 设计变量搬进这个包：`src/tokens.css`（城的 `--ui-*`、工坊设计的 `--bg`/`--ink`…、外壳的 `--fg` 和页面的明暗与字体，原来是 `apps/web` 的 `tokens.css` 和 `kiln.css`、`style.css` 开头的几段），在层叠层 `tokens` 里，由这一行的模块引入（`import "./tokens.css"`），出口 `@pol/ui-theme/tokens.css` 给要读它们的部件。文件开头写明页面的层的次序（`tokens, base, v02, parts`），各包自己的规则不进层。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-theme`，照 dsh 的 `ui-theme`：服务 `ctx.theme`，`getTheme()` 给出现在是明还是暗（`preference`、`active.colorScheme`、`revision`，字段名照 dsh），跟着系统和 `<html data-theme>`，变了发 `theme/change`；把图标的 sprite（`icons.ts`）、V0.2 的图的 sprite 和每张图的底色（`art.ts`）放进页面，卸了就拿走。这几样以前是 `apps/web/src/main.ts` 的三行。
