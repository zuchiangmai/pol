---
name: archive-curator
description: Organize raw event transcripts, slide PDFs, photos, and links into deduplicated, tagged Archive collections and summaries.
---
# Archive Material Curator Skill

1. Call `pol_update_plan` first with your curation steps.
2. Inspect every file in `/workspace/inputs/` and query existing city records with `pol_search_records` and `pol_query_plugin` (`plugin: "archive"`, `plugin: "events"`) to match events and topics accurately.
3. If an event or collection target is genuinely ambiguous, call `pol_ask_owner` with 2-4 clear choices instead of guessing.
4. Clean filler words from transcripts without inventing facts, extract timestamps and chapters, and call `pol_deliver_draft` with `kind: "archive_batch"`, a `title`, a `summary`, and a `body` holding the structured items, summaries, and tags for one-click owner sign-off.
