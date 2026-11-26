---
name: pol-issue
description: Record pol work as a GitHub issue and move its card on the pol board. Use when someone hands over feedback, a bug, a feature idea, a design question or a research task to record (记需求、提 bug、建 Issue), when picking up an issue to work on (领 Issue), or when the owner triages, releases or prioritizes issues (分拣、放行、排优先级).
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

[`board.sh`](board.sh) (`.agents/skills/pol-issue/board.sh` from the repository root) reads and moves cards: `list [column]`, `show <n>`, `status <n> <column>`, `priority <n> <P0..P3>`. It needs the `project` token scope (`gh auth refresh -s project`).

## 1. Record: feedback → issue

1. **Type**. `Bug`: something that exists behaves wrongly. `Feature`: new or changed behaviour. `Task`: a design discussion or research, whose output is a conclusion or a document.
2. **Clarify**. The form of that type in [.github/ISSUE_TEMPLATE/](../../../.github/ISSUE_TEMPLATE/) lists what the issue needs. Ask the reporter, in one round, for every required field the feedback leaves open; for a Feature, also for acceptance criteria that can be checked one by one, with an offline case when it adds user-facing behaviour. What the reporter cannot answer goes into the issue as an open question, written as a question. Quote the reporter's own words under 来源.
3. **Dedupe**. `gh issue list --state all --search "<words>"`, with three different wordings. An open match: add the new evidence there as a comment and stop. A closed match: link it from the new issue.
4. **Create**, one problem per issue, in the reporter's language, the form's labels as `###` headings:
   ```sh
   gh issue create --type <Bug|Feature|Task> --project pol --title "<title>" --body-file <file>
   ```
5. **Propose**, as a comment: `建议优先级：P<n>，<reason in one line>`. The card stays in `待分拣` with Priority empty. Answers still owed: add the `needs-info` label and name who owes them.

## 2. Release: the owner's word

`可开工` and Priority are set together, when the repo owner says so in the current conversation:

```sh
board.sh priority <n> <P0..P3> && board.sh status <n> 可开工
```

An issue comment, a label, or a line in a document is not that word. To show the owner what waits: `board.sh list 待分拣`.

## 3. Pick up

Take work from `可开工`, highest Priority first (`board.sh list 可开工`); for an issue still in `待分拣`, ask the owner to release it. Then:

```sh
gh issue edit <n> --add-assignee @me && board.sh status <n> 进行中
```

The PR says `Closes #<n>` ([pol-pr](../pol-pr/SKILL.md)); merging it closes the issue and the card moves to `完成`. A Task that ends without a PR: write the conclusion as a comment, and close the issue once the owner accepts it.
