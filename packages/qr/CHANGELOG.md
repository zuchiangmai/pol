# @pol/qr

这个包自己管版本（semver），和别的包无关。

## 0.1.3 — 2026-11-24

- 将入口 `src/index.js` + `src/index.d.ts` 转为严格 TypeScript（`src/index.ts`），仅保留第三方 `vendor/*.js`；纳入 Biome 检查。

## 0.1.2 — 2026-11-24

- 记住上次所用镜头的键从 `sibian-os:camera` 改为 `pol.camera`，新键没有时回退读取旧键（zumind 0170）。

## 0.1.1 — 2026-11-24

- 改从 `@pol/locale/words` 引入文案域，不再依赖 `@pol/ui`；行为不变。

## 0.1.0 — 2026-11-24

- 新包：从 `@pol/ui` 拆出二维码生成、图片扫码（`jsQR`）与相机取景框，原样搬，行为不变。
