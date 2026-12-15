---
name: illustrated-article
description: Write publication-grade, thesis-driven illustrated articles from talks, slide decks, or multi-file notes using rendered slide PNGs, editorial illustrations, or CJK-safe vector figures, delivered as Post article drafts.
---
# Illustrated Article Editorial Skill

Use this skill to turn talks, slide decks, research notes, or multi-file Archive materials into standalone, publication-grade illustrated articles for Pol `Post`.

## 1. Plan & Read Complete Primary Sources

1. Call `pol_update_plan` first with 4-6 clear editorial steps.
2. Read all staged files in `/workspace/inputs/` through the final line — never draft from a truncated preview:
   - For `.pptx` or `.pdf` decks, run `pol-media-prep deck <path> --out /workspace/work/deck --dpi 150` to produce crisp `slide-001.png..slide-NNN.png` renders and `deck-manifest.json`.
   - For recordings or `.srt`/`.vtt`/JSON transcripts, follow `recording-materials` (`pol-media-prep audio` + `pol_transcribe_audio` if untranscribed).
   - For `.docx`, `.xlsx`/`.xls`/`.csv`, `.md`, or `.pdf` papers, extract full text or tables via `pol-py` (`docx`, `pandas`, `openpyxl`, `xlrd`, `pymupdf`, `pypdf`, `markdown`) or `rg`; for `.heic`/`.heif` mobile photos, convert to PNG/JPEG via `heif-convert` or `pol-py` (`pillow_heif.register_heif_opener()`).
3. Ground every date, speaker title, handle, venue, and `/archive/...` reference in city records via `pol mcp --compact` (`pol.apps`, `pol.describe`, `pol.call` on `archive.index`, `archive.readRange`, `archive.show`, `events.*`) and gate reads (`pol_event_materials`, `pol_search_records`, `pol_get_record`). Never infer an event date from a filename or invent external links.

## 2. Thesis-Driven Editorial Structure & Voice

Write for an intelligent reader who missed the session and wants the real substance:

1. **Lead with the core insight**: open with the central finding, design tension, or concrete problem and why it matters. Cut all throat-clearing ("At a recent gathering...", "In an era of...", "This article explores..."), slide-turn narration ("On the next slide..."), and AI clichés (`delve`, `tapestry`, `underscores`, `testament`).
2. **Argument over inventory**: organize into 3-6 specific thematic `heading` blocks that advance an argument, supported by concrete examples, numbers, counterarguments, and a considered ending — never a mechanical slide-by-slide bullet list or social thread.
3. **Strict evidentiary hygiene**:
   - One main idea per concise paragraph.
   - Keep `timeLabel` (`"MM:SS"`) anchors on key claims and closing Q&A exchanges copied directly from the recording; never interpolate timestamps.
   - Reserve `quote` blocks strictly for verbatim original words at an exact `timeLabel`; write translated speech as plain attributed prose.
   - Separate correlation from causation, preclinical/animal data from human outcomes, and personal experience from general advice (append a brief italic disclaimer on health, legal, or financial topics).
   - Never identify audience members or include private off-mic side conversations.

## 3. Visual Selection, Rendering & Legibility Check

Every illustrated article requires purposeful, verified visuals placed right beside the passage they explain:

1. **Real rendered slide PNGs (`pol-media-prep deck`)**:
   - Inspect candidate `slide-NNN.png` files with `read`. Pick slides carrying substantive diagrams, architectures, tables, or data plots; skip bare cover titles, agenda lists, and thank-you cards.
2. **Editorial illustrations (`pol_draw_illustration`)**:
   - When the source lacks photographic or slide visuals for the lead or a major conceptual turn, call `pol_draw_illustration` with a concrete visual brief matching the article's tone.
3. **Vector charts & explanatory diagrams (`Noto Sans CJK SC`)**:
   - Render custom quantitative charts or system diagrams into `/workspace/output/images/` as PNG (`>= 180` DPI) via SVG + `rsvg-convert` or `pol-py` `matplotlib`.
   - Always configure `font-family="Noto Sans CJK SC, Noto Sans, sans-serif"` (or `matplotlib.rcParams["font.sans-serif"] = ["Noto Sans CJK SC", "DejaVu Sans"]` with `axes.unicode_minus = False`) whenever Chinese labels appear.
4. **Mandatory visual inspection**:
   - Open **every** selected or generated PNG with `read` before delivery to confirm crisp contrast, clean margins, zero clipped labels, and zero missing CJK glyphs.
   - When two or more usable visuals exist, mark one strong landscape image as `cover: true` and place a distinct inline image near the opening plus specific figures beside their matching sections, each with a concise, informative `caption`. With a single usable image, place it inline and omit `cover`.

## 4. Deliver via `pol_deliver_draft`

- **Staged event-recap sessions** (`/workspace/inputs/session.json`): deliver one full-depth, illustrated Edited Article per language edition (`en` and `zh-Hans` on scheduled runs) via `pol_deliver_draft` (`kind: "post_article"`, `body: {"lang": "en" | "zh-Hans", "lead": "...", "blocks": [...]}` and `files` for rendered `work/deck/slide-NNN.png` PNGs). Never submit a raw `edition: "manuscript"` shell or put editorial process notes inside `title` or `lead`.
- **Standalone illustrated articles**: call `pol_deliver_draft` with:
  - `kind`: `"post_article"`
  - `title`: specific headline (`<= 300` chars, zero process labels like `"Draft:"` or `"待审草稿"`)
  - `summary`: 1-2 sentence review summary (`<= 1000` chars)
  - `body`:
    ```json
    {
      "lang": "en",
      "lead": "Concise 2-4 sentence opening framing the core finding and stakes.",
      "blocks": [
        { "kind": "image", "mediaPath": "work/deck/slide-003.png", "slide": 3, "cover": true, "caption": "..." },
        { "kind": "heading", "level": 2, "text": "Specific Section Heading" },
        { "kind": "paragraph", "text": "..." },
        { "kind": "image", "mediaPath": "output/images/architecture.png", "caption": "..." },
        { "kind": "quote", "text": "Exact verbatim quote.", "cite": "Speaker Name" }
      ]
    }
    ```
  - `files`: every workspace image referenced by `mediaPath` (`[{ "path": "work/deck/slide-003.png", "mime": "image/png", "alt": "..." }, ...]`) so the host promotes each blob for one-click owner preview in `Post` and `ZuPost`.
