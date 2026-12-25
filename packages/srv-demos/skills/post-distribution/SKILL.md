---
name: post-distribution
description: "Deliver reviewed Recap and Article language editions as pending-review Post draft artifacts and staged social drafts while leaving external publication in Post or ZuPost to the signed-in editor."
---

# Post Distribution

1. Build one structured draft file per reviewed language edition inside `work/post/` (for example `recap-en.json` paired with a readable `recap-en.md` preview) containing:
   - `title` (`<= 300` chars), keeping private production notes and verification gaps out of public fields;
   - `body`: `{ workKind: "recap" | "article", lang, speakers?, subtitle?, lead, blocks }` (`lead <= 1000` chars, `<= 360` blocks, `<= 80` figures).
   Never deliver an empty shell, unedited raw transcript, or `"manuscript"` edition. For targeted corrections, revise and re-attach only the updated language edition via `attach_artifact` (reusing the same `name` automatically increments `v1 -> v2`). If upstream editorial review is incomplete, report the blocker honestly without repeating an unchanged submission.
2. Use **short phrases** in bold inside paragraph text so main points scan clearly on a first read. Keep necessary limits or qualifiers inside the bold span and leave titles, subtitles, leads, headings, and captions plain text (host converters map inline emphasis into structured ranges).
3. Use clean block and figure structures:
   - Headings: `{ "kind": "heading", "level": 2, "text": "..." }`
   - Paragraphs: `{ "kind": "paragraph", "text": "..." }`
   - Rendered deck slides: `{ "kind": "image", "mediaPath": "work/deck/slide-005.png", "slide": 5, "caption": "..." }` (informative caption required)
   - On-site room photos: `{ "kind": "image", "asset": 1 }` (omit `caption`; zero visible caption; never generate synthetic images for a `Recap`).
   - Attribution invariant: keep verified human `Speaker` credits in `speakers` for a `Recap` (`Author` for an original `Article`), record staff editorial work in `contributor` metadata, and never place the city, assistant, staff, or agents in `creator`.
4. Surface each finished edition to chat with `attach_artifact({ path, name, kind, description })`. When asked to stage the draft into the city Post queue, call `await mcp({ action: "call", server: "pol", tool: "service_call", args: { service: "social", call: "update" | "create", arguments: { ... } } })` via `codemode` and wait for the returned service receipt before claiming staging succeeded. Deliver pending-review drafts only: never auto-select a social account, schedule a queue send, sign a public post, or confirm public publication. Clarify ambiguous language or channel choices via `ask_user({ question, options })`.
5. When asked to distribute externally, direct the signed-in editor to open the staged `Recap` or `Article` in `Post` or `ZuPost`, select the language edition for each target channel, and confirm publishing personally. On X, a `Recap` configures **X Article (`x-article` / `format: "article"`) only** (never `x-long` or split threads); multi-segment non-`Recap` posts preview as a `Thread`.
