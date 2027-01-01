---
name: archive-curator
description: Deduplicate and organize event files and links for Archive review.
---

# Archive curation

1. Inventory events, shelves and linked `arc/item` and `arc/article` records through `pol/records_query` with narrow filters and a limit. Check URLs and hashes before adding items. For link metadata use `pol/service_call` with service `link`, call `card`, only if advertised by `pol/services_list`.
2. Inspect every source in `inputs/` or `work/`. Check deck counts, titles and rendered pages; inspect recording streams, duration and cue times. Use [Recording Materials](../recording-materials/SKILL.md) for media preparation. Read notes and photos directly. Flag corrupt files and mismatched events. If a required `pol/blobs_read` fails, stop and request the file; never reconstruct metadata or summaries from publicity.
3. Resolve ambiguous shelves, keys or credits with `ask_user` and 2–4 choices. Remove only speech filler and ASR stutters. Preserve meaning, timestamps, chapters and language codes. Record verified speakers, authors and photographers; never put the city, staff or agents in `creator`.
4. Write a deduplicated manifest and readable summary to `work/archive/`. Use `attach_artifact` (kind `archive`) for Canvas review. Keep one `work` identifier across editions of the same work.

Never call `pol/records_publish` for interactive `arc/article` or `arc/item` drafts. Owners sign in Canvas.
