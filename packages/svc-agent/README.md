# Agent host

## Register a command with Pi

A host plugin can inject `tools` and register an existing `defineCommands` entry in its Cordis `apply(ctx)` function. Choose a command that can return public results and checks its own data access. The host supplies the authenticated caller and city to handlers that accept an `AgentCommandEnv`.

```ts
ctx.tools.register({
  plugin: "calendar",
  name: "calendar_count",
  capability: "records",
  who: "resident",
  command: commands.count,
})
```

For a resident's own job, request `plugins: ["calendar"]` and `uses: ["records"]`. Pi receives `pol_calendar_count` with the command's description and input schema. Name each tool with its plugin ID, hyphens replaced by underscores, then an underscore and one word of lowercase letters and digits, so every name belongs to exactly one plugin. A name that matches another tool with or without the `pol_` prefix is refused. Each registered tool needs an explicit capability and standing. The city profile still governs city query domains. Registering a service alone exposes no agent tools.

A Pi run snapshots the available tools at launch. New registrations appear on the next run. Each model step and call checks that the original registration is still active and permitted. Unloading the plugin cancels pending work. Commands with a write effect or confirmation prompt require owner approval, which expires on unload. The host blocks calls from sessions with restricted readers.

## Shared pool

The host reads `exe-agent.pool` from its records data directory. Store the name of the team's default exe.dev shared pool as a single line, for example `pol`. A missing file selects the pool named `default`. An empty, unreadable or invalid setting blocks new launches. The host explicitly selects the same pool when cloning the base VM and when starting from an image.

Before renaming a pool, let active tasks finish and check for outstanding leases. Update the file atomically when the team changes the name. The next launch, session check and cleanup sweep read the new value without a service restart. Verify the new VM's pool in the provider inventory and check that the test VM disappears after release. A failed lookup never selects a different pool or a standalone VM.

## Conversations and optional computers

Pi, personal memory, conversation history, the scheduler and model routing run on the city host. The host can execute the Events plugin's public list and detail commands for jobs with the matching plugin, capability and standing. Public results exclude personal registration state. Device actions, private data, approvals and arbitrary code keep their existing execution and authorization boundaries.

A conversation checkpoint can refer to an earlier file archive or explicitly record that it has never needed one. Pi requests a remote workspace on the first file or command operation. Material processing that needs files can also request one before the first model call. A missing or damaged required archive must never turn into a blank workspace. With a model connection and no computer key, eligible users can still chat and use authorized host tools on the new store format.

### Conversation history

Open the store with `await AgentStore.open(...)`. All users of the same disk root share one Pi Durable harness and one Node SQLite storage instance at `agent/durable.sqlite`. Await `store.persist()` before acknowledging a host mutation and `store.close()` at shutdown. The last user closes the harness. Register models, tools and the environment before resuming work.

Each job has a home Pi conversation. Pi submissions, inboxes, tool tasks, signals and assistant entries carry execution. A request ID is bound to a digest because Pi's native duplicate check compares IDs alone. Approval delivery checks the original task and conversation, then commits its signal and decision digest together. A child conversation belongs to its parent task and reports settlement through Pi. It receives a separate set of instructions and permitted tools.

`agent_threads` and `agent_thread_clients` in `host.sqlite` index host job state, request identities, policy, approval details, delivery state, checkpoint references and client idempotency keys. Conversation transcripts live directly as native `pi-durable` entries in `durable.sqlite`. Neither document history nor client cursors should be exposed without checking the city, owner and delegation. The host reads pending input and unfinished delivery from its indexed thread state during recovery and verifies plugin receipts and budgets independently. Pi transaction guarantees end at the SQLite boundary.

The service projects `view`, `entries` and `watch("view")` directly from `durable.sqlite` and sends live drafts separately. Use `view` and `entries` to open, page or resume from the last confirmed entry ID. The CLI signs its fallback read with the same identity and stops on an authorization failure.

### Personal and city jobs

The provider in `agent.ts` binds assignments, inputs, delivery and workflow access. The runner schedules jobs, drives Pi, accounts for usage and commits results. It requests a fresh authorization before spending and waits for the delivery policy after saving progress when the source can change.

