---
name: press-verify
description: Check the finished article against the underlying evidence and delivery format, keeping unresolved questions private.
---

# Verify the actual edition

Read the title and each heading in isolation. Find the evidence for the claim a reader would infer from that line alone. A qualification buried in the prose cannot repair a misleading heading. Check the subtitle, lead, final prose, images and captions against the source too. Keep claims about your own reporting out of the article unless verified and relevant.

Trace each comparison back to its observations. What was measured, on whom, in which trial? A reference value cannot stand in for a first measurement. Check scale marks against differences, proposed conditions against actual ones, and every cutoff or recommendation against its source and population. Remove unsupported advice. Verify names, quotations, denominators, ranges and final corrections. Recheck edits.

Use original media only. Match the picture and claim, provide localized alt text, and leave room photos uncaptioned. For illustrated Recaps and Articles run `python3 scripts/check.py --mode recap --article <draft.md>` or the corresponding article mode from the Press root. Use the real final document with its figures. The host checks its delivery schema separately.

In review mode report specific findings and locations without changes. Otherwise fix supported issues, recheck changed parts and return the draft for human review. Flag unverifiable details privately. A failed tool call supplies no editorial verdict.
