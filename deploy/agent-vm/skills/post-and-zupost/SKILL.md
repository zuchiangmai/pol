---
name: post-and-zupost
description: "Sync rich articles, threads, and media into Pol Post, coordinate direct API or ZuPost browser-extension distribution across social platforms, and observe ZuPost sync state and signed post/note publication receipts."
version: 1.0.0
---

# Post & ZuPost Distribution and Observation Skill

Use this skill to stage or sync pending-review `Recap` works, standalone `Article` pieces, and social posts into Pol `Post`, coordinate publishing across direct social integrations and the `ZuPost` browser extension (`zupost-city-bridge`), and verify live publication receipts (`post/note`).

## 1. Discover `Post` Schemas & Stage Pending-Review Drafts into Pol `Post`

1. Call `pol_update_plan` with 4 steps: stage draft & media to Post, inspect accounts & schedule slots, coordinate channel publishing, and verify ZuPost sync & `post/note` receipts.
2. Inspect live `post` command schemas on demand via `pol mcp --compact`:
   - `pol.apps` (`query: "post"`) -> `pol.describe` (`app: "post"`, optional `command`).
3. Create or update a pending-review draft in Pol `Post` (via `pol_deliver_draft` `kind: "post_article"`, `pol_propose_actions` for device execution, or `pol.call` when write-authorized) and verify the tool receipt before claiming delivery:
   - **Attribution & figure invariants (0209 / 0211)**:
     - Keep real `Speaker` credits in `body.speakers` for a `Recap` (`Author` for an original `Article`), record community staff editorial work in structured `contributor` DID metadata and agent execution in `via`, and **never** put the city, city assistant, community staff, or agents in `creator`.
     - Rendered slides carry `mediaPath`, `slide`, and an informative `caption`; on-site room photos (`asset`) omit `caption` (zero visible caption); never generate images for a `Recap`.
   - **X platform routing rule for `Recap` (`workKind: "recap"`)**:
     - On X, a `Recap` configures **`X Article` (`x-article` / `format: "article"`, `post.pushXDraft`) only** — never configure long posts (`x-long`) and never split a `Recap` into multi-post threads.
   - **From an Archive Recap or Article**: inspect chapters with `post.loadDeckChapters` (`itemId`, `preferredLang`), then call `post.createFromDeck` (`itemId`, `format: "article"` for `Recap`, `preferredLang`, optional `slides`, `slideTexts`, `targets`).
   - **From an Event**: call `post.createEventDraft` (`event`, `kind: "promote"` or `"recap"`, `refs`, `link`).
   - **From Archive material refs or non-Recap short copy**: call `post.createFromRefs` (`refs`, `eventRef`) or `post.create` (`text` or `segments`, `targets`, `event`, `from`). Use `post.splitText` (`title`, `text`) only for non-`Recap` short/multi-segment posts that preview as a `Thread`.
   - **Rich formatting & media staging**:
     - Upload local images/videos with `post.uploadMedia` (`bytes`, `mime`, `alt`, `origin`, `fromRef`, `width`, `height`).
     - Update structure with `post.update` (`id`, `format: "article" | "short"`, `title` `<= 300` chars, `lead` `<= 1000` chars, `blocks` of `heading`/`paragraph`/`quote`/`image`/`divider`, `segments`, `targets`, `xNumbered`, `insTheme`, `insFrame`, `insCover`, `caption`, `event`, `from`, `creator`, `creditText`).
     - Stage inline images onto the city media endpoint for rich-HTML paste via `post.stageMedia` (`id`).

## 2. Inspect Connected Accounts, Draft State & Scheduling Slots

1. Query `pol.call` `post.accounts` to check connected platforms (`x`, `ins`, `fb`, `threads`, `bsky`, `farcaster`), account ownership (`me`, `city`, `delegated`), `handle`, `broken` status, and `queued` counts.
2. Query `pol.call` `post.list` (and `post.show` with draft `id` or short `code`) to inspect:
   - `drafts`: `id`, `code`, `segmentCount`, `targets`, `scheduledAt`, `updatedAt`, `event`, `from`;
   - `slotTimes`: configured daily `HH:MM` queue slots;
   - `posted`: existing signed published posts and `receiptCount`.
