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

## Private Garden preview

Only the host with the exact site origin `https://polis.exe.xyz` can use this opt-in transport. Reserve up to three new personal Bots for one consenting test coordinator. Turn off Web Search, connect Garden and start each draft in the normal Assistant UI. An operator must have an active connection to that tester's private model worker. Never put a Codex login or token on the host.

The service account owns a mode 0700 directory `~/.pol-garden-preview`. Forward its Unix socket `model.sock` privately to the worker. Put a temporary `scope.json` beside it with the coordinator DID in `owner`, an array of personal Bot IDs in `bots`, and an expiry in Unix milliseconds in `expires` within four hours. Remove both files and the directory on disconnect. The Assistant status is per identity. Other Bots still require their own normal model route.

The worker accepts HTTP `POST /complete` over that socket only. The JSON body contains `bot`, `slot`, `messages` (including images), optional `tools`, `think` and `maxTokens`. The worker returns an AgentChatAnswer for `gpt-6.3-astra`. Use a fresh context for each invocation, disable local tools, and discard temporary inputs. Pi on the host still executes the tools, enforces approvals and meters usage. Disconnecting interrupts the task. An existing preview conversation requires the private connection to continue.

The private model uses the coordinator's own subscription. An admitted request pins the active socket before queueing. The runner tracks actual model usage on each job and on a separate in-memory preview meter with no additional daily token ceiling or city API charge. The subscription's own limits still apply. Private turns have a 30-minute deadline and keep the normal step and task limits. The city model meters and other conversations retain their existing settings.

If a commissioned private Garden turn finishes with text while delivery still needs review, the runner can continue it twice within the same turn. It keeps the review state and the original request. A draft still requires the independent verdict and matching file hashes. A cancellation, a provider error or an exhausted limit stops the turn.

## Conversations and optional computers

Pi, personal memory, conversation history, the scheduler and model routing run on the city host. The host can execute the Events plugin's public list and detail commands for jobs with the matching plugin, capability and standing. Public results exclude personal registration state. Device actions, private data, approvals and arbitrary code keep their existing execution and authorization boundaries.

A conversation checkpoint can refer to an earlier file archive or explicitly record that it has never needed one. Pi requests a remote workspace on the first file or command operation. Material processing that needs files can also request one before the first model call. A missing or damaged required archive must never turn into a blank workspace. With a model connection and no computer key, eligible users can still chat and use authorized host tools on the new store format.

### Rollout and recovery

Use the compatibility release from #877 as the minimum rollback target before changing the store format. The preview city upgrades existing checkpoints on startup. Other cities default to `POL_AGENT_CHECKPOINTS=initialize`, which uses references for a new checkpoint table and preserves an existing table. Stop writers and take a consistent backup of the full storage root, including host.sqlite and its WAL, Pi durable databases, agent-inputs, agent-checkpoints, and referenced blobs. Test restore on an isolated copy with providers disabled. Check an existing conversation, one with files, a waiting approval and a new chat.

Set `POL_AGENT_CHECKPOINTS=upgrade` to change the checkpoint column in one transaction on startup. This retains existing snapshots and prevents earlier binaries from writing incompatible state. The compatibility release can read and write both formats. Restart that release with `POL_AGENT_CHECKPOINTS=preserve` to retain the current format. This does not downgrade the database. Do not mix writers or replay pending external actions. Restoring a pre-upgrade backup discards later writes.

- `POL_AGENT_ON_DEMAND` accepts `1`, `0` or comma-separated bot IDs. On the new format it defaults to on. For the preview city with a configured computer, the default cohort is the owner’s personal Pol assistant and custom `self-` Bots. Delegated and group sessions stay on the previous path by default. With a computer configured, disabling it prepares the workspace early. Without a computer, host-only chat remains available.
- `POL_AGENT_PUBLIC_READS` uses the same selection syntax and preview cohort for the host Events path. These controls select execution paths and grant no access.
- `POL_AGENT_STREAM=0` restores buffered multi-route output. Once text is displayed, an interrupted attempt ends without appending another model's answer.
- `POL_AGENT_TIMING=1` emits JSON events with a hashed turn ID and elapsed milliseconds. Group by turn to separate queueing, model attempts, computer preparation, tools and checkpoint writes. Compare the browser's `pol:agent:snapshot`, `pol:agent:frame` and `pol:agent:end` Performance entries to distinguish delivery from rendering. Avoid adding message contents or raw identities to diagnostic logs.
