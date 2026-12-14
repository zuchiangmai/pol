---
name: archive-manuscript
description: Align slide decks and timestamped transcripts into full-fidelity Archive Manuscripts with embedded slide figures and publish or propose them to Pol Archive.
---
# Archive Manuscript Composition & Upload Skill

Use this skill to synthesize a presentation deck (`.pptx`/`.pdf`) and a recording/transcript into a structured Pol Archive `Manuscript` (`arc/article`) and publish or propose it to Pol Archive.

## 1. Prepare Slides & Normalized Transcript Cues

1. Call `pol_update_plan` with 5 steps: prepare deck & transcript, align cues to slides, compose full-fidelity manuscript, run bounds & coverage audit, and deliver to Archive.
2. Render real slide PNGs and extract structured per-slide text (`title`, `bullets`, `text`, `notes`):
   ```sh
   pol-media-prep deck /workspace/inputs/deck.pptx --out /workspace/work/deck --dpi 150
   ```
   Open key `slide-NNN.png` files with `read` so every visual diagram, chart, or architecture figure gets a specific, accurate caption.
3. Prepare `/workspace/work/transcript/transcript-cues.json` using `pol-media-prep audio` (follow `recording-materials` if raw audio still needs chunking and `pol_transcribe_audio`).

## 2. Align Speech to Slides (`pol-media-prep align`)

1. Run deterministic slide-transcript alignment (passing `--flips` whenever recorded `arc/flip` timestamps exist):
   ```sh
   pol-media-prep align \
     --deck /workspace/work/deck/deck-manifest.json \
     --transcript /workspace/work/transcript/transcript-cues.json \
     --out /workspace/work/aligned.json
   ```
2. Verify `/workspace/work/aligned.json`:
   - Confirm `coverage.complete` is `true` and `assignedCues == totalCues` (zero dropped cues).
   - Check `missingSlides`: bare cover cards, section dividers, or thank-you slides may have no speech, whereas substantive content slides should be embedded where their topic is discussed.

## 3. Compose the Structured Archive `Manuscript`

Pol Archive stores an edited deck article as a `Manuscript` (`{ title, lead, sections: [{ slide, t, title, paragraphs: [{ t, text, kind?, marks?, cite?, slide? }] }] }`), compiled from deterministic Manuscript Markdown:

```markdown
# Clear, Specific Talk Title

2-4 sentence editorial lead introducing the central question, context, and takeaway.

## Chapter Title @0:00 #1

[0:00] Full-fidelity edited prose organized into clear written paragraphs, using **bold phrases** (`marks`) for core claims.

![Concise caption explaining what slide 2 shows](slide:2)

### Subtopic or Guided Exercise

- [4:15] **Key mechanism.** Complete explanation preserving numbers, units, and reasoning...

1. [6:30] First concrete step...

> [9:10] Memorable verbatim sentence in the speaker's exact words.
> — Speaker Name

*Informational note only; not medical, legal, or financial advice.*
```

### Editorial & Structural Invariants

1. **Full-fidelity edited transcript, never a short summary**:
   - Compose section by section from `aligned.json` (write per-part files in `/workspace/work/part-NN.md` for long talks so output length limits never compress later chapters).
   - Retain all substantive arguments, stories, experiments, numbers, caveats, and Q&A (use `## Q&A @MM:SS #N` or `## 现场问答 @MM:SS #N`; never name audience members).
   - Cut only mic/slide checks, stutters, and filler words.
2. **Slide & timestamp discipline**:
   - Embed every substantive content slide once as `![Informative caption](slide:N)` (`1 <= N <= pages`) right where that concept is explained; **never embed the same `slide:N` more than once**.
   - Every chapter `## Title @MM:SS #N` and `[MM:SS]` block must stay monotonically non-decreasing within `0:00..durationMs`, with `#N` in `1..pages`.
   - Use `**bold**` selectively on key thesis clauses (compiled into `marks: [[start, end], ...]`).

## 4. Deterministic Pre-Upload Audit

Before uploading, run a `pol-py` check over `/workspace/work/manuscript.md` verifying:
- `# Title` (`<= 200` chars) and lead paragraph (`<= 4000` chars) exist at the top;
- Every `## ` section has a title, valid `@MM:SS` (`0 <= t <= durationMs`), valid `#N` (`1 <= N <= pages`), non-decreasing paragraph timestamps, and at least one non-figure text paragraph (`<= 4000` chars each);
- Every `![caption](slide:N)` has `1 <= N <= pages` with **zero duplicate `N`** across the entire manuscript;
- The final section reaches the closing minutes of `transcript-cues.json`.

If bilingual output is requested, load `careful-translation` to produce the paired `zh-Hans` / `en` manuscript with identical section, timestamp, and `slide:N` layout.

## 5. Upload & Publish to Pol Archive

Inspect exact Archive schemas via `pol mcp --compact` (`pol.describe` with `app: "archive"`, commands `channels`, `addDeck`, `saveFlips`, `saveArticle`) when available, then deliver according to session credentials:

1. **Resident Owner Signing (`pol_propose_actions` — preferred for deck blocks & manuscripts)**:
   - Query `pol.call` `archive.channels` / `archive.index` (`kind: "deck"`) to find the existing deck block `id` or target `channel`.
   - Call `pol_propose_actions` with ordered actions:
     - `archive.addDeck` (if the deck block is not yet in Archive; or use `pol_synthesize_deck_article` when one-shot host blob minting + deck synthesis is desired);
     - `archive.saveFlips` (`{ "id": "<deckBlockId>", "flips": [...aligned.flips], "end": <durationMs> }`);
     - `archive.saveArticle` (`{ "id": "<deckBlockId>", "lang": "", "markdown": "<full verified markdown>" }`, plus a second `archive.saveArticle` action with `lang: "zh-Hans"` or `"en"` when delivering a bilingual pair).
2. **Delegated City Pass (`POL_CAP_CID` granting `agent/publish-archive`)**:
   - When authorized to publish public `arc/item` records directly under the city key, call `pol_publish_city_archive` (`title`, `kind: "text"` or `"transcript"`, `text`, `about`, `desc`, `tags`).
3. **Structured Batch Deliverable (`pol_deliver_draft`)**:
   - When packaging workspace slide images, manuscripts, and metadata for one-click device review without a pre-existing deck block ID, call `pol_deliver_draft` with `kind: "archive_batch"`, `title`, `summary`, structured `body` (`manuscript`, `flips`, `durationMs`, `pages`, `tags`), and `files` listing the rendered `work/deck/slide-NNN.png` assets.
