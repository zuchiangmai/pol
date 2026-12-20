# Recap data and editorial rules

A Recap is an edited account of a talk, course or discussion. Keep the source recording, timed transcript, slide deck and individual language editions independently readable. A repost alone gives no evidence of authorship or speaking. Keep independent essays and event announcements in their own categories.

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
| `body.captions`, `body.captionTracks` | Timed speech and aligned translations. Store these separately from prose and image captions. |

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

See the [draft schema](../packages/app-kit/src/kinds/recap.ts), [manuscript reader](../packages/app-kit/src/kinds/manuscript.ts) and [source checks](../packages/svc-agent/src/recap-delivery.ts).