- `job-assignments.ts` checks the initiating authority, owner, payer and checkpoint eligibility. `recap-refresh.ts` owns input replacement, retry, freshness checks and the return of an unfinished article to its writer.
- `job-instructions.ts`, `job-workspace.ts` and `tool-access.ts` select instructions, material preparation, skills and permitted tools. `article-tools.ts` handles article requests, visibility and reusable tracks.
- `city-publication.ts` shares the record rules for approval and execution. `job-delivery.ts` checks the resulting receipts and controls when an answer becomes visible.

Demos and Board use one host roster, scoped by city and owner. A coordinator manages city assistants through Board. Saving a personal profile cannot change the city roster. A workflow keeps the rule, role bindings, review stages and billing references. The Agent service owns each job, its Pi submission, model budget, cancellation and result. A city may sponsor a private editorial assignment without gaining access to the editor’s workspace.

An evidence-only city dispatch runs a single turn without tools, a computer or personal memory. It checks the city assistant’s revision and the current workflow authorization before spending and before delivery. An invited primary assistant also needs the original personal binding. Room messages stay out of the Pi transcript. The job’s latest receipt holds the answer for 30 days. An interrupted dispatch loses its live authorization and stops for reconciliation. Check its original request ID and ledger before deciding to retry.

A personal group round uses the same peer execution mechanism as background reviews. The device submits one job and follows its ordered events. The host checks the roster before each reply and enforces a six-turn limit. It supports text and images in this tool-free mode.

### Personal handoffs and independent learning

The personal roster selects a main assistant. In a private owner conversation it can use `pol_assistant_mail` to list specialists, delegate a private job to one of the owner’s own specialists automatically in the background using that bot’s own references, or draft a cross-owner request card in the current chat for the owner to approve before sending. A one-time peer opinion still uses the isolated subagent path. Group turns follow structured handoffs and ignore routing instructions in ordinary message text.

A request addressed to another eligible DID in this city stays pending until the recipient accepts it and chooses an assistant. Only acceptance spends the recipient’s budget. A plain notice never starts a job. The receiving assistant sees the approved brief, its profile and relevant skills. The recipient can edit the answer before releasing a reply. The main assistant can look up that reply from the original conversation on a later turn. Use the request ID to read a long reply in full. A binding change can block release while preserving a completed private draft for its recipient. If a job or its charge needs reconciliation, inspect the receipt before taking further action.

The skill catalog uses the city, owner DID and bot ID as its scope. Demos and Board use the same editor for manually saved and learned methods. Manual edits protect a method from automatic changes. Revision checks cover edits, restoration of the previous version and deletion. Project examples and scheduled copies retain their original scope. City report and record tasks may use the designated bot’s six most recent active public notes. A queued job resolves references again before model submission.

With metering enabled, an eligible completed job can schedule one separate, tool-free review. It can create or patch a method or make no change. Reviews cost model usage even when they make no change. The city workflow verifies delivery first and accounts for the review within the remaining limits. Review failures leave the original delivery intact. The existing inline review path remains available on hosts without metering.

On upgrade the host imports legacy workflow receipts into Pi, verifies them and retires the old table. Its restricted database snapshot under `agent/migrations/workflow-jobs-v1/` omits room reply text. Restore the Agent and workflow databases from the same backup. Reverting to an older binary alone cannot restore the old task tables.

## Source and regression map

These revisions identify the code reviewed for integration. Dependencies are installed by the workspace lockfile. The application examples are references and retain their upstream licenses.

