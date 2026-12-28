# Recap data and editorial rules

A Recap is an edited account of a talk, course or discussion. Keep the source recording, timed transcript, slide deck and individual language editions independently readable. A repost alone gives no evidence of authorship or speaking. Keep independent essays and event announcements in their own categories.

## Venue recordings and automatic drafts

ZuTalk sends each venue reel to the selected city. Its `tape/reel` record references Ogg Opus parts in the city's blob store. The [venue service](../packages/svc-venue/src/pipeline.ts) waits for a complete reel, transcribes it, joins breaks and matches speech to the calendar. It keeps the original recording. A confirmed public event can receive a public `tape/take` replay with trimmed audio and timed captions. Unmatched windows wait for a calendar update. The private draft approval step applies to the article. It does not change the visibility of the source reel or retract existing replays.

Before Archive receives the replay, the [replay agent](../packages/svc-venue/src/replay-agent.ts) checks the cut against the original speech timeline, Ogg packet checksums, content IDs and playback duration. It repairs small caption boundaries and retries a suspect transcript once on the cut under the existing venue budget. A failed check keeps the window in `quality_hold` with a local reason. New calendar entries or file notifications do not resubmit the same audio. A corrected recording can be supplied as a new reel. Only translations that line up with the source sentences are attached. Archive can fill missing languages and check long pauses separately.

The scheduler wakes the city's [editorial dispatcher](../packages/svc-city-mcp/src/editorial.ts) once a minute while `cityEditorial` is enabled (default on). It coordinates three built-in city agents: `Replay` (`replay`) requests missing recordings or slides from the host's primary assistant after an event ends, `Recap` (`recap`) prepares private pending-review Recaps on the host's primary assistant once Replay materials are ready, and `Feed` (`feed`) drafts and publishes public feed posts once ended public events have published Recaps and complete materials. On the city board, coordinators can pause, resume or revoke each of these agents independently. Once a board manages them, queued requests wait through a restart until the board confirms their status.

The first initialization records a starting time. Each pass considers events that ended after that time within the past seven days and dispatches up to four jobs. A unique coordinator among the current hosts and a known primary assistant are required. Reassigning the event or switching the primary assistant invalidates the old handoff. Completed work already copied to another editor is outside that check.

| Situation | Result |
| --- | --- |
| Audio is available with no deck | Prepare one private Simplified Chinese draft from the recording. |
| The recording or another required file is missing after 30 minutes | Show the host a request in their assistant with the Archive link. Resume that job when the source is ready. |
| A personal writing rule covers the event and deck | Leave the job to that rule. |
| Ownership or source pairing is ambiguous | Leave the event for manual review. |
| The event becomes restricted or the source is hidden | Stop further automatic handoff. |

The city pays for this standalone writing job on the host's primary assistant. The job has no personal conversation history or connected plugin grants. A scheduler that takes over this work must preserve the original start time, use a single dispatcher, and reuse the existing client ID and session history on retry. The assignment records `cityEditorial: true`, `manual: false` and the initiating agent ID (`replay` while waiting for missing materials, `recap` once drafting the Recap), city and revision. A material request and its eventual article share one job.

After an independent review, Demos rechecks the host's Archive and Post permissions and calls `post.syncRecaps({job, wait: true})` on the connected device. Use the returned `draftId` to reopen the same Post draft. Preserve the recording, event and language when matching a content card. ZuPost prepares an unchanged draft for individually authorized accounts while the extension is connected. Each external editor leaves the final publishing action to the account holder.

## What Press delivers

Use the [Press editorial workflow](../.agents/skills/press/SKILL.md) and its [media rules](../.agents/skills/press/references/format-and-media.md). Check the session, speakers, corrections and source material before drafting. Open with a concrete finding or question, explain the supporting evidence and preserve relevant qualifications. Verify direct quotes against the recording and timestamp. Paraphrase when the words or timing cannot be verified. After drafting, check each claim, caption and attribution against its source, then revise the affected blocks. Submit a draft for review.

The draft tool accepts `kind = post_article`. These limits describe Pol inputs. Destination-specific formatting stays outside the manuscript.

| Field | Meaning |
| --- | --- |
| `title` | A topic or question. Put the byline in credits. Preserve an existing title verbatim when reading. |
| `summary` | Private review note. Keep the public opening in `body.lead`. |
| `body.workKind`, `body.eventRef`, `body.lang` | Use `recap`, the matching event reference and the edition language. The backend binds the authorized source when available. |
| `body.speakers` | Verified names for this session, up to 12 single-line entries of 160 characters each. Omit unknown names. |
| `body.subtitle` | Optional single line, up to 160 characters. Omit when it repeats the title or lead. |
| `body.lead` | Complete opening, up to 2,000 characters. Introduce the speaker and source naturally when verified. |
| `body.blocks` | Up to 360 ordered blocks following the lead. Use headings, paragraphs, quotes, images and dividers. Include substantive prose. |

Use `timeLabel` for a verified quote and `cite` for attribution. Bind each image to a source or attached file. Use `slide` for a slide number, `caption` for a visible explanation and `alt` for a description of the image. The draft limits are 400 characters for captions and 1,000 for alt text. A room photo may have no caption. At most one distinct image may have `cover = true`. Place the remaining figures where the prose discusses them.

## How Archive stores an edition

