# Domain — Live Talk, Panel, Workshop, or Recording (`Recap`)

Distills a raw talk, workshop, multi-speaker panel, recording, or transcript into a standalone empirical piece that serious practitioners want to read, test, and share—even if they never attended the session. Loads with `references/professional-pass.md` and `references/discourse-pass.md` §1–3. Credit only verified speakers in the byline. If no speaker can be verified, omit the byline.

## Human baseline

A reader arriving through a newsletter, X Article or Medium story should understand the question, the source and the limits of the evidence without opening the event page.

- Name the subject, comparison or question in the title. Leave a repeated “Speaker on …” prefix in the archived source title only. Keep names that are genuinely the subject of the piece.
- Use a subtitle only when a concrete result, condition or limitation adds something new within 160 characters. Write a full lead that makes sense without it.
- Introduce the speaker and source once in the opening, where they help explain the evidence. Check the session against the agenda. Do not infer identity from a host, uploader or another session. Omit uncertain details. Use a direct quote only when verified against its recording.
- When revising, preserve the original and revise a separate draft. Keep the substance of the opening, numbers, qualifications, links and media. If the draft already introduces its source, refine that passage in place. Never append another byline, biography or source link.

## AI tells in this domain

| Tell | Fix |
|---|---|
| Stage & audience narration mixed into body paragraphs (*"He showed the next slide"*, *"Someone in the front row asked"*, *"The room voted"*) | Move creator attribution and offline venue strictly to the opening quote/lead and uncaptioned photos; rewrite floor Q&A challenges directly as objective boundary conditions, trade-offs, or open questions |
| Self-announcing summary box (`## 先看结论`, `## 核心要点`, `## TL;DR`, `## Key Takeaways`) followed by body paragraphs and a recap table repeating the same studies | Delete the summary box and duplicate study-recap table; put the strongest cohort number or contrast directly in paragraph 1 and advance without repeating |
| Academic review-paper title (`# X与Y：从A机制到B干预`) or PR wrapper (`核心干货`, `深度复盘`, `六大法则`) | Write a plain title that reflects the evidence. For an observational result, ask about association or report the comparison without implying causation. |
| Self-answered rhetorical transitions (`"为什么会这样？原因有二"`, `"读不懂情绪真会要命吗？数据显示…"`) | Delete the rhetorical question; state the next mechanism or counter-evidence directly (`"但晚去急诊并不能解释全部风险。"`), or let a concise `##` subhead switch topics |
| `先说三点：` + `- **加粗短语**：一段解释` bullet walls | Write real, unevenly sized paragraphs for arguments and caveats; reserve plain numbered steps or compact tables strictly for sequential protocols or raw multi-row numbers not already written out in prose |
| Compressing the second half or missing Q&A self-corrections | Audit full transcript coverage against audio duration through the final spoken Q&A line before outlining; late speaker qualifications override loose early phrasing |
| PR captions on event photos (*"Attendees listen intently"*) or uncaptioned data charts | Leave all on-site creator/room photos **uncaptioned**; pair every data/mechanism slide immediately beneath its claim with a plain 1–2 sentence read-the-plot caption |

## Rules

1. **Read through the final Q&A line first.** Verify transcript coverage (`references/format-and-media.md`), repair speech dropouts or Whisper repetition loops, and support slide-less audio or transcript-only sessions without inventing visuals.
2. **Choose only useful, authentic visuals.** When available, choose one clear cover photograph of the speaker or demonstration. Reserve distinct on-site photos for relevant passages without visible captions. Work with fewer figures or text alone when the source lacks suitable media.
3. **Open paragraph 1 inside the strongest number or anomaly.** Define unfamiliar terms right after the opening figure gives the reader a reason to want the definition. Break the linear `background -> definition -> data -> summary` outline when opening on the hard endpoint is sharper.
4. **Grade evidence directly on the numbers.** State sample sizes (`N=...`), controlled covariates, duration, dosages, timing windows, baselines, and re-test intervals. Explicitly distinguish observational association from randomized trials, and in vitro cell culture, animal models, or vendor validation from independent human cohorts or multi-night `N=1` recordings. Surface open seams (locked biobanks, noisy consumer assays, missing gold-standard protocols) so peers want to test and reply.
5. **Plates beside claims, clean register band, calm disclaimer.** Place relevant data or mechanism slides right below the claim they support. Explain the comparison or axes in a short caption. Omit a diagram when the source cannot support a reliable caption. Keep prose in the natural spoken-written band (neither stiff `编码断层 / 完成认知闭环` noun-piles nor forced slang, zero non-code backticks). Close clinical, health, legal, or financial pieces with one calm italic disclaimer line, and pass `python3 scripts/check.py --mode recap`.
6. **Review the complete edition before delivery.** Read the title, optional subtitle, lead and first section together. Check for duplicated credits or openings. Turn strings of labelled bullets into connected prose while retaining meaningful lists, methods, data and caveats. If review identifies a defect, fix the cited fields or blocks, retain the rest, and resubmit only the affected draft. Report unresolved gaps privately. Never invent a missing detail to satisfy a check.
