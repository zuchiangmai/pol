# `@pol/landing`

Pre-React boot landing overlay for `pol`: animates a bamboo-copter figure descending into the city while the page bundle boots (zumind 0170). Classified as `kit` in `scripts/check-deps.ts` (`KINDS`) with zero workspace dependencies.

## Entrypoints

| Subpath | Consumer | Role |
|---|---|---|
| `@pol/landing/boot` | `apps/web/index.html` (loaded before `src/main.ts`) | Starts the landing canvas on `#landing` (or paints solid background) |
| `@pol/landing` | `apps/web/src/main.ts` | `setBootProgress(0..1 \| "failed")` reports boot progress; `flyLanding()` replays on city switch |
| `@pol/landing/signals` | Read-only consumers | Reads/writes `data-pol-boot` and `data-pol-ready` on `<html>` |

## DOM & Storage Signals

- `<html>` attributes: `data-pol-boot` (boot progress or `"failed"`), `data-pol-ready="1"` (set by `@pol/ui-layout` on first page paint).
- `localStorage` / `sessionStorage`: `pol.city`, `pol.langs`, `pol.l10n-os` / `pol.l10n`, `pol.city-seed`, `pol.visits`, `pol.landed-day`, and session key `pol.boot-retry` (falling back once to legacy `sibian-os:*` keys so language preferences and visit counts carry over).
- Localization: follows browser language when `pol.langs` is unset or `[]` (zumind 0185), saying its English sources as they are, with built-in Simplified and Traditional Chinese (`BOOT_DICTS`) so a Chinese browser's first visit is in Chinese from its first frame.
- Events & marks: listens to `pol:l10n` and records performance marks `pol:landing` and `pol:landed` (read by `@pol-market/clock`).

## Why Canvas + Imperative DOM Instead of React

The overlay must paint before the main entry bundle finishes downloading to prevent blank white flashes, so it uses `<canvas>` and minimal DOM without React. Because it is a pre-boot `kit` package rather than a shell page under `packages/client/` or `apps/web/src/`, `check:ui`'s `hand-dom` rule requires no exemption.
