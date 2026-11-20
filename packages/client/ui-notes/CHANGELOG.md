# @pol/ui-notes

这个包自己管版本（semver），和别的包无关。

## 0.1.0 — 2026-11-20

- 新包。行 `ui-notes`（授权只有 `pol/note` 一种记录）。从 `apps/web` 原样搬来、这一期不重写的手写 DOM：日志（`/notes`，原 `main.ts` 的 `notes` 和 `notes.ts`；正在写的字记在插件里，不是模块变量）；找不到的页、旧版的地址、还没装的应用（`missing.ts`，原 `shell/pages.ts`），作为 `main` 里的 `shell.missing` 一项，`ctx.layout` 答不出一个地址时画它。经 `@pol/ui/dom-page` 登记。测试跟着搬；「从旧地址去工坊、装好了回去」的那条随 `cameForApp` 搬到 `@pol/ui`。
