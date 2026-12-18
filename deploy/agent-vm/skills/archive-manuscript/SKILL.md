---
name: archive-manuscript
description: Retired deck-bundled manuscript alias. Pair Slides + Audio into a Replay via archive.composeArticle, and route all Recap and Article authoring to illustrated-article.
---
# Replay Pairing & Unified Recap Routing

Legacy `@MM:SS #N` deck-bundled manuscripts are retired. `Replay` (synced `Slides` + `Audio` / `Transcript` playback) and `Recap` (edited talk or discussion article) are two separate works:

1. **`Replay` (slides + audio synced on `arc/flip`, zero embedded prose)**:
   - When an event has both `Slides` (`.pptx`, `.pdf`, including `.pptx.pdf` and landscape presentation PDFs) and `Audio`, pair or align slide page turns without bundling an article onto the deck:
     - Render and align page turns if needed:
       ```sh
       pol-media-prep deck /workspace/inputs/deck.pptx --out /workspace/work/deck --dpi 150
       pol-media-prep align --deck /workspace/work/deck/deck-manifest.json --transcript /workspace/work/transcript/transcript-cues.json --out /workspace/work/aligned.json
       ```
     - Propose `archive.composeArticle` (passing `channel`, `slides`, `recording`, and omitting `markdown`) or `archive.addDeck` + `archive.saveFlips` via `pol_propose_actions` so the owner creates or updates a pure `Replay`.
2. **`Recap` (`Speaker` + `Editor`) and standalone `Article` (`Author`)**:
   - Load `/opt/pol-agent/skills/illustrated-article/SKILL.md` (or `.pol/bot-skills/illustrated-writing/SKILL.md` on a personal bot) and follow the unified **7:2:1 pure-article `Recap` + Sepia** writing standard.
   - For public events with a personal assistant, prefer `pol_event_materials` (`draft: { brief, language, subtitleLanguages, allowTranscriptOnly }`) so host audio repair and multimodal `reviewRecap` run automatically; slide-less audio sessions and transcript-only sessions produce standalone `Recap` works (`arc/article`, `kind: "recap"`) without requiring an `arc/deck`.
