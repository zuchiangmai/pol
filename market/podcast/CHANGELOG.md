# Changelog

## 0.1.4 — 2026-11-26

- Decouple `ctx.garden.mine()` from `loadLocal()` and derive `loaded` from local projection readiness instead of `city.loaded` so the studio opens immediately when the host hangs.

## 0.1.3 — 2026-11-25

- Namespace all Podcast studio CSS classes under `.pcast-*` so `@pol/app-pod`'s `.pod-*` styles cannot collide with the top stage bar or Publish segmented tabs, and tighten side-pane segmented tab padding so English tab labels fit on one row.

## 0.1.2 — 2026-11-25

- Use a deterministic initial seed draft key (`ep-seed-1`) and automatically collapse duplicate untouched `E1` seed drafts on load; prevent long localized show-settings labels from wrapping inside the left rail footer button.

## 0.1.1 — 2026-11-25

- Adopt full-viewport `.frame` studio layout, move the `podcast.host` slot exclusively into the wide Publish hub, open empty episodes directly on Capture, and expand split-pane spacing and mobile drawer ergonomics.

## 0.1.0

- Add `@pol-market/podcast` local-first podcast studio: dedicated hardware and device mic multitrack capture, non-destructive transcript and waveform editing, device-side `-16 LUFS` loudness mastering with embedded ID3 chapters, and Podcasting 2.0 multi-platform RSS publishing.
