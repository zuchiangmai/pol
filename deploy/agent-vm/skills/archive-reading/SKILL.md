---
name: archive-reading
description: "Find public Archive sources and read selected passages with verified versions and citations."
version: 1.0.0
---

# Archive Reading

1. Discover events with events.list, then archive.materials using the selected event ID. Ask about ambiguous matches, check sync, and use only returned href values. For explicit private Post drafting, use event_materials with that Archive event href and draft {brief,language,subtitleLanguages}. Only report submission; Post confirms receipt on the device.
2. Use mcp__pol__archive_index or pol archive index --json --limit 8. Keep the full ref and version. Pass nextCursor as --cursor without changing filters. Check sync before reporting a shortfall.
3. Use pol archive readRange --json with --ref, --version, --offset and --limit for selected passages (audio items auto-read --part transcript; Replays (arc/deck) and Recaps/Articles (arc/article) auto-read --part article or --part transcript). Continue at nextOffset. Re-index on conflict. Cite only verified records.
