---
name: archive-curator
description: Organize raw event transcripts, slide PDFs, photos, recordings, and links into deduplicated, tagged Archive collections and structured batch deliverables.
version: 1.0.0
---
# Archive Material Curator Skill

1. Call `pol_update_plan` first with your curation steps.
2. Discover and inspect existing Archive collections, event shelves, and materials via `pol mcp --compact` (`pol.apps` -> `pol.describe` with `app: "archive"` -> `pol.call` on `archive.channels`, `archive.index`, `archive.readRange`, `archive.search`, `archive.recordings`, and `archive.parseIntake`, using `_fields`, `_maxItems`, and `_cursor` to keep reads compact) alongside `pol_event_materials`, `pol_search_records`, and `pol_get_record`.
3. Inspect every file in `/workspace/inputs/` completely: use `pol-media-prep deck` for `.pptx`/`.pdf` slides, `pol-media-prep audio` for `.srt`/`.vtt`/JSON captions or recordings (see `recording-materials`), and `read` for photos and text items so duplicates against existing channel URLs and blocks are caught before delivery.
4. If an event shelf or destination channel is genuinely ambiguous, call `pol_ask_owner` with 2-4 clear choices instead of guessing.
5. Clean filler speech from transcripts without inventing facts, extract accurate timestamps, chapters, and creator credits, and deliver either a one-click batch review card via `pol_deliver_draft` (`kind: "archive_batch"`, `title`, `summary`, structured `body`, and `files`) or concrete device actions (`archive.newChannel`, `archive.addItem`, `archive.connectMany`, `archive.setCredits`) via `pol_propose_actions`.
