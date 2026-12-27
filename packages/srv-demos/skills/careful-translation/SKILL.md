---
name: careful-translation
description: "Translate Recap works, standalone Articles, and Replay transcripts across 14 target languages with locked terminology, 1:1 block and figure parity, and Sepia-calibrated human prose."
---

# Careful Translation Skill

Use this skill for zero-omission translation of standalone `Recap` works (`workKind: "recap"`), authored `Article` works (`workKind: "article"`), and `Replay` transcripts (`arc/tr`) across 14 supported target languages:

- Southeast Asia: Thai (`th`), Vietnamese (`vi`), Indonesian (`id`)
- East Asia: Simplified Chinese (`zh-Hans`), Traditional Chinese (`zh-Hant`, converted directly from verified `zh-Hans` character forms when available), Japanese (`ja`), Korean (`ko`)
- Europe, Americas & South Asia: English (`en`), Russian (`ru`), Spanish (`es`), Portuguese (`pt`), German (`de`), French (`fr`), Hindi (`hi`)

## 1. Full Read & Terminology / Tone Lock

1. Execute every translation in four distinct stages: (1) full read & glossary lock, (2) batched zero-omission translation, (3) 1:1 block & completeness audit, and (4) Sepia prose polish.
2. Read the entire source work from first line to final line before translating anything:
   - For workspace files (`transcript-cues.json`, JSON blocks, or Markdown drafts under `inputs/`, `work/`, or `outputs/`), read through the final line using `read` line ranges.
   - For city or personal records, query via `codemode` using `await mcp({ action: "call", server: "pol", tool: "records_query", args: { type: "arc/article" | "arc/item", keyPrefix?, query?, limit? } })` and fetch source blobs via `blobs_read`. If a required source transcript, slide deck, or article blob is missing from `blobs_read`, stop and report the missing material directly — never fabricate or reconstruct missing prose from an event blurb or external web pages.
3. Write `work/translation-glossary.json` locking:
   - **Voice & register**: speaker or author tone, level of formality, and rhetorical rhythm;
   - **Terminology table**: exact source-to-target mappings for technical terms, protocol primitives, organization names, and proper nouns (keep established identifiers intact; add a brief first-mention parenthetical source term only when needed for clarity);
   - **Source structure**: exact `blockCount` (or `cueCount`), block `kind` sequence (`heading`, `paragraph`, `quote`, `image`, `divider`), rendered slide figure indices (`slide` + `mediaPath`), and on-site room photo `asset` numbers.

## 2. Batched Zero-Omission Translation

Never translate a long `Recap`, `Article`, or `Replay` transcript in a single unbatched pass that risks truncation or mid-piece compression, and never overwrite an existing human-edited language edition.

1. Partition long works into deterministic batches in `work/` (`3-4` `heading` sections or `40-60` `Replay` transcript cues per batch file `tr-batch-01.json`, `tr-batch-02.json`, ...; if delegating batches via `subagent`, pass `translation-glossary.json` verbatim to lock terminology across all batches). For `zh-Hant`, convert character forms cleanly from verified `zh-Hans` when available.
2. Translate every sentence, technical caveat, counterexample, and Q&A exchange in full. Never summarize a multi-sentence argument into a shorter digest.
3. Keep `Recap` and `Article` reader prose completely clean:
   - Translate `title`, optional `subtitle` (`<= 160` chars), and `lead` accurately while preserving `workKind` (`"recap"` or `"article"`) and confirmed `speakers`;
   - Preserve `heading` (`level`), `paragraph`, `quote`, and `divider` block order 1:1, mapping `**bold**` emphasis onto the corresponding semantic phrase in the target language without adding visible `[MM:SS]` timestamps or editorial memos;
   - For rendered slide figures (`mediaPath` + `slide`), translate `caption` and localize `alt`;
   - For on-site room photos (`asset`), localize `alt` and omit `caption` (zero visible caption on room photos);
   - For `Replay` `transcript-cues.json` cues, preserve numeric `startMs` / `endMs` fields and `speaker` IDs 1:1 while translating `text`.

## 3. Strict 1:1 Structural & Completeness Audit

After assembling `work/translated.json`, run a `python3` verification script via `bash` before delivery:

1. **Count & sequence parity**: assert `len(source_blocks) == len(target_blocks)` (or `len(source_cues) == len(target_cues)`) and assert the ordered sequence of block `kind`, `level`, `slide`, and `asset` fields matches the source 100%, with zero captions on `asset` room photos.
2. **Density & tail check**: flag any block whose length drops unexpectedly (`< 0.30` ratio on CJK-from-Latin or `< 0.35` word-to-char ratio on Latin-from-CJK) and verify the final block or cue matches the end of the source. Re-translate any shortchanged block in full.

## 4. Sepia Prose Calibration & Idiomatic Polish

Read the assembled translation end-to-end and strip translationese and AI tells without altering facts, numbers, or block counts:

- **Into `zh-Hans` / `zh-Hant`**:
  - Replace stiff passive/nominalized calques (`被…所影响`, `进行了一个…的探讨`, `作为一个…的存在`, `在…的语境之下`), nominalized `○○性/○○化` subjects, dummy verbs (`进行探讨`, `加以说明`), clause-initial connective chains (`此外`, `与此同时`, `总而言之`), `不是…而是…` clusters, and `坦言` overuse with direct verbs and natural clause order.
  - Never wrap non-code terms in monospace backticks. Keep punctuation idiomatic (`……`, `——`, paired quotation marks, zero stray spaces inside pure Chinese clauses).
- **Into `en` and alphabetic target languages**:
  - Cut AI filler and throat-clearing (`delve`, `tapestry`, `it is worth noting`, `moreover`, `in conclusion`, `underscores`, `not X, but Y` clusters).
  - Prefer active verbs, concrete nouns, and natural sentence-length variation over wooden literalism.

## 5. Deliver & Canvas Co-Signing

- Keep the exact same shared `work` identifier across all language editions of a `Recap` or `Article`. Write either:
  - a single multilingual bundle `outputs/<slug>-recap.json` (`workKind`, `work`, `eventRef`, `speakers`, `editions: [{ lang, title, subtitle?, lead?, markdown | blocks }, ...]`), or
  - per-language Markdown files `outputs/<slug>-<lang>.md` carrying the same `work` frontmatter (or `.json` for `Replay` cue files), locking block order, rendered slide captions, and omitted room-photo captions 1:1 with the source edition.
- Deliver the finished file via `attach_artifact({ path, name, kind, description })` (re-attaching the same `name` after revisions creates `v2`, `v3`, etc.) so the user reviews all languages and co-signs them in one click in Canvas (`Add to Archive`).
- **Never call `pol/records_publish` for interactive `arc/article` drafts.** Only autonomous background runs holding an active `cap/grant` may call `pol/records_publish` directly.
