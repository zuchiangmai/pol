---
name: careful-translation
description: Translate complete Articles, Recaps or timed transcripts with 1:1 structure.
---

# Careful Translation

Languages: `th`, `vi`, `id`, `zh-Hans`, `zh-Hant`, `ja`, `ko`, `en`, `ru`, `es`, `pt`, `de`, `fr`, `hi`. Prefer verified `zh-Hans` for character conversion to `zh-Hant`. Never overwrite a human-edited edition.

1. **Read and lock.** Read through the final line in `inputs/`, `work/`, `outputs/` or the selected edition from `pol/records_query`. Check existing translations. If a required `pol/blobs_read` fails, stop and request the file. In `work/translation-glossary.json` record tone, term mappings, proper names, block or cue count, ordered kinds, slide indices and photo assets.
2. **Translate in order.** For long works batch 3–4 sections or 40–60 cues per numbered file in `work/`. Give each delegated batch the glossary. Preserve every argument, counterexample, caveat and Q&A exchange. Translate title, optional subtitle (≤160 characters) and lead. Keep `workKind`, `work`, speakers, event reference, links, heading levels, quotes, dividers and equivalent emphasis. No reader-facing timestamps or memos. Translate slide captions and alt text; localize photo alt text without captions. For Replay cues translate only `text`, preserving speaker IDs, `startMs` and `endMs`.
3. **Audit.** Compare `work/translated.json` to the source with Python. Require identical counts and ordered `kind`, `level`, `slide`, `mediaPath` and `asset` values or matching cue IDs and times. Check the tail and unexpected drops (CJK/Latin character ratio below 0.30 or Latin words/CJK characters below 0.35). Retranslate omissions.
4. **Polish, then verify.** For prose use the [Press translation route](../press/actions/press-translate/SKILL.md), [De-AI](../press/actions/press-deai/SKILL.md) and [Verify](../press/actions/press-verify/SKILL.md). Remove translationese without changing claims or numbers. For transcripts preserve timing and voice. Recheck parity after edits.
5. **Deliver.** Use one shared `work` ID across all languages. Attach either `outputs/<slug>-<lang>.md` files with matching frontmatter or one `outputs/<slug>.json` with `workKind`, `work`, applicable `eventRef` and `speakers`, and `editions` (each with `lang`, `title`, optional `subtitle` and `lead`, and `markdown` or `blocks`). Use JSON for cues. Deliver via `attach_artifact` for a single Canvas review and signature.

Never call `pol/records_publish` for interactive `arc/article` or `arc/item` drafts. Owners sign in Canvas.
