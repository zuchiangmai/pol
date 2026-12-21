---
name: press-verify
description: Check the finished article against the underlying evidence and delivery format, keeping unresolved questions private.
---

# Verify the actual edition

Check the exact title, optional subtitle, lead, final prose, images and captions together. Does the article deliver the title's promise? Does a reader who missed the talk understand the source, the observation and what remains uncertain? If the title implies a finding nobody measured, narrow it.

Match every consequential number, name, quote and claim to the correct person, passage or page. Check final corrections, denominators, ranges and population. Label examples as examples. Never merge separate attempts or attribute a conclusion to a speaker who never made it. Check after edits too.

Use original media only. Match the picture and claim, provide localized alt text, and leave room photos uncaptioned. For illustrated Recaps and Articles run `python3 scripts/check.py --mode recap --article <draft.md>` or the corresponding article mode from the Press root. Use the real final document with its figures. The host checks its delivery schema separately.

In review mode report specific findings and locations without changes. Otherwise fix supported issues, recheck changed parts and return the draft for human review. Flag unverifiable details privately. A failed tool call supplies no editorial verdict.
