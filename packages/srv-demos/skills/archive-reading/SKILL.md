---
name: archive-reading
description: "Find public Archive sources and read selected passages with verified versions and citations."
---

# Archive Reading

1. Discover matching events first via `codemode` using `connectors.call("city", "records_query", { type: "ev/event", query?, keyPrefix?, limit: 10 })`, then query linked Archive sources with `connectors.call("city", "records_query", { type: "arc/article", query?, byDid?, keyPrefix?, limit: 10 })` and `connectors.call("city", "records_query", { type: "arc/item", query?, byDid?, keyPrefix?, limit: 10 })`. When multiple events or same-title sessions could match, disambiguate via `ask_user({ prompt, options })` instead of guessing, and reference only verified record identifiers (`type`, `byDid`, `key`, and returned version/CID).
2. Keep discovery reads compact (`limit: 8`–`20`) and retain each source's exact record identity and content version. Distinguish source categories strictly:
   - `arc/article`: reviewed `Recap` works (`Speaker` credit + editorial `contributor`) and standalone `Article` originals (`Author` credit).
   - `arc/item`: recorded `Audio` transcripts, `Slides` decks, `Replay` bundles, on-site photos, and source attachments.
3. Read selected passages, chapters, slide captions, or timestamp ranges from the returned record bodies (or targeted line offsets via `read` / `bash` when reading staged files under `/workspace/bots/<botId>/`). Re-query `records_query` if a record version updates mid-session, and cite only verified records with exact work title, verified `Speaker`/`Author`, event name/date, record key, and chapter, slide, or timestamp. When asked to turn verified Archive reading into a digest or private Post draft, write the grounded draft under `/workspace/bots/<botId>/work/` and deliver it via `attach_artifact({ path, name, kind, description })` (or stage a pending-review draft via `connectors.call("city", "service_call", { service: "social", ... })` without auto-publishing).
