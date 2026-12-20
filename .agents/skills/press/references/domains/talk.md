# Domain — Live Talk, Panel, Workshop, or Recording (`Recap`)

Distills a raw talk, workshop, multi-speaker panel, recording, or transcript into a standalone empirical piece that serious practitioners want to read, test, and share—even if they never attended the session. Loads with `references/professional-pass.md` and `references/discourse-pass.md` §1–3. Credit only verified speakers in the byline. If no speaker can be verified, omit the byline.

## Human baseline

Motivated by a concrete empirical question or surprising measurement from the talk. Separation of layers is strict: **on-site photographs and a concise opening epigraph/quote honor the human creator and the offline room**, while **the body reads like a direct, plain-spoken empirical note** focused 100% on the phenomenon, numbers, mechanisms, evidence limits, and actionable methods—with zero chronological talk play-by-play.

## AI tells in this domain

| Tell | Fix |
|---|---|
| Stage & audience narration mixed into body paragraphs (*"He showed the next slide"*, *"Someone in the front row asked"*, *"The room voted"*) | Move creator attribution and offline venue strictly to the opening quote/lead and uncaptioned photos; rewrite floor Q&A challenges directly as objective boundary conditions, trade-offs, or open questions |
| Self-announcing summary box (`## 先看结论`, `## 核心要点`, `## TL;DR`, `## Key Takeaways`) followed by body paragraphs and a recap table repeating the same studies | Delete the summary box and duplicate study-recap table; put the strongest cohort number or contrast directly in paragraph 1 and advance without repeating |
| Academic review-paper title (`# X与Y：从A机制到B干预`) or PR wrapper (`核心干货`, `深度复盘`, `六大法则`) | Write a plain practitioner title naming the real phenomenon, variable, or puzzle (`# 述情障碍为什么会伤心脏`, `# Oura v3 vs Multichannel EEG: Why Deep Sleep Overpredicts by 50%`) |
| Self-answered rhetorical transitions (`"为什么会这样？原因有二"`, `"读不懂情绪真会要命吗？数据显示…"`) | Delete the rhetorical question; state the next mechanism or counter-evidence directly (`"但晚去急诊并不能解释全部风险。"`), or let a concise `##` subhead switch topics |
| `先说三点：` + `- **加粗短语**：一段解释` bullet walls | Write real, unevenly sized paragraphs for arguments and caveats; reserve plain numbered steps or compact tables strictly for sequential protocols or raw multi-row numbers not already written out in prose |
| Compressing the second half or missing Q&A self-corrections | Audit full transcript coverage against audio duration through the final spoken Q&A line before outlining; late speaker qualifications override loose early phrasing |
| PR captions on event photos (*"Attendees listen intently"*) or uncaptioned data charts | Leave all on-site creator/room photos **uncaptioned**; pair every data/mechanism slide immediately beneath its claim with a plain 1–2 sentence read-the-plot caption |

## Rules

1. **Read through the final Q&A line first.** Verify transcript coverage (`references/format-and-media.md`), repair speech dropouts or Whisper repetition loops, and support slide-less audio or transcript-only sessions without inventing visuals.
2. **Creator & offline scene live in photos + opening quote only.** Choose `1` crisp creator-at-chart/demo photo as `cover` (never reused inline), follow it with a concise opening attribution & timestamp-verified verbatim quote (`> ` or `lead`) naming the speaker's concrete research/clinical/engineering coordinate (zero PR flattery) and offline venue/date, and intersperse `2–3` distinct screen-matched on-site photos at structural pivots with **zero visible captions**.
3. **Open paragraph 1 inside the strongest number or anomaly.** Define unfamiliar terms right after the opening figure gives the reader a reason to want the definition. Break the linear `background -> definition -> data -> summary` outline when opening on the hard endpoint is sharper.
4. **Grade evidence directly on the numbers.** State sample sizes (`N=...`), controlled covariates, duration, dosages, timing windows, baselines, and re-test intervals. Explicitly distinguish observational association from randomized trials, and in vitro cell culture, animal models, or vendor validation from independent human cohorts or multi-night `N=1` recordings. Surface open seams (locked biobanks, noisy consumer assays, missing gold-standard protocols) so peers want to test and reply.
5. **Plates beside claims, clean register band, calm disclaimer.** Place `3–6` high-DPI rendered data/mechanism slides right below the claim they prove with plain read-the-plot captions. Keep prose in the natural spoken-written band (neither stiff `编码断层 / 完成认知闭环` noun-piles nor forced slang, zero non-code backticks). Close clinical, health, legal, or financial pieces with one calm italic disclaimer line, and pass `python3 scripts/check.py --mode recap`.
