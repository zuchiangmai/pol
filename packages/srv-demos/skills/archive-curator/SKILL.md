---
name: archive-curator
description: Organize raw event transcripts, slide PDFs, photos, recordings, and links into deduplicated, tagged Archive collections and structured batch deliverables.
---

# Archive Material Curator

1. Plan curation in clear stages inside `work/archive/`: inventory existing city Archive shelves, inspect every raw source file, deduplicate and clean metadata/transcripts, surface a batch review artifact, and publish approved `arc/item` records.
2. Discover existing Archive collections, event shelves, and linked materials through `codemode` via `await mcp({ action: "call", server: "pol", tool: "records_query", args: { type: "arc/item" | "arc/article" | "ev/event", byDid?, keyPrefix?, query?, limit? } })` (and `await mcp({ action: "call", server: "pol", tool: "service_call", args: { service: "link", call: "...", arguments: { ... } } })` when resolving canonical links). Keep queries compact with explicit `limit` and `keyPrefix` filters so existing URLs, hashes, and talk shelves are checked before staging new items.
3. Inspect every incoming file in `` completely before curating:
   - Slide decks (`.pdf`, `.pptx`): extract page counts, titles, and rendered slide PNGs with standard Linux tools (`pdfinfo`, `pdftoppm`, LibreOffice, or Python scripts in `bash`) and inspect representative frames with `read`.
   - Captions and recordings (`.srt`, `.vtt`, JSON transcripts, `.mp3`, `.m4a`, `.mp4`): inspect duration, streams, and timestamped cues via `ffprobe`/`ffmpeg` or Node/Python scripts in `bash` plus `read`.
   - Photos and notes: view images and text files directly with `read` to catch duplicates, corrupt assets, or mismatched events against existing `arc/item` records.
4. When an event shelf, collection key, or speaker credit is genuinely ambiguous, call `ask_user({ question, options })` with 2–4 concrete choices rather than guessing.
5. Clean spoken filler (`uh`, false starts, repeated ASR stutters) from transcripts without inventing facts or altering technical meaning; extract accurate timestamps, chapter headings, language codes, and verified human creator credits (`Speaker`, `Author`, `Photographer` — never crediting the city, staff, or agents as `creator`). Write the deduplicated curation manifest and readable summary to `work/archive/` and attach it via `attach_artifact({ path, name, kind, description })` (reusing `name` across revisions increments `v1 -> v2`). When the user confirms publishing to the Archive, call `await mcp({ action: "call", server: "pol", tool: "records_publish", args: { type: "arc/item", key, body } })` via `codemode` (offline-signing automatically when `agentDid` holds `cap/grant`, or parking a `DeviceWork` user signature card).
