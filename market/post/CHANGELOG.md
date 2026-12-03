# @pol-market/post

This package manages its own semver independently of other packages.

## 0.1.14 — 2026-11-26

- Reconcile scheduled posts by resubmitting only drafts that the user actually scheduled and the host missed. Leave unsubmitted drafts sitting in a time slot (created via "+ New" with a preset time) untouched during reconciliation—neither submitting them nor marking them "Undelivered" or "Past due". Add an optional `submitted` flag on drafts, set when scheduling and cleared when unscheduling or duplicating; treat older saved drafts without this flag as never submitted.
- Continue writing receipts from single-link legacy host jobs created before per-post results were recorded, and keep drafts in the queue whenever a job has no receipt to write yet.
- Cancel legacy accountless scheduled jobs (created before multi-account support) alongside normal unscheduling, and remove them before rescheduling so changing the time no longer leaves a duplicate job that fires twice.
- Strip sent-segment progress and scheduling state when duplicating a draft so copies start fresh.
- Show which segment an unscheduled thread stopped on if interrupted mid-send, allowing the remaining segments to be sent.

## 0.1.13 — 2026-11-26

- Wait only for local device records (`localReady`) rather than initial host sync (`settled()`) before reconciling scheduled queues. Merging 0.1.12 behind `main` crossed with the new `no-market-settled` lint gate added the same day (forbidding `<unit>.settled()` in Workshop apps) and turned `main` CI red; the comment above that line already meant "records already on this device", and offline runs previously proceeded anyway. Note for follow-up verification: on an unsynced device, a receipt present on the host but not yet synced locally may be written again with identical content, and a receipt withdrawn on another device could potentially be re-written.

## 0.1.12 — 2026-11-26

- Account ownership for Post (zumind 0175): list both personal accounts and accessible city accounts per platform, render per-account chips (`X · @handle`, with a "City" badge on city accounts) in the "Auto-sync" bar, and allow selecting multiple accounts—even two on the same platform—for a single draft; legacy drafts targeting bare platform names still open against the user's first personal account on that platform while preserving the platform name locally for backward compatibility. Carry account handle and owner across publishing, scheduling, unscheduling, reading replies, and replying. When a thread stops mid-send, record how many segments succeeded, write a receipt, keep the draft with the stopping point noted, and send only the remaining segments on retry without reposting earlier ones.
- Schedule queue reconciliation: query the host's scheduled queues across platforms on app open and refresh. Write `post/note` receipts for sent (including partially sent) jobs using keys derived deterministically from the job ID and content taken solely from the job so multiple devices converge on the exact same record without duplicates—even on devices that never held the draft—while respecting receipts withdrawn by the user (tracked via the new pure projection `postNoteKeysUnit`); add optional `handle` and `owner` fields to receipts while keeping legacy receipts readable. Move drafts out of "Queue" once all target accounts succeed; keep failed or partial jobs in "Queue" with clear status copy and the platform's raw error shown as `Platform response: "…"`, offering "Send now" or rescheduling; resubmit future jobs missing or mismatched on the host, and mark overdue missed jobs "Past due" so the user can pick a new time. Never silently treat failed schedule submissions as scheduled—mark drafts "Undelivered" until submission succeeds—and leave local state untouched when the host is unreachable.
- List connected accounts for the selected platform in "Link social accounts" with a compact double-click "Disconnect" action per row and the option to connect additional accounts; let coordinators link an account as a "City account" via a segmented control matching `Drafts | Queue | Sent` (hidden for non-coordinators), and update panel copy to apply to both personal and city accounts: "Credentials are stored on the city host and never written to public records; scheduled posts still go out after you close the page." Explain directly when a platform service is disabled on this city. Restrict X and Instagram linking to OAuth apps registered on this city (zumind 0179): show only "Authorize on official … page" when configured on the host, instruct coordinators to configure app keys in Embassy when unconfigured, hide the button while awaiting the host response, and remove raw access-token pasting and developer-portal links. Keep Bluesky and Farcaster forms unchanged with previously collapsed optional fields shown inline. Add `ps-sheet` to portal sheets (mounted on `document.body` outside `.ps-shell`) and style sheet contents with `@pol/ui-theme` `--ui-*` tokens so light and dark themes resolve colors properly (fixing unstyled `--ps-*` variables that left "Disconnect" uncolored and active states invisible).

## 0.1.11 — 2026-11-25

- Connect bidirectional media flows between Archive and Personal Pod (Vault): add a "Media Library" drawer (`Archive | Personal Pod | Local`) in the right studio pane and mobile tabs, supporting Archive filtering by event/topic and media type, zero-copy image `CID` references, expandable transcript timelines for one-click quote insertion or matching `4:5` waveform quote cards, splitting long notes into threads by sentence, and merging or splitting multi-selected items; integrate `@pol/app-vault` to read live Vault entries and cached images with local privacy-guard hints and quick capture, plus inbound `/post/from/...`, `/post/from-event/...`, and `/post/pod/...` routes from Archive and Vault that pre-bind event Echo links and source references (`from`).