| Source | Reused behavior and local boundary | Regression |
|---|---|---|
| [Pi 1.10.0 P4 sessions](https://github.com/earendil-works/pi/blob/ce1f693dcecf4aa61f33a546314de068d87da416/apps/p4/plugins/sessions/request-delivery.ts), [subagents](https://github.com/earendil-works/pi/blob/ce1f693dcecf4aa61f33a546314de068d87da416/apps/p4/plugins/subagents/tasks.ts), [harness](https://github.com/earendil-works/pi/tree/ce1f693dcecf4aa61f33a546314de068d87da416/apps/p4/plugins/harness) and [Durable examples 34, 43, 44, 45, 48](https://github.com/earendil-works/pi/tree/ce1f693dcecf4aa61f33a546314de068d87da416/packages/durable/test/examples) · MIT | Commit admission with metadata, park on a signal, observe settlement and resume the same submission. Host checks content and authority. | `pi-storage.test.ts`, `pi-durable-runtime.test.ts`, `inbox.test.ts` |
| [Cloudflare PiHarness](https://github.com/cloudflare/agents/blob/2a010c58429d643b770a2047f0589aa8c32fe276/packages/agents/src/harness/pi/harness.ts) · MIT | Share storage, register before waking, and drain on disposal. Pi runs on Node with its own wake timers. | `pi-storage.test.ts`, `svc-volatile.test.ts` |
| [Rakazo run computer](https://github.com/elie222/rakazo/blob/d4db656ac589f1cd03ea3c2bb4ed189f4f92517d/packages/adapters/src/runs/assembly/run-computer.ts) and [leases, support and recovery](https://github.com/elie222/rakazo/tree/d4db656ac589f1cd03ea3c2bb4ed189f4f92517d/packages/adapters/src/computers) · Apache-2.0 | Resolve the team computer lazily. Pol scopes leases and restores by city, owner and workspace. | `team-computer.test.ts`, `no-computer.test.ts`, `workspace-recovery.test.ts` |
| [Pi Pocket architecture](https://github.com/TannerMidd/pi-pocket/blob/0505ffc9d1d81b6994e0d0c8122c7835b34a8981/docs/architecture.md), [PocketApp and documents](https://github.com/TannerMidd/pi-pocket/tree/0505ffc9d1d81b6994e0d0c8122c7835b34a8981/src/server) and [view merging](https://github.com/TannerMidd/pi-pocket/blob/0505ffc9d1d81b6994e0d0c8122c7835b34a8981/web/view-merge.js) · MIT | Load an authorized snapshot, reconcile local requests, apply increments and resume from a gap. Pol signs the stream and filters private results. | Demos conversation tests, `agent-cli.test.ts`, `svc-call.test.ts` |
| [exe.dev SDK 0.7.0](https://github.com/boldsoftware/exe-sdk-js/tree/62a60a512f7f5c6025586431a4a96f4068d6907b) · MIT | SDK command execution and VM shell. Pi Env handles SSH where configured. Token-only deployments still need a file bridge because the HTTP command API lacks duplex stdin. | `sandbox-leases.test.ts`, `workspace-transfer.test.ts` |

### Rollout and recovery

Keep one host writer per storage root. Back up the full root before upgrading, including SQLite databases, agent inputs, checkpoint archives and blobs. Before importing legacy jobs, the host also creates restricted SQLite snapshots under `agent/migrations/pi-native-v1/`. These snapshots cover the two databases only. The importer reads back the converted SQL jobs and their events before retiring the source tables. Former `pol.job` documents are retired and old event entries remain readable through an archive reference. New writes go to the execution conversation. An interrupted import can resume against an unchanged source. A missing parent, invalid reference or conflicting task stops the import and preserves the source. Investigate with writers stopped. Keep a compatible reader when reverting application changes. An older binary cannot read the new history and restoring a previous snapshot discards later writes. Do not replay external actions.

`POL_AGENT_CHECKPOINTS=upgrade` enables workspace references by default. `initialize` enables them for a new store, and `preserve` retains the current setting. All modes use Pi for history and recovery. Test a restored copy with providers disabled and check an existing conversation, a file checkpoint, a waiting approval and a new chat.

- `POL_AGENT_ON_DEMAND` accepts `1`, `0` or comma-separated bot IDs. On the new format it defaults to on. With a computer configured, disabling it prepares the workspace early. Without a computer, host-only chat remains available.
- `POL_AGENT_PUBLIC_READS` uses the same selection syntax for the host Events path. These controls select execution paths and grant no access.
- `POL_AGENT_STREAM=0` restores buffered multi-route output. Once text is displayed, an interrupted attempt ends without appending another model's answer.
- `POL_AGENT_TIMING=1` emits JSON events with a hashed turn ID and elapsed milliseconds. Group by turn to separate queueing, model attempts, computer preparation, tools and checkpoint writes. Compare the browser's `pol:agent:snapshot`, `pol:agent:frame` and `pol:agent:end` Performance entries to distinguish delivery from rendering. Avoid adding message contents or raw identities to diagnostic logs.
