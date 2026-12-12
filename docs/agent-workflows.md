# Run a workflow in Demos

Choose a Bot and describe the result you need. For example, ask for two separate article drafts with sources from the archive. Say whether you want images or publication. Keep the task open to review each draft.

## Change a running task

Send a correction such as “Use last month's events instead.” Pi can pick up plain text from the original requester after a tool call. Prefix a second request with `/followup` to wait for a normal answer. For example, send `/followup Summarize the differences.`

Pol preserves message order. It queues attachments, permission changes and messages that arrive after the last turn. Answer any pending approval before expecting work to resume.

## Teach a Bot

Describe a repeatable procedure and ask the Bot to save the skill. Check the proposed name, summary and steps before approving. The Bot loads approved instructions from a Pi `SKILL.md` file on the next run.

Ask the Bot to revise an existing skill and approve the replacement. Editing its memory card directly removes approval. Deleting the card removes the saved skill. To activate an older card, ask the Bot to save it again and review the steps.

## Ask for a second opinion

Ask the Bot for independent reviews in parallel or a sequence of revisions. Each batch accepts one to three briefs. The next reviewer in a chain receives the previous result. A failed review stops that chain.

Each child runs a separate Pi process in the same cloud computer. Give each child the required context. Children receive no chat history, tools or publishing authority. Each call counts against the original task's steps and budget.

Pol reuses completed results for the same batch in the same task. An interrupted child may already have cost money.

After an interruption, ask the same Bot to recover the last reviews in your next message. Pi can call `pol_subagents` with mode `recover` and no briefs. Recovery reads the stored results for your previous interrupted run without starting another child. Unfinished calls appear as aborted. Review the results before requesting another attempt.

## Check sources and delivery

Grant access to the apps that contain your sources. With city reads enabled, Pi can discover read commands through `tool_search`. Try `archive index` or `events list` as search terms. Pi can combine reads with `codemode`. Device actions and publication still use their own permission checks.

If the task stops, check for missing sources, images or drafts. Pi declares the goal. Pol checks the actual output against that goal and the user's explicit requirements. A delegated review cannot satisfy a delivery requirement by itself.

## Schedule a routine

Tell the Bot when to run or which city event to watch. Event routines take up to 20 new records per run, oldest first. Pol advances the event cursor when the batch enters the durable queue. A later model failure can still require you to resume the accepted task.

See [Agent delivery and AI costs](agent-acceptance.md) to check charges and delivery receipts.
