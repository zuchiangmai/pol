# City Board on a Pol host

City Board coordinates public replay work for one city. It runs inside the existing Pol host. The [workflow kernel](../../vendor/dsh-kanban/README.md) keeps attempts, stage history, reviews, and recovery state in `workflow.sqlite`. The host keeps methods, releases, assignments, room messages, and billing references in `board.sqlite` under the same records root. The standard data backup can read both databases while the host runs. Each SQLite snapshot is consistent within its own database. For a common recovery point across the board, workflow, agent and venue stores, stop writers before taking the snapshot.

The [Demos host service](../svc-demos/README.md) owns the city roster and runs jobs for both Board and Demos. On first open, Board checks existing city agent IDs and revisions, imports them into the city owner’s roster, then removes the old entries. If the stores disagree, restore a consistent pair before resuming work. Board waits for a durable job before recording a pending charge. The workflow retains its own attempt history and checks plugin receipts independently.

The kernel holds a SQLite write reservation on `workflow.sqlite.owner.sqlite` across commands. This empty database carries no owner identity. Closing the connection or exiting the process releases the reservation. A restored copy acquires its own lock. Keep the file private and in place while the host runs. When upgrading from a build that holds the data file exclusively, release that old connection before the first backup.

## Start an isolated pilot

The host bundle leaves the service disabled by default. The preview and production profiles opt in to city work. Release smoke checks turn off the agent, venue and workflow services on the copy of city data to prevent duplicate work. Once the board manages the built-in city agents (`Replay`, `Recap`, and `Feed`), disabling workflow suspends new assignments. Restore the workflow service and check each agent’s status to resume dispatch. In an approved development profile, enable the existing agent and venue rows and then the workflow row. Keep host data and provider limits separate from other cities. The existing services retain their own behavior, including venue processing and any editorial work enabled for public events.

```json
[
  { "op": "disabled", "id": "demos", "disabled": false },
  { "op": "disabled", "id": "venue", "disabled": false },
  { "op": "disabled", "id": "workflow", "disabled": false }
]
```

1. Configure the existing agent service and city allowance. Use a current coordinator account to open City Board. Verify with a second, ordinary resident that neither service discovery nor direct access returns board data.
2. In Demos Settings or the board’s Agents tab, select the main assistant and allow replies to public questions. This consent is specific to the current assistant binding. A change of binding requires fresh consent.
3. Open My Skills, choose an example from completed work or write a method, save, and test its private routine. A private test can incur a personal charge. Pause the routine before reviewing the exact copy and sharing it. Only the name, steps, checks and exception instructions are shared. The city records who contributed the copy.
4. In Rules, select the copy, choose an agent (such as `Replay`), a coordinator and an optional backup. Start with suggestions and review enabled. A test run checks the current public inventory, planned actions and spending ceiling without calling the model or writing to Archive.
5. Check the examples, then enable the tested version. A new write permission, a higher limit or removing mandatory review for automatic attachment requires separate approval. The same protection applies when restoring an earlier version. Saving another draft leaves the active version in place.
6. Open Work to check the stage, visit the original result, inspect the charges, and respond to assigned questions in Demos. A report can complete without changing a recording. A successful attachment includes a verified Archive link and page times. Public event drafts follow the existing editorial service. A person still publishes the draft.

## Stop or correct work

Pause a rule to prevent more work while investigating. Check any in-flight provider charges and existing deliveries. Revoke the grant to stop pending tasks permanently. Correct published material in Archive. New runs respect manual locks. A missing or unsettled charge can block further spending on the same rule. Check the agent and quota receipts before retrying. Removing the workflow row does not undo earlier work.

## Operating limits

- Scheduling supports a daily local time, material changes, or both. The host rechecks recent public materials after restart. It skips past daily slots. The review window is 1 to 30 days. A scan returns up to 100 items. The board returns up to 250 tasks with open work first.
- Automatic attachment requires public, unlocked material, a unique verifiable match, and a page sequence supported by the transcript. Ambiguity, missing text, or competing decks never authorize a write. A human can approve a report, correct the source in Archive, or stop the task.
- A work group uses public evidence and the current assistant binding. It has no private history or user tools. The host asks for a human after four automated messages or 15 minutes. If a reply repeats the previous message, the host records the charge and asks for review immediately. It removes expired message bodies on an hourly sweep after 30 days. Decisions and cost receipts remain.
- Per-rule spending uses UTC months. A charge is attributed to the first observed reservation or charge because provider receipts lack a dedicated billing timestamp. Previously submitted provider requests can still settle after cancellation.

## Reproduce the host checks

```sh
npx vitest run --maxWorkers=1 packages/bundle-host/test/service-switches.test.ts -t "the city board uses"
npx vitest run --maxWorkers=1 packages/svc-workflow/test market/board/test market/demos/test/methods.test.ts market/demos/test/work-cards.test.tsx packages/svc-venue/test/archive-editions.test.ts
```

The signed host test binds only to loopback. The workflow tests use controlled model receipts. For pilot acceptance, compare an authorized historical sample with manual results, then observe new events before expanding write access.
