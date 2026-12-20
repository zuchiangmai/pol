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

Pi owns model replies, tool arguments, top-level tool results and sleeping tasks. The service reads each referenced entry in the scope of its job, city and owner. Use `runner.get` or `store.transcript` to read a conversation. Raw event rows contain internal Pi references. Private memory tools expose a summary, and nested calls without a model entry keep their result in the service event.

Pol keeps one ordered set of host events for requests, approvals, deliveries and outcomes. Jobs and checkpoints refer to those events by local sequence number. Private approval input and edited parameters stay private until Pi consumes the decision. A restart resends an outstanding decision to the same task and signal key. Pi handles duplicate delivery. The host uses `p-queue` to limit admissions across the city and per payer. A sleeping approval releases its slot.

### Rollout and recovery

Older releases can read the old inline history. They cannot reconstruct newer entries that use Pi and event references. Keep the current reader when reverting application changes after the first new writes. A binary rollback alone can leave new history unreadable. Cities default to `POL_AGENT_CHECKPOINTS=upgrade`, which changes the checkpoint column in one transaction on startup. Stop writers and take a consistent backup of the full storage root, including host.sqlite and its WAL, Pi durable databases, agent-inputs, agent-checkpoints, and referenced blobs. Test restore on an isolated copy with providers disabled. Check an existing conversation, one with files, a waiting approval and a new chat.

Set `POL_AGENT_CHECKPOINTS=initialize` to use references only for a new checkpoint table while preserving an existing table, or `POL_AGENT_CHECKPOINTS=preserve` to retain the current format on startup. Upgrading retains existing snapshots and prevents earlier binaries from writing incompatible state. The compatibility release can read and write both formats. Setting `preserve` does not downgrade an upgraded database. Do not mix writers or replay pending external actions. Restoring a pre-upgrade backup discards later writes.

- `POL_AGENT_ON_DEMAND` accepts `1`, `0` or comma-separated bot IDs. On the new format it defaults to on. With a computer configured, disabling it prepares the workspace early. Without a computer, host-only chat remains available.
- `POL_AGENT_PUBLIC_READS` uses the same selection syntax for the host Events path. These controls select execution paths and grant no access.
- `POL_AGENT_STREAM=0` restores buffered multi-route output. Once text is displayed, an interrupted attempt ends without appending another model's answer.
- `POL_AGENT_TIMING=1` emits JSON events with a hashed turn ID and elapsed milliseconds. Group by turn to separate queueing, model attempts, computer preparation, tools and checkpoint writes. Compare the browser's `pol:agent:snapshot`, `pol:agent:frame` and `pol:agent:end` Performance entries to distinguish delivery from rendering. Avoid adding message contents or raw identities to diagnostic logs.
