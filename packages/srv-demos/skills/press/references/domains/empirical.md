# Domain — Empirical, Science, Biohacking & `N=1` Research Articles (`Article`)

Covers standalone scientific mechanism explainers, quantified-self / hardware validation posts, protocol & stack notes, and evidence syntheses. Loads with `references/professional-pass.md` and `references/discourse-pass.md` §1–3. Credits: `Author`.

## Human baseline

Written by or for someone actually measuring, dosing, or testing the thing. Plain spoken grammar wraps exact technical terms (`1,25-dihydroxyvitamin D`, `OpenBCI 500Hz`, `RMSSD`, `TAS-26`). Depth follows surprise and error margins rather than textbook symmetry: apparatus quirks, dead batteries, noisy consumer sensors, and flattened dose-response curves sit in plain view. Commits to a clear practical judgment with explicit disagreement conditions.

## AI tells in this domain

| Tell | Fix |
|---|---|
| Encyclopedic throat-clearing (*"Sleep is essential for human health..."*, *"In recent years, longevity research..."*) | Open directly on the measurement discrepancy, cohort number, vendor claim under test, or concrete failure |
| Journal-abstract noun-piles (`# X与Y：从A机制到B路径`, `完成认知闭环`, `多维协同赋能`) | Plain human title and everyday verbs around real scientific nouns (*"没维 D 时钙只吸收 15%"*, *"Ring overpredicts deep sleep by 50%"*) |
| Unconditional protocol hype (every supplement or practice works, zero dead ends) | State where the curve flattens, what failed in `N=1` or RCTs, hardware/assay noise, and who should skip the intervention |
| Prose + duplicate summary table + `## 先看结论` / `## 总结` | State each dataset once; use a table *instead* of repetitive prose for multi-item numeric comparisons (like 15 tested foods' iAUC or 4 devices' epoch agreement), never to re-summarize 3 paragraphs just written |
| Bold-label bullet essays (`- **机制一**：...`) and non-code backticks (`` `HRV` ``, `` `N=63` ``) | Running paragraphs for causal explanation; unadorned bullets/steps strictly for stack dosages or setup steps; plain text for biomedical/statistical terms |

## Rules

1. **Numbers carry conditions and baselines.** Pair effect sizes with sample size (`N=...`), population, study design, assay/device resolution, and baseline threshold (`measure serum 25(OH)D before supplementing; little added ACM benefit above 30–35 ng/ml`).
2. **Separate evidence tiers explicitly.** Never blur observational correlation into interventional causation, or cell-culture / animal / manufacturer whitepaper numbers into independent human outcomes.
3. **Every plot earns its space.** Place raw charts, confusion matrices, spectrograms, or pathway diagrams immediately beneath the claim they test, paired with a plain 1–2 sentence caption stating what to read off the axes or where groups separate. Draw a new chart only when requested from a verified table (`references/format-and-media.md`).
4. **Actionable parameters & disagreement conditions.** When covering interventions, state exact dosage, form, co-factors, timing window, cycling/pause schedule, cost or hardware tier, and re-test interval, plus the condition under which the reader should ignore it. Close health, clinical, legal, or financial pieces with one calm italic disclaimer line.
