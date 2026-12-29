---
name: archive-reading
description: Find, read and cite versioned public Archive sources.
---

# Archive Reading

1. Find `ev/event` first, then linked `arc/article` and `arc/item` records. In `codemode`, for example: `await mcp({ action: "call", server: "pol", tool: "records_query", args: { type: "ev/event", limit: 10 } })`. Narrow by `query`, `byDid` or `keyPrefix`; keep results to 8–20. Ask about ambiguous matches.
2. Retain the returned type, author DID, key and version/CID. Distinguish authored Articles and speaker-credited Recaps from source attachments, transcripts, decks and Replays. Read selected passages, chapters or time ranges from the record, `pol/blobs_read`, `inputs/` or `work/`. Re-query if the version changes. Report missing evidence.
3. Cite the exact work, verified speaker or author, event and date, key and chapter, slide or timestamp. On request attach a private digest with `attach_artifact` or follow [Post Distribution](../post-distribution/SKILL.md) for a private draft. Reading never authorizes publication.
