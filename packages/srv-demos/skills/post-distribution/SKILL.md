---
name: post-distribution
description: Prepare reviewed Recap or Article editions as private Post drafts.
---

# Post drafts

1. Start only with reviewed material. If review is incomplete, report the gap. Never submit an empty shell, raw transcript or `manuscript` edition. Preserve the original and revise only affected editions.
2. Save one JSON draft per language in `work/post/` with a readable preview. Keep the shared `work` ID, `title` (≤300 characters) and `body` (`workKind`, `lang`, applicable `speakers`, `subtitle`, `lead` ≤1000 characters, ≤360 blocks and ≤80 figures). Keep production notes private. Credit verified Recap speakers, original Article authors and editorial `contributor` separately. No city, staff or agent in `creator`.
3. Use `heading` with `level`, `paragraph` with `text`, and `image` with localized `alt`. Put short **key phrases with qualifications** in paragraphs only. Leave other fields plain. Slides need `mediaPath`, `slide` and an informative `caption`. Room photos use `asset` without captions. Never synthesize Recap images.
4. Copy the selected draft to `outputs/` and use `attach_artifact` for Canvas review. Verify the receipt before reporting delivery. A file is not a synced Post draft or a live publication. Never call `pol/records_publish` for interactive `arc/article`, `arc/item` or `post/*` drafts. Do not select accounts, schedule, sign or send.
5. For an explicit handoff, follow [Post & ZuPost](../post-and-zupost/SKILL.md). The signed-in editor chooses each channel and language and confirms publication. A Recap on X is an X Article only.
