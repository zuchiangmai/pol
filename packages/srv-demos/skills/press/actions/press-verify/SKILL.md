---
name: press-verify
description: Check the finished article against the underlying evidence and delivery format, keeping unresolved questions private.
---

# Verify the actual edition

For a full [course Recap](../../references/domains/talk.md), compare the lesson against its source map. Skim the headings and bold phrases as a first-time reader. Check that the main points come through with their essential qualifications. Keep plain-text fields free of formatting markers. For Post, pair double asterisks only in paragraph text, as described in the [delivery formats](../../references/format-and-media.md).

Read each heading and the title in isolation. Try one counterexample by changing a condition the headline leaves unstated. For a comparison, check both endpoints. A failure overrides every vote. Return only the failed claim, counterexample and source span for a focused revision, then retitle and recheck the affected claims. Never regenerate the whole contest. Check the subtitle, lead, final prose, images and captions against the source too. Keep claims about your own reporting out of the article unless verified and relevant.

Trace each comparison back to its observations. What was measured, on whom, in which trial? A reference value cannot stand in for a first measurement. Check scale marks against differences, proposed conditions against actual ones, and every cutoff or recommendation against its source and population. Remove unsupported advice. Verify names, quotations, denominators, ranges and final corrections. A title-page credit alone cannot identify an anonymous speaking turn. A room photo cannot identify the participant behind a reading. Recheck edits.

Use original media only. Match the picture and claim, provide localized alt text, and leave room photos uncaptioned. For illustrated Recaps and Articles run `python3 scripts/check.py --mode recap --article <draft.md>` or the corresponding article mode from the Press root. Use the real final document with its figures. The host checks its delivery schema separately.

In review mode report specific findings and locations without changes. Otherwise fix supported issues, recheck changed parts and return the draft for human review. Flag unverifiable details privately. A failed tool call supplies no editorial verdict.

For a new essay, give a fresh checker just the finished text, exact source windows with corrections, and the relevant pages. Exclude pitches, votes, draft history and earlier reviews. Check every factual title implication. Recompute derived numbers with units. Label hypothetical inputs from the first use. Remove claims that cannot be checked. If independent review is unavailable, recheck these points directly and describe the limitation privately. Never treat agreement as evidence.
