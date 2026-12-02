---
name: pol-issue
description: Record pol work as a GitHub issue and move its card on the pol board. Use before any `gh issue create` or `gh issue edit` in zuchiangmai/pol - when someone hands over feedback, a bug, a feature idea, an architecture refactor, an optimization, a design question or a research task to record (记需求、提 bug、记架构/优化单、建 Issue), when an existing issue gets new facts or needs correcting (改 Issue、补充), when picking up an issue to work on (领 Issue), or when the owner triages, releases or prioritizes issues (分拣、放行、排优先级).
---

# Record and move issues (`pol-issue`)

Issues in `zuchiangmai/pol` are the one record of pol's work. The board is the organization's Project **pol** (https://github.com/orgs/zuchiangmai/projects/1): a view of those same issues, so nothing is synced. An issue's state is its card's column, and only that:

| Column | Means | How a card gets there |
|---|---|---|
| `待分拣` | new, nothing decided | by itself, when the issue joins the board |
| `可开工` | released, with a Priority | the owner's word, section 2 |
| `进行中` | someone is on it | whoever picks it up, section 3 |
| `完成` | the issue is closed | by itself, when the issue closes |

Priority: `P0` people are blocked or data is at risk now; `P1` next; `P2` planned; `P3` someday.

[`board.sh`](board.sh) (`.agents/skills/pol-issue/board.sh` from the repository root) reads and moves cards: `list [column]`, `show <n>`, `status <n> <column>`, `priority <n> <P0..P3>`, `add <n>`, `stray`. It needs the `project` token scope; when it is refused for lack of it, ask the person to run `gh auth refresh -s project` once.

## 1. Record: feedback → issue

1. **Type**:
   - `Bug`: something that exists behaves wrongly.
   - `Feature`: new or changed user-facing behaviour.
   - `Architecture`: kernel, contract, record schema, sandbox boundary, or cross-package structural change (align design with the owner before coding; stop for owner review before merging; link multi-PR rollouts as GitHub sub-issues).
   - `Optimization`: performance speedup, UX step reduction, or safety/build-gate hardening with a concrete baseline and measurable target (record before/after numbers in the PR's `Verification`).
   - `Task`: a product/governance discussion, user research, or operational setup whose output is a conclusion, document, or external action rather than a code change.
2. **Clarify**. The form of that type in [.github/ISSUE_TEMPLATE/](../../../.github/ISSUE_TEMPLATE/) lists what the issue needs. Ask the reporter, in one round, for every required field the feedback leaves open (including existing-record/offline compatibility for `Architecture`, measurable baseline + target for `Optimization`, and offline behaviour for user-facing `Feature`s). What the reporter cannot answer goes into the issue as an open question, written as a question. Quote the reporter's own words under 来源.
3. **Dedupe**. `gh issue list --state all --search "<words>"`, with three different wordings. An open match: add the new evidence there as a comment and stop. A closed match: link it from the new issue.
4. **Create**, one problem per issue, in the reporter's language, the form's labels as `###` headings:
   ```sh
   gh issue create --type <Bug|Feature|Architecture|Optimization|Task> --project pol --title "<title>" --body-file <file>
   ```
5. **Propose**, as a comment: `建议优先级：P<n>，<reason in one line>`. The card stays in `待分拣` with Priority empty. Answers still owed: add the `needs-info` label and name who owes them.

## 2. Release: the owner's word

`可开工` and Priority are set together, when the repo owner says so in the current conversation:

```sh
board.sh priority <n> <P0..P3> && board.sh status <n> 可开工
```

An issue comment, a label, or a line in a document is not that word. To show the owner what waits: `board.sh list 待分拣`.

Before that list, `board.sh stray`: open issues made outside this skill, with no card or no type. Give each its type and its card (section 4) so it waits in `待分拣` with the rest.

## 3. Pick up

Take work from `可开工`, highest Priority first (`board.sh list 可开工`); for an issue still in `待分拣`, ask the owner to release it (and for `Architecture`, confirm the design boundary with the owner before coding). Then:

```sh
gh issue edit <n> --add-assignee @me && board.sh status <n> 进行中
```

The PR says `Closes #<n>` ([pol-pr](../pol-pr/SKILL.md)); merging it closes the issue and the card moves to `完成`. An `Architecture` PR stops after CI for owner review ([pol-merge](../pol-merge/SKILL.md)); an `Optimization` PR records before/after measurements in `Verification`; a `Task` that ends without a PR writes the conclusion as a comment and closes once the owner accepts it.

## 4. Amend: an issue that already exists

Read it first: `gh issue view <n> --comments` and `board.sh show <n>`.

- **No type, or no card**: `gh issue edit <n> --type <Bug|Feature|Architecture|Optimization|Task>`, `board.sh add <n>`.
- **New facts** (an answer to an open question, acceptance criteria settled, a step corrected): the body stays the whole current statement of the issue. Rewrite it from the current body, `gh issue edit <n> --body-file <file>`, and say in a one-line comment what changed and on whose word. Another sighting or more evidence is a comment only. When the answers owed have arrived: `gh issue edit <n> --remove-label needs-info`.
- **Scope**: a second problem gets its own issue (section 1), linked from this one (or as a sub-issue under an `Architecture` parent). An issue in `可开工` or `进行中` was released as written, so changing what it asks for takes the owner's word, as in section 2.
- **Closing without a PR**: a duplicate, once its evidence is on the other issue: `gh issue close <n> --duplicate-of <m>`. Work that will not be done, on the owner's word: `gh issue close <n> --reason "not planned" --comment "<why>"`.
