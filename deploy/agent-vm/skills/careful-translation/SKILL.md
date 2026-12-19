---
name: careful-translation
description: Contemplative, zero-omission bilingual translation workflow between Simplified Chinese (zh-Hans) and English (en) preserving formatting marks, timestamps, slide anchors, and idiomatic human voice.
---
# Careful Translation Skill (静心翻译)

Use this skill for high-craft bilingual translation (`zh-Hans` <-> `en`) of `Recap` works, standalone `Article` pieces, and timed `Transcript` files where zero omission, locked terminology, and Sepia-calibrated human prose are mandatory.

## 1. Full Read & Terminology / Tone Lock (Before Translating Line 1)

1. Call `pol_update_plan` with four steps: full read & glossary lock, batched translation, 1:1 completeness audit, and idiomatic prose polish.
2. Read the **entire** source text from first line to final line before translating anything:
   - For workspace files (`transcript-cues.json`, Markdown manuscripts, or drafts), read to the final line using `read` offsets.
   - For Archive records via `pol mcp --compact`, call `pol.describe` (`app: "archive"`, `command: "readRange"`), then paginate `pol.call` `archive.readRange` following `nextOffset` until `hasMore` is `false`.
3. Write `/workspace/work/translation-glossary.json` locking:
   - **Voice & register**: speaker tone (conversational first-person talk, rigorous technical essay, or contemplative reflection), level of formality, and rhetorical rhythm;
   - **Terminology table**: exact `zh-Hans` <-> `en` mappings for technical terms, protocol primitives, organization names, and proper nouns (keep established untranslated identifiers intact; add brief first-mention source term in parentheses only when ambiguity would otherwise arise);
   - **Source counts**: exact `sectionCount`, `paragraphCount` (or `cueCount`), list of `slide:N` anchors, and final `[MM:SS]` timestamp.

## 2. Batched Zero-Omission Translation

Never attempt to translate a long talk or manuscript in one unbatched pass that risks output truncation or silent mid-article compression.

1. **City Archive built-in translation** (when the owner asks to trigger city AI translation directly on an existing public Archive take or deck):
   - Inspect `pol.describe` (`app: "archive"`, `command: "translate"`), then propose via `pol_propose_actions` (or run via `pol.call` if write-authorized) `archive.translate` with `{ "takeId": "<id>", "lang": "zh-Hans" | "en", "part": "transcript" | "article" }`.
2. **Workspace batched translation** (for custom manuscripts, transcripts, and editorial articles):
   - Partition the source into deterministic batches in `/workspace/work/` (3-4 manuscript `## ` sections or 40-60 transcript cues per batch file `tr-batch-01.md`, `tr-batch-02.md`, ...).
   - Translate every sentence in full detail. Never summarize a multi-sentence argument, anecdote, example, or Q&A exchange into a shorter digest.
   - Preserve exact structural markers 1:1:
     - Top `# Translated Title` and lead paragraph;
     - Section headers `## Translated Chapter Title @MM:SS #N` with identical `@MM:SS` and `#N`;
     - Subheadings `### Translated Subheading`;
     - Paragraph, bullet, and numbered-step timestamps (`[MM:SS] ...`, `- [MM:SS] **Topic.** ...`, `1. [MM:SS] ...`);
     - `**bold**` emphasis spans (`marks`) mapped onto the corresponding semantic phrase in the target language;
     - Direct quotes (`> [MM:SS] ...` + `> — Speaker`) and inline slide figures (`![Translated informative caption](slide:N)`) with the exact same `slide:N`;
     - Closing italic disclaimers (`*...*`).

## 3. Strict 1:1 Structural & Completeness Audit

After assembling `/workspace/work/translated.md` (or `.json`), run a `pol-py` verification script before moving on:

1. **Count parity**: assert `len(source_sections) == len(target_sections)` and `len(source_blocks_in_sec[i]) == len(target_blocks_in_sec[i])` for every section `i` (or `len(source_cues) == len(target_cues)`).
2. **Anchor parity**: assert the ordered sequence of `@MM:SS`, `#N`, `[MM:SS]`, block kinds (`sub`, `point`, `step`, `quote`, `figure`, `note`), and `slide:N` IDs matches the source sequence 100%.
3. **Density & tail check**: flag any paragraph whose length drops unexpectedly (`zh-Hans` char count `< 0.30 * en_chars`, or `en` word count `< 0.35 * zh_cjk_chars`) and verify the final timestamp equals the source's final timestamp. Re-translate any shortchanged block in full.

## 4. Sepia Prose Calibration & Idiomatic Polish

Read the assembled translation end-to-end and strip translationese and AI tells without altering facts, numbers, or block counts:

- **Into `zh-Hans`**:
  - Replace stiff passive/nominalized calques (`被…所影响`, `进行了一个…的探讨`, `作为一个…的存在`, `在…的语境之下`), nominalized `○○性/○○化` subjects, dummy verbs (`进行探讨`, `加以说明`), clause-initial connective chains (`此外`, `与此同时`, `总而言之`), `不是…而是…` clusters, and `坦言` overuse with direct, natural Chinese verbs and clean clause order.
  - Never wrap non-code terms (such as PCSK9 or N=157) in monospace backticks. Keep punctuation idiomatic (`……`, `——`, paired quotation marks, no stray spaces inside pure Chinese clauses) while preserving exact structural markers.
- **Into `en`**:
  - Cut AI filler and throat-clearing (`delve`, `tapestry`, `it is worth noting`, `moreover`, `in conclusion`, `underscores`, `not X, but Y` clusters).
  - Prefer active verbs, concrete nouns, and natural sentence-length variation over wooden literalism.

## 5. Deliver

- Deliver translated `Recap` or standalone `Article` editions via `pol_deliver_draft` (`kind: "post_article"`), locking block order, images, and room-photo omitted captions 1:1 with the source edition.