## 0.1.10 — 2026-11-25

- Mount the compact `city.switcher` top-left app switcher in the mobile top bar and collapsed desktop sidebar header (falling back to the home button when the shell factory is absent).

## 0.1.9 — 2026-11-25

- Add an optional `event` reference field to `post/note` and local drafts so published threads and cross-platform receipts feed directly into that event's Echo backlink graph.

## 0.1.8 — 2026-11-25

- Remove the "Garden" (`garden` / `site/page`) publish target and "Append Garden source link to last post" toggle so Post no longer writes duplicate pages into personal Gardens (signing only `post/note` publish receipts while stripping legacy `garden` targets from saved local drafts); display all four external social platforms in consistent `X → Instagram → Bluesky → Farcaster` order across the "Auto-sync" bar, live preview tabs (`X | Ins 4:5 | Bluesky | Farcaster`), four-tab account linking header, and reply filter bar.

## 0.1.7 — 2026-11-25

- Dynamically expand Bluesky- and Farcaster-specific previews and protocol controls based on connection status (keeping a minimal `Edit | X Preview | Instagram 4:5` hierarchy when unlinked; unlocking the independent `300`-char counter and link-card preview once Bluesky is linked; unlocking `/channel` selection, custom channel input, `320B` fold / `1024B` byte validation, and dual-image hints once Farcaster is linked); fix custom schedule times outside preset slots not appearing in the left "Queue" list or two-week "Schedule Calendar" (interleaving all custom and beyond-two-week items chronologically and switching to Queue upon scheduling), and fix `.ps-only-mobile` icon specificity on desktop.

## 0.1.6 — 2026-11-25

- Remove accountless web intents and local card-pack download buttons (`Open in X`, `IG Card Pack`, `Post on X Web without linking`) in favor of unified multi-platform "Schedule / Publish"; switch to a fixed `52px` single-row top bar with independent scrolling panes to eliminate sticky overlap; rebuild responsive layout around `@container stage` (switching narrow/split views to single-column `Edit | X Preview | Instagram 4:5` while expanding side-by-side panes and hiding duplicate tabs on wide viewports) and tighten target/toolbar rows to prevent awkward wrapping.

## 0.1.5 — 2026-11-25

- Streamline platform hierarchy so X and Instagram own the primary composer and account-linking slots: fold unlinked Bluesky and Farcaster targets under a secondary "More channels" menu instead of listing them in the main target bar, simplify the account-linking header to primary `X | Instagram` tabs, show connected platform names directly in the left-rail status badge instead of `/4` counts, and show extended protocols in the reply filter bar only when linked or when replies exist.

## 0.1.4 — 2026-11-25

- Prioritize X and Instagram first (`X → Instagram → Garden → Bluesky → Farcaster`) in a two-pane live "Dual-Platform Studio": the left pane supports official X `280`-weight / `140`-CJK ring counters, sentence splitting, `1/N` thread numbering, first-post external-link weight hints with one-click move-to-end, paste/drag image attachments, and segment reordering; the right pane live-renders four `Instagram 4:5` editorial carousel themes (Paper White, Obsidian, Warm Sand, Turquoise), cover display typography, `4:5` matted frame vs. full-bleed crop for arbitrary photo ratios, and `#hashtag` counts, alongside API-free "Open in X ↗" (with multi-post thread helper) and "IG Card Pack ↓" (native mobile share sheet / desktop HD card pack download with automatic caption copy).

## 0.1.3 — 2026-11-25

- Integrate the shell's dynamic `city.switcher` app switcher at the top-left of the sidebar (collapsing to a compact pill when folded and keeping the back button as fallback when run outside the shell).

## 0.1.2 — 2026-11-25

- Add a full-viewport `.frame` root container (fixing layout compression into `40rem` by the shell's `#app`) and mobile drawer navigation; make `putDraft` update memory synchronously to eliminate CJK IME cursor jumps, with auto-growing textareas and `⌘+Enter` segment splitting; add a dedicated "Sync to" target bar (filtering out unlinked platforms and auto-enabling newly linked ones), published post detail and receipt inspection, duplicate blank-draft prevention, step-by-step four-platform creator linking guides, and OAuth return-to-page redirects.

## 0.1.1 — 2026-11-25

- Add direct "Connect account" actions in the left-rail account row and platform banners opening an in-page authorization `Sheet` (supporting Bluesky app passwords, Farcaster Signers, X / Instagram OAuth redirects, and access-token linking/disconnecting), and fix the sticky footer height in the left rail.

## 0.1.0 — 2026-11-25

- Initial release: multi-platform publishing and reply workbench supporting Bluesky, Farcaster, X, Instagram, and in-city Garden source posts, with thread splitting, preset time-slot scheduling, automatic Instagram `4:5` text carousel generation, cross-platform reply aggregation, and offline local-first drafts.
