---
name: post-and-zupost
description: "Sync rich articles, threads, and media into Post Studio, coordinate direct social service calls or ZuPost browser-extension distribution across social platforms, and observe ZuPost sync state and signed post/note publication receipts."
---

# Post & ZuPost Distribution and Observation

Use this skill to stage or sync pending-review `Recap` works, standalone `Article` pieces, and social posts into `Post`, coordinate publishing across connected social channels and the `ZuPost` browser extension (`zupost-city-bridge`), and verify live publication receipts (`post/note`).

## 1. Stage Pending-Review Drafts & Media into `Post`

Work in four explicit phases: stage draft & media, inspect connected accounts & queue slots, coordinate human-confirmed channel publishing, and verify `ZuPost` sync & `post/note` receipts.

1. Query source works and events first through `codemode`:
   - `await mcp({ action: "call", server: "pol", tool: "records_query", args: { type: "arc/article" | "arc/item" | "ev/event", byDid?, keyPrefix?, query?, limit? } })`
2. Stage or update pending-review drafts in `Post` via `await mcp({ action: "call", server: "pol", tool: "service_call", args: { service: "social", call: "<operation>", arguments: { ... } } })` and surface readable copy decks from `work/post/` to chat via `attach_artifact({ path, name, kind, description })`. Verify the returned receipt before claiming staging succeeded:
   - **Attribution & figure invariants (0209 / 0211)**:
     - Keep real `Speaker` credits in `speakers` for a `Recap` (`Author` for an original `Article`), record community staff editorial work in structured `contributor` DID metadata and agent execution in `via`, and **never** put the city, city assistant, community staff, or agents in `creator`.
     - Rendered slides carry `mediaPath`, `slide`, and an informative `caption`; on-site room photos (`asset`) omit `caption` (zero visible caption); never generate synthetic images for a `Recap`.
   - **X platform routing rule for `Recap` (`workKind: "recap"`)**:
     - On X, a `Recap` configures **`X Article` (`x-article` / `format: "article"`, `call: "pushXDraft"`) only** — never configure long posts (`x-long`) and never split a `Recap` into multi-post threads.
   - **From an Archive Recap or Article**: inspect chapters with `call: "loadDeckChapters"` (`{ itemId, preferredLang }`), then call `call: "createFromDeck"` (`{ itemId, format: "article", preferredLang, slides?, slideTexts?, targets? }`).
   - **From an Event**: call `call: "createEventDraft"` (`{ event, kind: "promote" | "recap", refs?, link? }`).
   - **From Archive material refs or non-Recap short copy**: call `call: "createFromRefs"` (`{ refs, eventRef? }`) or `call: "create"` (`{ text?, segments?, targets?, event?, from? }`). Use `call: "splitText"` (`{ title, text }`) only for non-`Recap` short/multi-segment posts that preview as a `Thread`.
   - **Rich formatting & media staging**:
     - Upload local images/videos with `call: "uploadMedia"` (`{ bytes, mime, alt, origin, fromRef?, width, height }`).
     - Update structure with `call: "update"` (`{ id, format: "article" | "short", title, lead, blocks, segments?, targets?, xNumbered?, insTheme?, insFrame?, insCover?, caption?, event?, from?, creator?, creditText? }`, keeping `title <= 300` chars and `lead <= 1000` chars).
     - Stage inline images onto the city media endpoint for rich-HTML paste via `call: "stageMedia"` (`{ id }`).

## 2. Inspect Connected Accounts, Draft State & Scheduling Slots

1. Call `await mcp({ action: "call", server: "pol", tool: "service_call", args: { service: "social", call: "accounts", arguments: {} } })` to check connected platforms (`x`, `ins`, `fb`, `threads`, `bsky`, `farcaster`), account ownership (`me`, `city`, `delegated`), `handle`, `broken` status, and `queued` counts.
2. Call `await mcp({ action: "call", server: "pol", tool: "service_call", args: { service: "social", call: "list", arguments: {} } })` (and `call: "show"` with draft `id` or short `code`) to inspect:
   - `drafts`: `id`, `code`, `segmentCount`, `targets`, `scheduledAt`, `updatedAt`, `event`, `from`;
   - `slotTimes`: configured daily `HH:MM` queue slots;
   - `posted`: existing signed published posts and `receiptCount`.
