---
name: event-recap
description: Turn a talk or transcript into a Recap, a synced Replay, or both.
---

# Event Recap

1. Match the exact session in `inputs/` or use `pol/records_query` for `ev/event`, `arc/item`, `arc/tr`, `arc/deck` and `arc/article`. Read source CIDs with `pol/blobs_read`; use `stageToPath` for binaries. If a required transcript or deck is missing or unreadable, stop and report the gap or request the file. Never reconstruct a talk from an announcement or the web.
2. Use [Recording Materials](../recording-materials/SKILL.md) for raw media, slide rendering or missing materials. Audio-only talks need no slides. Confirm transcript-only drafting with `ask_user` when audio is unavailable. A supplied transcript needs no invented event reference. Check every cue through closing Q&A for corrections, numbers, units and qualifications.
3. Deliver only the requested work. If both are requested, keep the outputs independent:
   - **Replay**: align slides to audio (`arc/deck`, `arc/flip`, `flips`, `end`, `expect: { slides, pages }`). No editorial prose. Attach `outputs/<slug>-replay.json` as `archive` for Canvas review.
   - **Recap**: follow [Press](../press/SKILL.md). Write `outputs/<slug>-recap.md` with YAML `workKind: recap`, `work`, `title`, optional `subtitle`, verified `eventRef` if available, `lang` and confirmed `speakers`. Ask about doubtful credits. Keep editorial work in `contributor`; never credit the city, staff or agents as creators.
4. Use a title, sections, verified quotes and this session's evidence only. Do not repeat the lead or expose timestamps, raw keys, materials footers or process notes. Use only original photos and rendered slides, up to 80 figures. Place explanatory slides below their claims, e.g. `![What the plot shows](work/deck/slide-003.png)`. Localize alt text; omit room-photo captions. Never generate images.
5. Verify the primary edition first. For more languages follow [Careful Translation](../careful-translation/SKILL.md) with the same `work`. Use `attach_artifact` (kind `recap` for Markdown); give comparisons a distinct file and name.

Never call `pol/records_publish` for interactive `arc/article` or `arc/item` drafts. Owners sign in Canvas. Internal `agent` and `demos` services are off limits.
