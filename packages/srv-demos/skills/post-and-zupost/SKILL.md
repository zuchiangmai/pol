---
name: post-and-zupost
description: Coordinate Post and ZuPost handoffs, confirmed social actions and receipt checks.
---

# Post and ZuPost

## Verify scope and access

- Match the work, edition, `eventRef`, credits and media to `pol/records_query` results. Distinguish a private draft, staging, scheduling and live publication. Confirm the exact account, action, content and timing before any external change. Never choose an account automatically.
- Discover tools in `codemode` with `await mcp({ action: "tools", server: "pol" })`. Inspect the actual schema before use. Post Studio operations such as `createFromDeck`, `update`, `show`, `pushXDraft` and `recordManualPublish` are device commands, not host service calls. If unavailable, attach the private draft via `attach_artifact` and direct the editor to Post; never claim a sync without a receipt.
- Never call `pol/records_publish` for interactive `arc/article`, `arc/item` or `post/*` drafts. The editor reviews and signs in Canvas. Keep original work and language editions linked. Recaps credit speakers, Articles their authors; editorial staff belong in `contributor`. Preserve slide captions and omit room-photo captions.

## Handoff or explicit platform request

1. For a reviewed Article or Recap, leave public release to the signed-in editor. X Recaps use X Article (`x-article`) only, never `x-long` or a thread. If expressly asked to stage an X Article draft, verify account eligibility and use Post or the advertised `x` service's `savedraft` (`id`, `account`, `article`). This is not a public send.
2. For ZuPost, have the editor choose **Open in ZuPost** in Post or Archive. Check the target composer, formatting, images and language. The extension fills drafts; it never clicks Publish. Long-form destinations include X Articles, Substack, Medium, LinkedIn Articles and Reddit. Threads and carousels are for non-Recap short posts.
3. For a separately confirmed direct short post, check `pol/services_list`. Use `pol/service_call` only with an advertised platform (`x`, `ins`, `fb`, `threads`, `bsky`, `farcaster`) and supported call. Inspect `state` for accounts and `queue` for jobs. `publish` needs `posts`; `schedule` also needs a stable `id` and `runAt` in milliseconds. Verify account ownership and approval. Stop on missing permission, unavailable operations or uncertain outcomes; never retry a pending send.

## Verify results

Check the Post draft ID/code, selected targets, returned URLs and any partial failures. For signed receipts, query `post/note` by author and inspect `body.receipts` for platform, handle, owner, ID and URL. Report each channel separately: private draft, external draft, scheduled, pending sync or verified live. Include only observed identifiers and URLs. A queue entry or pending signature is not proof of publication.
