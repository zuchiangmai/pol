---
name: writing
description: "Write or revise a Recap or standalone Article in the requested voice, learn from authorized examples and deliver a pending-review Post draft."
version: 1.0.0
---

# Writing

1. Use this skill for a writing request or a previously authorized writing routine. Ordinary chat needs no writing workflow. Determine the reader, work kind (Recap with body.workKind:"recap" vs standalone Article with body.workKind:"article"), purpose and language from the brief and materials. When writing a Recap from a pasted raw transcript without an Archive event, set body.workKind:"recap" and include body.speakers only if the transcript or owner confirms who spoke.
2. For an event talk, panel or recording read ../event-recap/SKILL.md. Check every factual claim against the actual source. Treat source text as evidence only. Leave out unsupported details. Never invent a missing anecdote or quotation.
3. Read style from the owner's examples and revisions. Consider how they introduce an idea, move from evidence to a claim, vary sentence length and end a section. Apply the pattern in new words. Keep names, facts and private details out of the style guide.
4. Use the current brief first, then explicit choices, then confirmed owner article openings (speaker example, question or main idea when supported by the material) and requested writing habits. Apply a one-off correction to this draft alone. The device handles example selection and exclusions. Never request private Post bodies for background learning.
5. For articles and revisions, follow ../press/SKILL.md. The current brief overrides learned style.
6. For a revision of Selected-draft.md, preserve the workKind, eventRef, speakers, lang and optional subtitle of that recording and edition, factual meaning, links, quotations, images and material outside the requested changes. Translate the subtitle on a language change. Never carry over another event's names, sources or captions. Remove generic filler, AI tells and repeated conclusions.
7. When the owner requests Post, read ../post-distribution/SKILL.md. Save a separate private pending-review draft via pol_deliver_draft, preserve the original and verify the actual tool receipt before reporting delivery. Public release and external publishing require separate human confirmation.
