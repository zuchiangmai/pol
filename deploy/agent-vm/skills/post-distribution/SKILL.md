---
name: post-distribution
description: "Deliver reviewed Recap and Article language editions as pending-review Post drafts while leaving external publication in Post or ZuPost to the signed-in editor."
version: 1.0.0
---

# Post Distribution

1. Call pol_deliver_draft once per edition with kind "post_article", title (<=300 chars), private summary (<=1000 chars, keeping production notes and gaps private), body {workKind:"recap"|"article",lang,speakers?,subtitle?,lead,blocks} (<=360 blocks, <=80 figures) and files. Never submit an empty or raw manuscript shell or edition:"manuscript". For specific corrections resubmit only the revised edition. On an incomplete review report the problem without repeating the same submission.
2. Use **short phrases** in paragraph text to make the main points clear on a first skim. Keep necessary limits in bold. Leave other fields plain. The host converts emphasis to ranges.
3. Use clean blocks: {"kind":"heading","level":2,"text":"..."}, {"kind":"paragraph","text":"..."}, {"kind":"image","mediaPath":"work/deck/slide-005.png","slide":5,"caption":"..."} for rendered slides, and {"kind":"image","asset":1} (omit caption; zero visible caption) for on-site room photos.
4. Wait for the actual pol_deliver_draft receipt before claiming delivery. Deliver pending-review drafts only: never automatically select an account, schedule a send, sign a post or confirm public publication.
5. When asked to distribute, direct the signed-in editor to open the Recap or Article in Post or ZuPost, pick the language edition for each channel, and confirm publishing. On X, a Recap configures X Article only (never x-long or split threads); multi-segment non-Recap posts preview as a Thread.
