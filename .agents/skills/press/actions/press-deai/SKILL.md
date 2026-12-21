---
name: press-deai
description: Perform the required Sepia structural and line edits on a complete draft. Diagnose without rewriting for review requests.
---

# Edit for a human reader

Run both passes on every draft, including translations. The scan is a backstop. A clean scan leaves both editorial decisions to you. Respect the requested scope and existing voice. Apply [voice profiles](../../references/voice-skills.md) only on explicit opt-in.

## Read for meaning first

For a headline request or review, apply [Headline](../press-headline/SKILL.md) within scope. For a fresh essay, reread the chosen title and opening with the byline hidden. If all you learn is that a workshop took place, bring the strongest piece of reasoning forward.

Use [discourse §§1–3](../../references/discourse-pass.md). Read the title, opening, middle and ending as one piece. Identify the actual defects before editing. In review mode return cited defects and stop before making any edits. In revision mode retain the original, work on a copy, and address the deepest defect first.

Find where a paragraph merely announces, labels, repeats or praises the next one. Try removing it. If the piece still reads like a syllabus with the headings hidden, reconnect the observations through the question each raises. Restore the human detail that got compressed into an abstract claim. A new outline is appropriate for a fresh draft, never for a locked translation or narrow copy edit.

## Then read aloud

Use [style §§2–7](../../references/style-pass.md) and, for Chinese, [Chinese calibration](../../references/languages/zh.md). Consult [model-specific clues](../../references/model-fingerprints.md) only with known provenance. Listen for a string of canned pivots, fake intimacy, symmetrical paragraphs, repeated answers and a conclusion that spells out an already visible lesson. In Chinese, replace translated noun piles and inflated claims with the exact person, action or object. Keep necessary terms. Preserve deliberate repetition, dry humor, hesitation and uneven pacing when they earn their place.

Read the revised passage against the original. If a change only makes the prose smoother, try reverting it. Never trade away a number, qualifier, source, dissent or safety boundary for rhythm. Leave genuine quotations untouched. Run `python3 scripts/scan_tells.py --strict <draft.md>` from the Press root on the complete piece and inspect any findings in context. Reread changed passages aloud.
