---
name: archive-manuscript
description: Retired deck-bundled manuscript alias. Pair Slides + Audio into a Replay via archive.createReplay, and route all Recap and Article authoring to illustrated-article.
---
# Replay Pairing & Unified Recap Routing

Legacy `@MM:SS #N` deck-bundled manuscripts are retired. `Replay` (synced `Slides` + `Audio` / `Transcript` playback) and `Recap` (independent 7:2:1 talk or discussion article) are 100% independent works — fulfill whichever one (or both) the user requests:

1. **`Replay` only (slides + audio synced on `arc/flip`, zero embedded prose)**:
   - When an event has both `Slides` (`.pptx`, `.pdf`, including `.pptx.pdf` and landscape presentation PDFs) and `Audio`, stage materials via `pol_event_materials` (`stage: true`), inspect per-slide text and page count, and align slide page turns without generating a `Recap`:
     - Render and align page turns:
       ```sh
       pol-media-prep deck /workspace/inputs/deck.pptx --out /workspace/work/deck --dpi 150
       pol-media-prep align --deck /workspace/work/deck/deck-manifest.json --transcript /workspace/work/transcript/transcript-cues.json --out /workspace/work/aligned.json
       ```
     - Propose `archive.createReplay` (passing `channel`, `slides`, `recording`, `flips`, `end`, and `expect: { slides, pages }`) or `archive.addDeck` + `archive.saveFlips` via `pol_propose_actions` so the owner creates or updates a pure `Replay`.
2. **`Recap` only (`Speaker`, optional human `Editor`; never credit the city or assistant) or standalone `Article` (`Author`)**:
   - Load `/opt/pol-agent/skills/illustrated-article/SKILL.md` (or `.pol/bot-skills/illustrated-writing/SKILL.md` on a personal bot) and follow the unified **7:2:1 pure-article `Recap` + Sepia** writing standard (`body.workKind: "recap"` for talk/panel/transcript Recaps, `body.workKind: "article"` for original essays). Do not propose `archive.createReplay` unless the user also asked for a `Replay`.
   - For public events with a personal assistant, prefer `pol_event_materials` (`draft: { brief, language, subtitleLanguages, allowTranscriptOnly }`) so host audio repair and multimodal `reviewRecap` run automatically; slide-less audio sessions and transcript-only sessions produce standalone `Recap` works (`arc/article`, `kind: "recap"`) without requiring an `arc/deck`.
3. **Both `Replay` and `Recap` requested**:
   - Propose `archive.createReplay` with aligned `flips` + `end` AND draft the standalone `7:2:1` `Recap` independently.