- The existing `arc/article` record carries `kind`, `work`, `lang`, `event`, `from`, credits, media references and the manuscript file CID and size. A work groups editions. A revision replaces the manuscript for one language. Keep source references and other human editions intact.
- The UTF-8 JSON file contains `lang`, `title`, optional `subtitle`, `lead` and ordered `sections`. Sections retain `t` in milliseconds, `slide`, a heading when present and `paragraphs`. Figure paragraphs keep the visible caption in `text` and retain `alt`, slide, photo or file references, MIME type and dimensions when present. Keep inline emphasis and quote citations.
- `about` is a short description. New automatic descriptions contain at most the first 1,000 characters of the lead. Retain manually edited descriptions. Use the file for the complete lead.
- In manuscript Markdown, `#` identifies the title. An optional `###` immediately after it identifies the subtitle. Opening prose precedes the first `##` section. Inside a section, `###` remains a subheading. Preserve figure metadata through edits by matching the original figure.
- Older editions can lack a subtitle or explicit language. Keep the legacy deck reader and the original language key. An old untyped draft may have used its summary as its opening. Never infer a subtitle from the first paragraph.

## Credits and readers

Read the effective credits for the selected edition, including accepted corrections and explicit removals. Retain `creator`, `contributor`, `translator`, `creditText` and `agent` in their own roles. Public Recap bylines show speakers only. Signing, operating an agent, uploading or reposting grants no speaker or editor credit. Keep verified editorial contributions and record automated drafting or translation separately.

A name or URL cannot establish a DID. Keep distinct namesakes. Use an explicitly credited identity or its city-resolved replacement for profile links. A missing credit in legacy material can use matching deck speakers or a sole event performer. Never assign the whole agenda to a session or restore an explicitly cleared credit.

Demos and Post carry language, sources, credits, subtitle, lead and ordered media through revisions. Archive and its material queries expose the same edition. Garden and Plaza use that edition for attribution. Podcast can read the subtitle with the body while retaining the lead as the excerpt. Derived translations translate editorial text and image descriptions and keep source media references.

See the [draft schema](../packages/app-kit/src/kinds/recap.ts), [manuscript reader](../packages/app-kit/src/kinds/manuscript.ts) and [deliverable compiler](../packages/svc-city-mcp/src/deliverables.ts).

## Checking a public edition

When `archive.adoptDeliverable` adopts a Recap, it returns `keys`, `standalone`, `pending` and `delivery`. Read `delivery.editions` even for a single language. Each entry contains `lang`, `href`, the manuscript CID in `body` and the page's ordered `images`, including the cover first and every repeated image position. The receipt covers only the editions in this adoption. Adding Japanese later gives one entry. The old top-level `lang` and `href` and single-page `delivery.body` and `delivery.images` are gone from Recap adoption.

`keys` lists records in write order. `delivery.total` counts distinct manuscript and image CIDs in first-use order. For example, three languages sharing a cover and two figures need six files. Check `delivery.waiting` for pending or locally absent files and `delivery.failed` for refused files. A locally absent file may already be on the host.

A local write leaves `pending` true. The state can be `saved` while records await sync, `uploading` while files are outstanding, `failed` after a refusal or `verifying` while public pages catch up. After sync, if no file in this batch is pending or refused, the online CLI and MCP read each page anonymously within one time budget. Only a match on the body CID, language and full image sequence for **every edition in the same round** yields `pending: false` and `delivery.state: "verified"`. Retry the whole batch if any page is stale. Offline commands cannot confirm public delivery.

Ordinary Article and material adoption still return `keys` and `standalone`. `archive.saveRecap` and `archive.publishArticle` keep their single-page receipts. A Demos adoption receipt records local acceptance independently of public delivery.

Saving records and uploading blobs can finish at different times. Keep the returned receipt and check its target city, body CID, language and ordered images. A public read confirms the exact edition. A temporary failure can leave an older, complete edition at the same URL. The public page and its Markdown twin must agree. An incomplete first edition stays off the event page until it can be read. Both HTML and Markdown return HTTP 409 with a retry delay so the page gateway preserves the message. At startup Garden checks the default editions of recent public Recaps first, for up to ten seconds of readiness time. The warmup shares media checks with live requests. Each request still resolves the current public references and checks that the files exist.

Run `node scripts/audit-recaps.ts https://city.example > report.json` to read the public Archive sitemap anonymously. The audit checks the manuscript, image positions, cover, dimensions, content hashes and image decoding. Use `--baseline report.json` to catch removed routes and changed content on the next run. Review intentional edits separately. For a legacy site with no reader HTML, use `--markdown-only` for the initial inventory. An unresolved reference is a failure even if the page returns HTTP 200.

For a historical figure that only names a page, verify the public deck CID, convert presentations to PDF in isolation, then render that one-based page as RGB JPEG. Store it under `recap-pages/<deck CID>/<page>.jpg` within the city data directory. The migration used a maximum of 1600 by 2100 pixels, preserved aspect ratio, and JPEG quality 91. Keep a checksum manifest. For a lost photo reference with independently checked editorial evidence, `recap-pages/photos/<body CID>` accepts a JSON object mapping the old photo ID to a current public photo CID. Scope the repair to each affected edition. Preserve these files when restoring city data. Neither operation changes a signed record. Use a new signed edition for editorial changes.

The host logs transitions under `archive-delivery` with a public body CID prefix and position. Position -1 means the manuscript, 0 means the cover, and positive numbers count inline illustrations from 1. A missing blob, read error, integrity mismatch, invalid manuscript, unresolved reference and decode failure have distinct stages. Repeated identical errors are suppressed until the affected edition changes state.

Open the event and the share URL in separate empty browser stores. Check the first response, scroll through the last figure and compare the order against the publication. Inspect each frame's `data-state`, `data-attempts` and `data-elapsed-ms` or listen for `pol:article-image` in the page. An offline image should recover on reconnect. A persistent error offers a retry on that image.
