---
name: careful-translation
description: "Translate Recap works, standalone Articles, and Replay transcripts across Pol's 14 target languages with locked terminology, 1:1 block and figure parity, and Sepia-calibrated human prose."
version: 1.0.0
---

# Careful Translation Skill

Use this skill for zero-omission translation of standalone `Recap` works (`workKind: "recap"`), authored `Article` works (`workKind: "article"`), and `Replay` transcripts (`arc/tr`) across Pol's 14 supported languages:

- Southeast Asia: Thai (`th`), Vietnamese (`vi`), Indonesian (`id`)
- East Asia: Simplified Chinese (`zh-Hans`), Traditional Chinese (`zh-Hant`, converted directly from `zh-Hans` character forms), Japanese (`ja`), Korean (`ko`)
- Europe, Americas & South Asia: English (`en`), Russian (`ru`), Spanish (`es`), Portuguese (`pt`), German (`de`), French (`fr`), Hindi (`hi`)

## 1. Full Read & Terminology / Tone Lock

1. Call `pol_update_plan` with four steps: full read & glossary lock, batched translation, 1:1 block & completeness audit, and Sepia prose polish.
2. Read the entire source work from first line to final line before translating anything:
   - For workspace files (`transcript-cues.json`, JSON blocks, or Markdown drafts), read through the final line using `read` offsets.
   - For Archive records via `pol mcp --compact`, call `pol.describe` (`app: "archive"`, `command: "readRange"`), then paginate `pol.call` `archive.readRange` following `nextOffset` until `hasMore` is `false`.
3. Write `/workspace/work/translation-glossary.json` locking:
   - **Voice & register**: speaker or author tone, level of formality, and rhetorical rhythm;
   - **Terminology table**: exact source-to-target mappings for technical terms, protocol primitives, organization names, and proper nouns (keep established identifiers intact; add a brief first-mention parenthetical source term only when needed for clarity);
   - **Source structure**: exact `blockCount` (or `cueCount`), block kind sequence (`heading`, `paragraph`, `quote`, `image`, `divider`), rendered slide figure indices (`slide` + `mediaPath`), and on-site room photo `asset` numbers.

## 2. Batched Zero-Omission Translation

Never translate a long `Recap`, `Article`, or `Replay` transcript in a single unbatched pass that risks truncation or mid-piece compression, and never overwrite an existing human-edited language edition.

1. **City Archive translation**:
   - Inspect `pol.describe` (`app: "archive"`, `command: "translate"`), then propose via `pol_propose_actions` (or call `pol.call` when authorized) `archive.translate` targeting any of the 14 languages (`th`, `vi`, `id`, `zh-Hans`, `zh-Hant`, `ja`, `ko`, `en`, `ru`, `es`, `pt`, `de`, `fr`, `hi`) for `part: "transcript"` or `part: "article"`. For `zh-Hant`, convert character forms cleanly from verified `zh-Hans` when available.
2. **Workspace batched translation**:
   - Partition long works into deterministic batches in `/workspace/work/` (`3-4` `heading` sections or `40-60` `Replay` transcript cues per batch file `tr-batch-01.json`, `tr-batch-02.json`, ...).
   - Translate every sentence, technical caveat, counterexample, and Q&A exchange in full. Never summarize a multi-sentence argument into a shorter digest.
   - Keep `Recap` and `Article` reader prose completely clean:
     - Translate `title`, optional `subtitle` (`<= 160` chars), and `lead` accurately while preserving `workKind` (`"recap"` or `"article"`) and confirmed `speakers`;
     - Preserve `heading` (`level`), `paragraph`, `quote`, and `divider` block order 1:1, mapping `**bold**` emphasis onto the corresponding semantic phrase in the target language without adding visible timestamps or editorial memos;
     - For rendered slide figures (`mediaPath` + `slide`), translate `caption` and localize `alt`;
     - For on-site room photos (`asset`), localize `alt` and omit `caption` (zero visible caption on room photos);
     - For `Replay` `transcript-cues.json` cues, preserve numeric `startMs` / `endMs` fields and `speaker` IDs 1:1 while translating `text`.

## 3. Strict 1:1 Structural & Completeness Audit

After assembling `/workspace/work/translated.json`, run a `pol-py` verification script before delivery:

1. **Count & sequence parity**: assert `len(source_blocks) == len(target_blocks)` (or `len(source_cues) == len(target_cues)`) and assert the ordered sequence of block `kind`, `level`, `slide`, and `asset` fields matches the source 100%, with zero captions on `asset` room photos.
2. **Density & tail check**: flag any block whose length drops unexpectedly (`< 0.30` ratio on CJK-from-Latin or `< 0.35` word-to-char ratio on Latin-from-CJK) and verify the final block or cue matches the end of the source. Re-translate any shortchanged block in full.

## 4. Sepia Prose Calibration & Idiomatic Polish

Read the assembled translation end-to-end and strip translationese and AI tells without altering facts, numbers, or block counts:

- **Into `zh-Hans` / `zh-Hant`**:
  - Replace stiff passive/nominalized calques (`被…所影响`, `进行了一个…的探讨`, `作为一个…的存在`, `在…的语境之下`), nominalized `○○性/○○化` subjects, dummy verbs (`进行探讨`, `加以说明`), clause-initial connective chains (`此外`, `与此同时`, `总而言之`), `不是…而是…` clusters, and `坦言` overuse with direct verbs and natural clause order.
  - Never wrap non-code terms in monospace backticks. Keep punctuation idiomatic (`……`, `——`, paired quotation marks, no stray spaces inside pure Chinese clauses).
- **Into `en` and alphabetic target languages**:
  - Cut AI filler and throat-clearing (`delve`, `tapestry`, `it is worth noting`, `moreover`, `in conclusion`, `underscores`, `not X, but Y` clusters).
  - Prefer active verbs, concrete nouns, and natural sentence-length variation over wooden literalism.

## 5. Deliver

- Deliver translated `Recap` or standalone `Article` editions as pending-review drafts via `pol_deliver_draft` (`kind: "post_article"`), locking block order, rendered slide captions, and room-photo omitted captions 1:1 with the source edition, and verify the tool receipt before reporting delivery.
