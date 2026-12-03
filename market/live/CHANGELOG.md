# Live

## 0.1.25 — 2026-11-26

- Replace `slice.settled()` with `localReady(slice)` in interactive actions so a stalled host never blocks live Q&A or voting.

## 0.1.24 — 2026-11-26

- Tighten the plugin export allowlist in `src/index.ts`, removing extraneous value exports.

## 0.1.23 — 2026-11-26

- Remove legacy `.v02` class dependencies from the "Save to Archive" portal sheet, adding self-contained `.lv-pick` and `.lv-sheet-*` styles.

## 0.1.22 — 2026-11-25

- Check whether Live is enabled on the event (`ev/event.live === true`) across the Live list, room page, pre-event thoughts, post-event replay, and write actions, hiding disabled events by default and showing "Live is not enabled for this event" on direct visits.

## 0.1.21 — 2026-11-24

- Connect the top bar to the shell factory slots `city.bar` and `city.line` (with `PageBar` fallback), remove the custom back-to-desk button and city badge, and update screen snapshots.

## 0.1.20 — 2026-11-24

- Clear Biome React rule exemptions (complete hook dependencies, remove array-index keys, and avoid defining nested components/hooks inside components) with no visual or behavioral changes.

## 0.1.19 — 2026-11-24

- Migrate `live.ts` to the pure incremental fold unit `liveUnit` and `derive()`, adding `checkUnit()` order-independence unit tests.

## 0.1.18 — 2026-11-24

- Drive refreshes in `live.ts` via `ctx.projections.register(sliceUnit(...))` and `ctx.city.source`, removing wildcard `ctx.store.watch({})`.

## 0.1.17 — 2026-11-24

- Import locale helpers, dictionaries, and permission copy from `@pol/locale`; no behavioral changes.

## 0.1.16 — 2026-11-22

- Switch client plugin tests to `framed` from the new `@pol/page-testing` package (previously `@pol/ui-layout/testing`) and add it to `devDependencies`; test-only change.

## 0.1.15 — 2026-11-22

- Declare previously implicit direct dependencies in `package.json`: `@pol/ui`, `@pol/ui-kit`, `cordis`, `lucide-react`, and `react`. Manifest-only change; installed packages remain identical (previously pulled in transitively).
- Declaring `react` enables Biome's React rules for this package, surfacing 1 existing violation (incomplete/extra effect dependencies or array-index keys). Keep those rules disabled for this package in `biome.json` temporarily (matching prior behavior) and remove the override once fixed.

## 0.1.14 — 2026-11-22

- Pause 200 ms (`pause` on the clock) between consecutive re-reads when city records arrive in batches while a read is already in flight, keeping click interactions responsive.

## 0.1.13 — 2026-11-21

- Update screen snapshots to match the new city status design: "Unsent" and "Sending" badges on records now carry the mini city signpost (`Unsent` in `@pol/ui-kit`).

## 0.1.12 — 2026-11-21

- Import `@pol/ui-kit/kiln.css` directly in the page for Workshop-designed `.btn` and `.field` input styles (previously loaded globally via `kiln.css` in `apps/web`).

## 0.1.11 — 2026-11-21

- Declare Live's own record types (`src/types.ts`, zumind 0168).

## 0.1.10 — 2026-11-20

