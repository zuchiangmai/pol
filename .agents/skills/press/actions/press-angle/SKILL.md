---
name: press-angle
description: Choose one supported editorial approach before writing a fresh essay.
---

# Choose a question

For a full [course Recap](../../references/domains/talk.md), keep the teaching sequence as the plan. Skip essay pitches and voting. For a fixed argument, explicit single approach, translation, narrow edit or complete record, preserve the brief. Do not run a contest. For an open knowledge essay, choose among materially different approaches. A question should still matter without the event. Check the [headline](../press-headline/SKILL.md) against that promise.

## Independent plans

From the Press root, run `python3 scripts/angles.py pitches brief.json` with the private evidence file from Source. The result is three self-contained writing requests distilled from [actual essays](../../references/voices/notebooks.md). Send each string to a fresh writer. In Pol use one available `subagents` call with mode parallel and those three tasks. They share the parent budget and have no tools, files or history. Never send paths as substitutes for evidence. No outside services, publication, nested jobs or new user tasks.

Keep replies in a private JSON array, plans.json. Return to the **original** lines behind each premise, check nearby exceptions, retractions and changed conditions. Drop abstentions, factual failures and duplicates, including the same argument under a second title. Retain valid alternatives privately. Where only one survives, verify it directly. Where none survives, narrow the claim or report the missing evidence.

## Blind selection

Run `python3 scripts/angles.py ballots brief.json plans.json`. Give each returned string to a separate fresh editor. The last entry moves to the front so every plan changes position. Save their JSON responses in task order as votes.json. Run `python3 scripts/angles.py pick brief.json plans.json votes.json`. A null result means no agreement. Never pick by position, merge losing sections or start a retry loop. On disagreement use the decisive primary evidence to adjudicate once and disclose the split. If both abstain, stop and name the gap.

Use only the selected packet for writing. The script withholds the working title to prevent anchoring. Reopen the supporting passages and later corrections from the locator index. An editor's preference supplies no factual support. Keep other drafts, scores, author labels and prior attempts out of the handoff. Summarize the winning method in one sentence when it is implicit. The finished body determines the final title.

If the host lacks independent sessions or the budget is tight, make two compact plans on separate notes, check both against sources and choose once in the current session. Report reduced isolation when describing the run. Saving files does not clear a conversation. Never claim a blind vote in this mode.
