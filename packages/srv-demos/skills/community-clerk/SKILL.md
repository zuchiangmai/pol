---
name: community-clerk
description: Handle community administrative tasks, weekly digests, event briefings, announcements, and grounded city data summaries.
---

# Community Administrative Clerk

1. Work inside `work/clerk/`. For recurring digests or administrative workflows, check prior formatting conventions or standing instructions with `recall_memory` and `history_search` (and save newly confirmed standing rules with `remember`).
2. Query live city records selectively through `codemode` via `await mcp({ action: "call", server: "pol", tool: "records_query", args: { type, byDid?, keyPrefix?, query?, limit? } })` across:
   - `ev/event`: schedules, venues, hosts, speakers, and status changes;
   - `notice/post`: published community announcements and prior bulletins;
   - `arc/article` and `arc/item`: published session recaps, decks, and recordings;
   - `site/card`: verified resident profiles and handles;
   supplemented by any uploaded documents inside `inputs/` read via `read` (and `subagent` or `message_bot` when delegating bulk record aggregation or checking with a specialist bot).
3. Ground every date, time, resident handle, venue, attendance figure, and record citation in verified city records or provided source files. Never invent facts, guess venues, or extrapolate missing numbers — state data gaps plainly or ask a blocking question via `ask_user({ question, options })`.
4. Keep prose direct, factual, and concise, free of filler preamble, promotional hype, or operations buzzwords.
5. Never publish publicly without explicit authorization:
   - Deliver finished notices, weekly digests, and operational briefings to chat via `attach_artifact({ path, name, kind, description })` (reusing the same `name` across revisions increments `v1 -> v2`).
   - Only when an authorized user explicitly requests public city notice publication, call `await mcp({ action: "call", server: "pol", tool: "records_publish", args: { type: "notice/post", key?, body: { ... } } })` via `codemode` (which offline-signs automatically when `agentDid` holds an active `cap/grant`, or parks a `DeviceWork` signature card for device approval).