3. **Human-in-the-loop rule (0220)**: never auto-select a social account, schedule a queue time, auto-send, or publish publicly unless the coordinator or owner has explicitly confirmed that target account and action (ask via `ask_user({ question, options })` whenever confirmation is missing).

## 3. Coordinate Publishing: Direct `Post` Channels vs `ZuPost` Extension

### A. Direct Social Service Channels & X Articles Draft Upload

- **Official X Articles Draft upload (`Recap` & long-form `Article`)**:
  - For `format: "article"` drafts targeting a connected X Premium account, call `service_call` (`service: "social"`, `call: "pushXDraft"`, `arguments: { id, target? }`) upon owner request to upload the `X Article` and inline figures directly into X Articles Drafts without publishing publicly (never downgrade a `Recap` to `x-long` or split threads).
- **Direct send / schedule** (`x`, `ins`, `fb`, `threads`, `bsky`, `farcaster` accounts connected in `accounts` for non-`Recap` posts):
  - Only after explicit owner confirmation, call `service_call` (`service: "social"`, `call: "publish"`, `arguments: { id, insSlides? }`) or `call: "schedule"` (`arguments: { id, runAt }`).

### B. `ZuPost` Browser Extension (`zupost-city-bridge`)

`ZuPost` pairs with `Post` and `Archive` over `zupost-city-bridge` using the resident's `did:zu` session, Loro collaborative master drafts, and blob transfer (`ZUPOST_READ_BLOB`) to distribute across external social and publishing platforms:
- **Long-form (`Recap` and `Article`)**: X Articles (`x-article` — the sole X format for `Recap`, never `x-long` or threads), Substack columns (`substack`), Medium (`medium`), LinkedIn Articles (`linkedin-article`), Reddit (`reddit`);
- **Short / Thread / Carousel (non-`Recap` posts only)**: X posts & threads (`x`), Substack Notes (`substack-note`), LinkedIn posts & PDF carousels (`linkedin`), Threads (`threads`), Bluesky (`bsky`), Instagram carousels (`instagram`), Farcaster (`farcaster`).

**Draft-Endpoint Safety Rule (Physical No-Auto-Publish Invariant)**:
- Every `ZuPost` platform adapter fills the title, formatted rich body, segments, and high-resolution figures into the target platform's draft box or live composer, and **never clicks the final public Publish button**.
- Once the draft is synced to `Post`, verify its `id`/`code` via `call: "show"`, then instruct the signed-in editor to click **Open in ZuPost** in `Post` (or `Archive`), review the filled platform composers, and click Publish in the browser.
- If an editor manually pastes and publishes outside automatic bridge writeback, record the signed city receipt via `service_call` (`service: "social"`, `call: "recordManualPublish"`, `arguments: { id, platform, url, handle, owner }`) or `call: "upsertReceipt"` (`arguments: { draftId, noteKey, platform, url, archiveDraft? }`).

## 4. Observe `ZuPost` Sync & Verify Live `post/note` Publication Receipts

Never confuse a staged pending-review draft with a live publication:

1. **Check `Post` Draft & Receipt Summary**:
   - Call `await mcp({ action: "call", server: "pol", tool: "service_call", args: { service: "social", call: "list", arguments: {} } })` and `call: "show"` to inspect `drafts` (`id` / `code`, `updatedAt`, `from`/`event`) and `posted` (`key`, `code`, `by`, `at`, `pending`, `receiptCount`, `event`, `from`). `pending: false` confirms the city host has committed the signed record.
2. **Verify Public `post/note` Receipt URLs**:
   - Call `await mcp({ action: "call", server: "pol", tool: "records_query", args: { type: "post/note", byDid?, keyPrefix?, query: "<title or keyword>", limit: 20 } })` via `codemode` and inspect `body.receipts` (`[{ platform, id, url, handle, owner }]`).
3. **Report Exact Channel Status**:
   - Distinguish `draft_ready_in_post`, `external_draft_staged`, `receipt_pending_sync`, and `published_verified`, citing exact draft short codes, `noteKey`, `receiptCount`, and live `https://...` receipt URLs.
