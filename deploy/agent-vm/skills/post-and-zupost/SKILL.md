---
name: post-and-zupost
description: Sync rich articles, threads, and media into Pol Post, coordinate direct API or ZuPost browser-extension distribution across social platforms, and observe ZuPost sync state and signed post/note publication receipts.
---
# Post & ZuPost Distribution and Observation Skill

Use this skill to stage or sync articles, threads, and media into Pol `Post`, coordinate publishing across direct social integrations and the `ZuPost` browser extension (`zupost-city-bridge`), and verify live publication receipts (`post/note`).

## 1. Discover `Post` Schemas & Sync Drafts into Pol `Post`

1. Call `pol_update_plan` with 4 steps: sync draft & media to Post, inspect accounts & schedule slots, coordinate channel publishing, and verify ZuPost sync & `post/note` receipts.
2. Inspect live `post` command schemas on demand via `pol mcp --compact`:
   - `pol.apps` (`query: "post"`) -> `pol.describe` (`app: "post"`, optional `command`).
3. Create or update the draft in Pol `Post` (via `pol_deliver_draft` `kind: "post_article"`, `pol_propose_actions` for device execution, or `pol.call` when write-authorized):
   - **From an Archive Illustrated Deck**: inspect chapters with `post.loadDeckChapters` (`itemId`, `preferredLang`), then call `post.createFromDeck` (`itemId`, `format: "article"` or `"short"`, `preferredLang`, optional `slides`, `slideTexts`, `targets`).
   - **From an Event**: call `post.createEventDraft` (`event`, `kind: "promote"` or `"recap"`, `refs`, `link`).
   - **From Archive material refs or fresh copy**: call `post.createFromRefs` (`refs`, `eventRef`) or `post.create` (`text` or `segments`, `targets`, `event`, `from`). Use `post.splitText` (`title`, `text`) to split long notes into thread segments.
   - **Rich formatting & media staging**:
     - Upload local images/videos with `post.uploadMedia` (`bytes`, `mime`, `alt`, `origin`, `fromRef`, `width`, `height`).
     - Update structure with `post.update` (`id`, `format: "article" | "short"`, `title` `<= 300` chars, `lead` `<= 1000` chars, `blocks` of `heading`/`paragraph`/`quote`/`image`/`divider`, `segments`, `targets`, `xNumbered`, `insTheme`, `insFrame`, `insCover`, `caption`, `event`, `from`, `creator`, `creditText`).
     - Stage inline images onto the city media endpoint for rich-HTML paste via `post.stageMedia` (`id`).

## 2. Inspect Connected Accounts, Draft State & Scheduling Slots

1. Query `pol.call` `post.accounts` to check connected platforms (`x`, `ins`, `fb`, `threads`, `bsky`, `farcaster`), account ownership (`me`, `city`, `delegated`), `handle`, `broken` status, and `queued` counts.
2. Query `pol.call` `post.list` (and `post.show` with draft `id` or short `code`) to inspect:
   - `drafts`: `id`, `code`, `segmentCount`, `targets`, `scheduledAt`, `updatedAt`, `event`, `from`;
   - `slotTimes`: configured daily `HH:MM` queue slots;
   - `posted`: existing signed publication notes and `receiptCount`.
3. **Human-in-the-loop rule**: never auto-select a social account, schedule a queue time, or publish publicly unless the owner has explicitly named the target account and requested that action.

## 3. Coordinate Publishing: Direct `Post` Channels vs `ZuPost` Extension

### A. Direct `Post` API Channels & X Articles API Draft Push

- **Direct API send / schedule** (`x`, `ins`, `fb`, `threads`, `bsky`, `farcaster` accounts connected in `post.accounts`):
  - Only upon explicit owner instruction, propose `post.publish` (`id`, optional `insSlides`) or `post.schedule` (`id`, `runAt` Unix ms) via `pol_propose_actions`.
- **Official X Articles Draft upload**:
  - For `format: "article"` drafts targeting a connected X Premium account, propose `post.pushXDraft` (`id`, optional `target`) to upload the article and all inline figures directly into X Articles Drafts without publishing publicly.

### B. `ZuPost` Browser Extension (`zupost-city-bridge`)

`ZuPost` pairs with Pol `Post` and `Archive` over `zupost-city-bridge` using the resident's `did:zu` session, Loro collaborative master drafts, and blob transfer (`ZUPOST_READ_BLOB`) to distribute across external social and publishing platforms:
- **Long-form**: X Articles (`x-article`), Substack columns (`substack`), Medium (`medium`), LinkedIn Articles (`linkedin-article`), Reddit (`reddit`);
- **Short / Thread / Carousel**: X posts & threads (`x`), Substack Notes (`substack-note`), LinkedIn posts & PDF carousels (`linkedin`), Threads (`threads`), Bluesky (`bsky`), Instagram carousels (`instagram`), Farcaster (`farcaster`).

**Draft-Endpoint Safety Rule (Physical No-Auto-Publish Invariant)**:
- Every `ZuPost` platform adapter fills the title, formatted rich body, thread segments, and high-resolution figures into the target platform's draft box or live composer, and **never clicks the final public Publish button**.
- Once the draft is synced to `Post`, verify its `id`/`code` via `post.show`, then instruct the signed-in editor to click **Open in ZuPost** in `Post` (or `Archive`), review the filled platform composers, and click Publish in the browser.
- If an editor manually pastes and publishes outside automatic bridge writeback, record the signed city receipt via `post.recordManualPublish` (`id`, `platform`, `url`, `handle`, `owner`) or `post.upsertReceipt` (`draftId`, `noteKey`, `platform`, `url`, `archiveDraft`).

## 4. Observe `ZuPost` Sync & Verify Live `post/note` Publication Receipts

Never confuse a staged draft with a live publication. When asked to check sync progress or confirm publication, audit both Studio state and city records:

1. **Check `Post` Studio Draft & Receipt Summary (`pol.call` `post.list` & `post.show`)**:
   - Inspect `drafts`: verify whether the draft (`id` / `code`) is present, check `updatedAt` and `from`/`event` links. Note that `ZuPost` (`ZUPOST_UPSERT_RECEIPT` -> `post.upsertReceipt`) keeps an active multi-platform draft until `archiveDraft: true` is passed on final channel completion.
   - Inspect `posted`: locate the matching note (`key`, `code`, `by`, `at`, `pending`, `receiptCount`, `event`, `from`). `pending: false` confirms the city host has committed the signed record; `receiptCount` counts recorded external channel receipts.
2. **Verify Public `post/note` Receipt URLs (`pol_search_records` & `pol_get_record`)**:
   - Call `pol_search_records` with `{ "type": "post/note", "query": "<title or keyword>" }` (or `pol_get_record` with `{ "type": "post/note", "by": "<publisherDid>", "key": "<noteKey>" }`).
   - Inspect `body.receipts` (`[{ platform, id, url, handle, owner }]`), `body.segments`, `body.media`, `body.event`, and `body.from`.
3. **Report Exact Channel Status**:
   - Distinguish four states clearly for every target platform:
     - `draft_ready_in_post` — saved in Pol `Post`, ready for **Open in ZuPost**;
     - `external_draft_staged` — uploaded to external draft box (e.g. `post.pushXDraft` URL or filled in `ZuPost` composer, awaiting human click);
     - `receipt_pending_sync` — appears in `post.list` `posted` with `pending: true`;
     - `published_verified` — signed `post/note` record committed (`pending: false`) with verified `receipts[].url` and `handle`.
   - Always cite exact `draft` short codes, `noteKey`, `receiptCount`, and live `https://...` receipt URLs.
