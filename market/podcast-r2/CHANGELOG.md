# Changelog

## 0.1.3 — 2026-11-26

- Extract `createR2Face` into `src/client/face.ts` so `src/client/index.ts` exports only `inject` and `apply`.

## 0.1.2 — 2026-11-25

- Align slot integration test selector with `.pcast-shell`.

## 0.1.1 — 2026-11-25

- Refine `podcast.host` card padding and enforce single-line non-wrapping action buttons (`white-space: nowrap`).

## 0.1.0

- Add `@pol-market/podcast-r2` companion plugin: direct S3 / Cloudflare R2 SigV4 static RSS publishing with Podping / Podcast Index notification, plus `4 MiB` chunked `AES-256-GCM` client-side encrypted raw stem backup.