- Refactor the model layer to expose a single `dsh`-style model to the page: one source holding the city, current user, calendar events, and each event's live room state (thoughts, upvotes, hidden items, seats, and AI-synthesized room viewpoints with status), preserving object references for unchanged slices and reading local storage only when records change; posting thoughts, upvoting, hiding, restoring, pre-event posting, saving to Archive, viewing viewpoints, and polling all operate as actions keyed by event ref. Remove the `definePage` data page and legacy view `api`, updating model tests to drive the model directly.
- Add Live's own client plugin `@pol-market/live/client` (`src/client/`, `dsh`-style React): register the page on `main` (key `live`), mount "Thoughts" and post-event replay into the event-page slots `events.says` and `events.live`, and mount the curation row into `curate.review` with unchanged slot names and owner props; convert the "Save to Archive" modal from raw HTML strings to `Sheet` from `@pol/ui-kit`; run the 30-second ticker and 10-second active room-viewpoint watcher inside `apply` (pausing when hidden). Every screen renders character-for-character identical HTML with unchanged visuals, copy, and classes, while unused caption styles are removed.
- Remove unreachable live captions and the "Recording" badge: streaming transcription is not provided by the city, so reading `tape/take` and `tape/part` solely for that badge is dropped as well. Remove the unused anonymous-post parameter and rejection message since pseudonymous posting is not supported.

## 0.1.9 — 2026-11-20

- Stop re-validating the required `text` field on AI responses since the device kernel already verifies it; no behavioral changes.

## 0.1.8 — 2026-11-20

- Switch to `ctx.views` after Pol's legacy slot service was renamed to `views`. Bundles built against older Pol versions no longer run on new Pol and must upgrade to this release.

## 0.1.7 — 2026-11-20

- Localize app error messages into the viewer's language, replacing developer-facing English strings that exposed raw record types with translated product copy across all locales. Show "Loading…" before Live finishes its initial read instead of flashing "No ongoing events right now".

## 0.1.6 — 2026-11-20

- Show the thought composer only to users permitted to post, remove the unsupported "Anonymous" option, and localize rejection messages in the viewer's language.

## 0.1.5 — 2026-11-20

- Add `"desk": false` to the manifest so Live omits a Desk tile and opens from event pages just like V0.2, replacing the hardcoded check in the shell.

## 0.1.4 — 2026-11-19

- Install by default when bundled with Pol (matching V0.2's rule for built-in apps without `default: false`); city coordinators can disable it in Workshop.

## 0.1.3 — 2026-11-19

- Synthesize "Room" viewpoints via the city's optional AI service (`svc.ai`), matching V0.2 `server/liveview.py` for prompts, sampled thoughts (half top-upvoted and half newest when over 200), incremental merging (preserving viewpoint numbers and colors), and staleness thresholds. Whereas V0.2 queried from the server and signed as the city, Pol queries from the host's or moderator's device and signs a `live/view` record keyed by the event, rendering the latest host/moderator-signed snapshot while other attendees' devices only read. Show "Viewpoint synthesis not enabled" when the city has no AI service.
- Allow including the synthesized "Room" summary when saving to Archive (matching V0.2 formatting: viewpoint title, headcount, one-line summary, top three thoughts, undecided count, and consensus).
- Show "Recording" as in V0.2 when a host or recorder has an unfinished recording active within the last 7 minutes (reading `tape/take` and `tape/part`), without live captions since the city does not stream transcripts.
- Read event time zone, visibility, host list, moderators, start/end/cancellation status, and agenda from shared event records.
- Default thought submissions to signed identity; keep the "Anonymous" toggle visible while explaining that pseudonyms are not yet available in Pol. Delegate internal links to the shell.

## 0.1.2 — 2026-11-19

- Render the V0.2 Live UI when the React layer is present: ongoing events, per-event "Write" (thoughts, upvotes, signed posting) and "Room" (seating), plus host moderation (hide/restore), pre-event prompts, and post-event saving to Archive. View API contract defined in `@pol/app-kit/views/live`.
- Keep entry points for not-yet-available capabilities—anonymous posting (requires pseudonyms), room viewpoint synthesis (requires city AI service), and live captions (requires transcription service)—and explain why when triggered.

## 0.1.1 — 2026-11-19

- Update the Desk tile to use this app's V0.2 artwork and background color (setting the image name in manifest `icon`).

## 0.1.0

- Initial release: post thoughts, upvote, and sort by newest or top upvotes in ongoing or upcoming events, with moderation hiding by hosts, curators, and coordinators; room viewpoint synthesis awaits the city AI service.
