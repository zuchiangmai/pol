# @pol/ui-kit

这个包自己管版本（semver），和别的包无关。

## 0.1.2 — 2026-11-20

- 日期框按 ↓ 进月历时经 `ref` 找月历里的那一天，不再查整个页面（`check:ui` 扫到 `packages/client/` 以后的 `dom-query`）。

## 0.1.1 — 2026-11-20

- 新出口 `./chevron`：页面返回的箭头，原来在 `@pol/ui/kit`。

## 0.1.0 — 2026-11-20

- 新包。pol 的部件库，照计划放在 `packages/client/`：V0.2 的 18 个部件（Radix 打底）和各自的样式、设计变量 `tokens.css`、`host.ts`、`zone-country.ts`，从 `packages/ui/src/v02/ui/` 搬来；「未送出」的标记 `Unsent`；内核画的 `Icon`、`Qr`、`Sigil`（从 `packages/ui/src/tree/figures.tsx`）；头像的画法 `avatar-art.ts` 和 DiceBear 的风格文件。一个部件一个出口（`@pol/ui-kit/button` 等），样式文件按 `@pol/ui-kit/<名>.css` 引。样子、类名、样式不变；为过仓库根的严格设置，可选的属性写明可以是 `undefined`，交给 Radix、cmdk、react-day-picker 的属性先去掉没有值的（`given.ts`），月历的翻月箭头挪到模块顶层，导入写全扩展名，格式按根的 140 列。头像的类型按形状写（`AvatarChoice`），不再引 V0.2 的名片模块。