3. **Human-in-the-loop rule (0220)**: never auto-select a social account, schedule a queue time, auto-send, or publish publicly unless the coordinator or owner has explicitly confirmed that target account and action.

## 3. Coordinate Publishing: Direct `Post` Channels vs `ZuPost` Extension

### A. Direct `Post` API Channels & X Articles API Draft Push

- **Official X Articles Draft upload (`Recap` & long-form `Article`)**:
  - For `format: "article"` drafts targeting a connected X Premium account, propose `post.pushXDraft` (`id`, optional `target`) to upload the `X Article` and all inline figures directly into X Articles Drafts without publishing publicly (never downgrade a `Recap` to `x-long` or split threads).
- **Direct API send / schedule** (`x`, `ins`, `fb`, `threads`, `bsky`, `farcaster` accounts connected in `post.accounts` for non-`Recap` posts):
  - Only upon explicit owner confirmation, propose `post.publish` (`id`, optional `insSlides`) or `post.schedule` (`id`, `runAt` Unix ms) via `pol_propose_actions`.

### B. `ZuPost` Browser Extension (`zupost-city-bridge`)

`ZuPost` pairs with Pol `Post` and `Archive` over `zupost-city-bridge` using the resident's `did:zu` session, Loro collaborative master drafts, and blob transfer (`ZUPOST_READ_BLOB`) to distribute across external social and publishing platforms:
- **Long-form (`Recap` and `Article`)**: X Articles (`x-article` — the sole X format for `Recap`, never `x-long` or threads), Substack columns (`substack`), Medium (`medium`), LinkedIn Articles (`linkedin-article`), Reddit (`reddit`);
- **Short / Thread / Carousel (non-`Recap` posts only)**: X posts & threads (`x`), Substack Notes (`substack-note`), LinkedIn posts & PDF carousels (`linkedin`), Threads (`threads`), Bluesky (`bsky`), Instagram carousels (`instagram`), Farcaster (`farcaster`).

**Draft-Endpoint Safety Rule (Physical No-Auto-Publish Invariant)**:
- Every `ZuPost` platform adapter fills the title, formatted rich body, segments, and high-resolution figures into the target platform's draft box or live composer, and **never clicks the final public Publish button**.
- Once the draft is synced to `Post`, verify its `id`/`code` via `post.show`, then instruct the signed-in editor to click **Open in ZuPost** in `Post` (or `Archive`), review the filled platform composers, and click Publish in the browser.
- If an editor manually pastes and publishes outside automatic bridge writeback, record the signed city receipt via `post.recordManualPublish` (`id`, `platform`, `url`, `handle`, `owner`) or `post.upsertReceipt` (`draftId`, `noteKey`, `platform`, `url`, `archiveDraft`).

## 4. Observe `ZuPost` Sync & Verify Live `post/note` Publication Receipts

Never confuse a staged pending-review draft with a live publication:

1. **Check `Post` Studio Draft & Receipt Summary (`pol.call` `post.list` & `post.show`)**:
   - Inspect `drafts` (`id` / `code`, `updatedAt`, `from`/`event`) and `posted` (`key`, `code`, `by`, `at`, `pending`, `receiptCount`, `event`, `from`). `pending: false` confirms the city host has committed the signed record.
2. **Verify Public `post/note` Receipt URLs (`pol_search_records` & `pol_get_record`)**:
   - Call `pol_search_records` with `{ "type": "post/note", "query": "<title or keyword>" }` (or `pol_get_record` with `{ "type": "post/note", "by": "<publisherDid>", "key": "<noteKey>" }`) and inspect `body.receipts` (`[{ platform, id, url, handle, owner }]`).
3. **Report Exact Channel Status**:
   - Distinguish `draft_ready_in_post`, `external_draft_staged`, `receipt_pending_sync`, and `published_verified`, citing exact `draft` short codes, `noteKey`, `receiptCount`, and live `https://...` receipt URLs.
