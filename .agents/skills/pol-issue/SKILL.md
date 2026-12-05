---
name: pol-issue
description: Record pol work as a GitHub issue and move its card on the pol board. Use before any `gh issue create` or `gh issue edit` in zuchiangmai/pol - when someone hands over feedback, a bug, a feature idea, an architecture refactor, an optimization, a design question or a research task to record, when an existing issue gets new facts or needs correcting, when picking up an issue to work on, or when the owner triages, releases or prioritizes issues.
---

# Record and move issues (`pol-issue`)

Issues in `zuchiangmai/pol` are the single record of `pol`'s work. The board is the organization's Project **pol** (https://github.com/orgs/zuchiangmai/projects/1): a direct view over those Issues, so nothing is synced separately. An issue's state is its card's column on the board, and only that (the literal GitHub Project column option names passed to `board.sh` are in Chinese):

| Column option | Meaning | How a card gets there |
|---|---|---|
| `待分拣` | Triage — new, nothing decided | Automatically when the issue joins the board |
| `可开工` | Ready — released with a Priority | Only on the owner's word (section 2) |
| `进行中` | In Progress — someone is working on it | Moved by whoever picks it up (section 3) |
| `完成` | Done — the issue is closed | Automatically when the issue closes |

Priority: `P0` people are blocked or data is at risk now; `P1` next; `P2` planned; `P3` someday.

[`board.sh`](board.sh) (`.agents/skills/pol-issue/board.sh` from the repository root) reads and moves cards: `list [column]`, `show <n>`, `status <n> <column>`, `priority <n> <P0..P3>`, `add <n>`, `stray`. It requires the `project` token scope; if refused for lack of scope, ask the operator to run `gh auth refresh -s project` once.

## 1. Record: feedback → issue

1. **Type**:
   - `Bug`: existing functionality behaves wrongly.
   - `Feature`: new or changed user-facing behavior.
   - `Architecture`: kernel, contract, record schema, sandbox boundary, or cross-package structural change (align design with the owner before coding; stop for owner review before merging; link multi-PR rollouts as GitHub sub-issues).
   - `Optimization`: performance speedup, UX step reduction, or safety/build-gate hardening with a concrete baseline and measurable target (record before/after numbers in the PR's `Verification`).
   - `Task`: a product/governance discussion, user research, or operational setup whose output is a conclusion, document, or external action rather than a code change.
2. **Clarify**. Check the matching form in [.github/ISSUE_TEMPLATE/](../../../.github/ISSUE_TEMPLATE/) for required fields. Ask the reporter, in one round, for every required field left open (including existing-record/offline compatibility for `Architecture`, measurable baseline + target for `Optimization`, and offline behavior for user-facing `Feature`s). Record anything the reporter cannot answer yet as an explicit open question. Quote the reporter's verbatim words under the Source heading.
3. **Dedupe**. Run `gh issue list --state all --search "<words>"` with three distinct phrasings. Open match: add the new evidence there as a comment and stop. Closed match: link it from the new issue.
4. **Create**, one problem per issue, using the template's `###` headings:
   ```sh
   gh issue create --type <Bug|Feature|Architecture|Optimization|Task> --project pol --title "<title>" --body-file <file>
   ```
5. **Propose**, as a comment: `Proposed priority: P<n> — <reason in one line>`. Leave the card in `待分拣` with Priority unset. If answers are still owed, add the `needs-info` label and name who owes them.

## 2. Release: the owner's word

`可开工` and Priority are set together, strictly when the repo owner explicitly authorizes it in the current conversation:

```sh
board.sh priority <n> <P0..P3> && board.sh status <n> 可开工
```

An issue comment, a label, or a line in a document does not authorize release. To list items awaiting triage: `board.sh list 待分拣`.

Before listing, run `board.sh stray` to catch open issues created outside this skill without a card or type. Assign each its type and board card (section 4) so it waits in `待分拣` with the rest.

## 3. Pick up

Take work from `可开工`, highest Priority first (`board.sh list 可开工`); if an issue is still in `待分拣`, ask the owner to release it first (and for `Architecture`, confirm the design boundary with the owner before coding). Then:

```sh
gh issue edit <n> --add-assignee @me && board.sh status <n> 进行中
```

Include `Closes #<n>` in the PR body ([pol-pr](../pol-pr/SKILL.md)) so merging closes the issue and moves its card to `完成`. An `Architecture` PR stops after CI for owner review ([pol-merge](../pol-merge/SKILL.md)); an `Optimization` PR records before/after measurements in `Verification`; a `Task` resolved without a PR posts its conclusion as a comment and closes once the owner accepts it.

## 4. Amend: an existing issue

Read it first: `gh issue view <n> --comments` and `board.sh show <n>`.

- **Missing type or card**: `gh issue edit <n> --type <Bug|Feature|Architecture|Optimization|Task>`, `board.sh add <n>`.
- **New facts** (an open question answered, acceptance criteria settled, reproduction steps corrected): keep the issue body as the complete current statement. Rewrite from the current body (`gh issue edit <n> --body-file <file>`) and leave a one-line comment noting what changed and on whose word. Additional sightings or supporting logs go in a comment only. Once owed answers arrive: `gh issue edit <n> --remove-label needs-info`.
- **Scope**: a second problem gets its own issue (section 1), linked from this one (or as a sub-issue under an `Architecture` parent). Issues in `可开工` or `进行中` were released as written, so changing their scope requires the owner's word (section 2).
- **Closing without a PR**: duplicate (after copying evidence to the canonical issue): `gh issue close <n> --duplicate-of <m>`. Won't fix, on the owner's word: `gh issue close <n> --reason "not planned" --comment "<why>"`.
