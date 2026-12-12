---
name: illustrated-article
description: Turn long manuscripts, transcripts, slide decks, or multi-file notes into structured, visually illustrated Post article drafts.
---
# Illustrated Article Editorial Skill

1. Call `pol_update_plan` first with 4-6 clear steps.
2. Read input files from `/workspace/inputs/` in full, never guess from a preview: `pol-py` with `pypdf`, `pymupdf`, `pptx` (python-pptx), `docx`, or `markdown`, or `rg` for plain text. For a `.pptx`/`.pdf` deck, prefer `pol_inspect_deck`; render slides locally with `soffice --headless --convert-to pdf` then `pdftoppm -png -r 110` when you need to look at them.
3. Ground dates, venues, speakers, and archive links in city records (authorized Pol CLI reads, `pol_search_records`, `pol_get_record`).
4. Organize into clear chapters with strong headings, concise paragraphs, and pull-quotes.
5. For each visual slot, either call `pol_draw_illustration` (editorial illustrations) or render crisp vector charts and diagrams via SVG + `rsvg-convert` or `matplotlib` into `/workspace/output/images/` (Chinese text uses the `Noto Sans CJK SC` font), then open the PNG with `read` to check legibility and layout.
6. Call `pol_deliver_draft` with `kind: "post_article"`, a `title`, a `summary`, a `body` of `{ "lead": ..., "blocks": [...] }` (`heading`, `paragraph`, `quote`, and `image` blocks whose `mediaPath` is the workspace image path), and list those images in `files`, so the owner can preview and sign in one click.
