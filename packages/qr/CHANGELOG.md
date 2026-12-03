# @pol/qr

This package manages its own semver independently of other packages.

## 0.1.4 — 2026-11-26

- Bundle a self-contained camera viewfinder stylesheet `qr.css` (`@layer parts`) to fix broken scanner frame, camera button, and status caption styling inside portal sheets after `.v02` global styles were retired.

## 0.1.3 — 2026-11-24

- Convert `src/index.js` + `src/index.d.ts` into strict TypeScript (`src/index.ts`), retaining plain JS only for third-party `vendor/*.js` and enabling Biome checks.

## 0.1.2 — 2026-11-24

- Migrate the last-used camera storage key from `sibian-os:camera` to `pol.camera`, falling back to the legacy key when unset (zumind 0170).

## 0.1.1 — 2026-11-24

- Import localized strings from `@pol/locale/words` instead of `@pol/ui`; no behavior change.

## 0.1.0 — 2026-11-24

- New package: extract QR code generation, image QR decoding (`jsQR`), and the camera viewfinder from `@pol/ui` verbatim with no behavior change.
