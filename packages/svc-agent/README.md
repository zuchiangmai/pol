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

## Cloud computer egress

A cloud computer has no outbound internet by default. A task can list approved domains in `egress` when it starts. Each domain also allows its subdomains, and the host sends those requests through the configured iron-proxy. Without a proxy the task stays offline. Loopback, private, link-local and metadata addresses stay blocked under every policy. Set `sandboxEgress` to `all` or `integrations` only for a city that accepts that risk.

Files in the workspace never change persistent memory. The host restores `MEMORY.md` and `.pol/MEMORY.md` after an edit, and only the memory tools and RPCs save entries.

## Agent database

The host keeps shared work items and city memories in `agent.sqlite`, beside `host.sqlite` in the records data directory. The file uses WAL mode and a five-second busy timeout, so agent writes never wait on the city's main database. Back it up with the data directory. Personal job logs are deleted seven days after their last change, together with their events, messages and write steps. City jobs and work items stay until a coordinator removes them.

`memory-search` reads city memories and past city conversations through trigram indexes. Words of one or two characters, which trigrams cannot match, fall back to a substring scan. Personal conversations are never indexed. Coordinators claim, snooze, dismiss and reopen a shared item with `item-action` at the version they read. A second claim at the same version fails with `conflict`.

## Assistant engine

A `start` with `scope` runs on the assistant engine, not the older personal Bot runner. `self` is your own assistant and you pay for it. `city` is the city's shared assistant, open to coordinators and paid by the city. `get`, `say`, `approve` and `stop` follow the job to whichever engine holds it. The engine runs each model step through the Vercel AI SDK on the city's model routes, so fallback after a 429 and per-step billing work as for other agent calls. It keeps the whole job in `agent.sqlite`.

`say` with `mode: "steer"` reaches the running turn before its next model step, in the order sent. `mode: "followup"` waits until the turn ends. `stop` aborts the live model stream at once. A write tool pauses the job in `waiting_approval` until a person approves, even across a host restart. If the host stops while an approved write is running, the job comes back as `needs_reconcile` with `reconcile.idempotencyKey`, and the write is never sent again by itself. A person checks it, then calls `approve` with `allow: true` if it took effect or `allow: false` if not.

Watch a job from a terminal with `pol host-agent --trace "<prompt>" --host <url>`. It prints the memories injected, each tool call with its arguments, the raw result beside the text the model sees, and for each step the model, time to first token, tokens, cost and whether a cloud computer was used. In a terminal it asks before approving a paused write. `--json` prints the same events as JSON lines.

### Tools and approval

The assistant gets the same tools that plugins register with `ctx.tools.register`, plus the host's record reads (`search_records`, `get_record`, `list_services`), `propose_draft` and, for the city assistant only, `publish_city_notice` and `publish_city_archive`. When the host has a cloud computer backend it also offers `sandbox_run` for heavy work. Each command's `effect` decides what happens:

- `read` runs at once on the host.
- `draft` runs at once and keeps an unpublished draft. Nothing outside the job changes.
- `write`, or a command with `confirm`, pauses the job with a preview of the arguments. It runs once, after a person approves it.

The host checks the caller's standing on every call. Only current coordinators use the city assistant and approve its writes. When a coordinator approves a city notice or archive item, the host signs it as the city, with the approver recorded in `via.agent`. A personal assistant serves only its owner.

A command can set `toModelOutput` to give the model a short summary. The job keeps the full result for the app and for `--json`. Use `modelPreview` from `@pol/app-kit` to cut long text and say how to read the rest. Without a summary the model reads the result as JSON, cut at 6,000 characters.

### City assistant memory

Every current coordinator reaches the same city assistant under their own DID. Its runs bill the city, and the job keeps who asked and who approved each write. A coordinator who loses the role is refused at once, on jobs, memory and search alike.

The system prompt holds three parts, fixed when a job starts: the host's safety rules, the assistant's role, and the names of its skills. The role is the default for the scope unless the bot's `soul` is set. The assistant reads a skill in full with `read_skill`. Memory never enters the system prompt. Confirmed city rules, preferences and facts arrive as one labeled user message, frozen for the job, so a memory saved during a job takes effect from the next job.

Coordinators manage city memory with `memory-list`, `memory-save` and `memory-delete` on bot `city-default`. An entry holds at most 240 characters, and all entries together at most 3,000. A save that would pass the limit fails with `budget-exceeded` and lists the current entries, so someone replaces or removes one first. Changing an entry needs the `expectedVersion` last read. An entry takes effect only when a coordinator saves it with `confirmed: true`. Editing it without `confirmed` puts it back on hold. The assistant can propose an entry with `propose_city_memory`, which waits for confirmation, and can replace or remove one with `curate_city_memory` after a coordinator approves. Memory refuses private keys, tokens, passwords, health details and judgments about people.

### Cloud computers on demand

Chat, plugin reads, drafts and approved writes run on the host and never start a cloud computer. A job borrows one the first time it calls `sandbox_run`, without internet access, and keeps it until the job ends. While the job waits for approval, or after 60 seconds without a command, the host saves the workspace as a checkpoint and returns the computer. If the job needs one again, it borrows a fresh computer and restores the checkpoint. `sandboxWarmStandby` keeps that many spare computers ready, one by default: when an exe.dev token is set the host warms them as it starts and tops them up after each borrow.

The payer of the job pays for each started second a computer was held, at `sandboxMicrosPerSecond` (30 µ$ by default). These charges go to the AI budget as service `sandbox`, beside model, image and transcription costs, and show in the monthly audit.

### Shared work items and reminders

The host keeps one shared list of city work items in `agent.sqlite`. Every coordinator sees the same list. Each time records arrive, and once a minute, the host checks three rules without calling a model:

- `event_recap`: a finished event has recordings, slides or photos but no published article.
- `pending_review`: a city job not tied to an item is waiting for approval, needs someone to check an interrupted write, or recently failed.
- `event_preflight`: an event starts within 24 hours and is missing a place, a description or a cover.

Each rule raises at most one item per source, no matter how many files are uploaded. A dismissed or finished item stays quiet until its material changes. Coordinators read items with `item-list` and act on them with `item-action`, passing the version they last read. When one coordinator claims an item, the others get `conflict`. Starting a city job with `itemId` claims the item. A second start returns the job already running. When the job saves a draft, the item moves to `review`. When a coordinator approves the publish, the item moves to `done`, and that coordinator is recorded as the approver.

Coordinators schedule checks with `routine-save` on bot `city-default`. Before each run, the host checks that the routine's creator is still a coordinator. If not, it disables the routine. A scheduled check runs without a cloud computer and can only read and call `raise_city_item`. It reports `acted`, `waited` or `silent` and says nothing when there is nothing to do. When `notifyWebhook` is set, new items are posted there as a title, a summary of up to 160 characters, and a link to `/demos?item=<id>`, never a transcript or a secret. During `notifyQuietHours` (for example `22:00-08:00` in `notifyTimezone`), posts wait until the quiet hours end.

From the terminal, `pol host-agent items --scope city` lists the items, and `pol host-agent item --item <id> --action claim --version <n>` claims one. Then `pol host-agent start --scope city --item <id> --ask <prompt> --trace` drafts it. In Demos, the 「城邦」 view shows the one item to handle first, with 现在做, 稍后提醒 and 不用了.

### Personal memory

Any resident can run their own assistant with `scope: "self"`, paid from their own AI allowance. No one else can read, list, steer or stop their jobs. A person's memory lives on their devices, in the Demos `demos/memory` table, sealed in `me/box`. The host never stores it. For one message, the device can send a profile of up to 2,000 characters as `ephemeralProfile`, built from the entries in the task's category that are set to attach, plus up to 20 notes the person chose as `ephemeralNotes`. The engine adds both to that turn as a `user` message and records only their size, as a `memory` event. It drops them when the job ends, and never writes them to `agent.sqlite` or a cloud computer. `pol host-agent start --profile <text> --note <text>` does the same from a terminal. A personal job, with its events, inbox, write steps and checkpoints, is deleted 7 days after its last change. The host checks for expired jobs every hour.

### Code Mode and helpers

Both are off by default. Set `codeMode` to give the assistant a `run_code` tool. It runs a short JavaScript program in an in-process QuickJS-WASM isolate. The program can call only the tools whose effect is `read`, as `await tools.<name>(args)`. Each call still goes through the same policy checks as a direct call. The isolate has no network, files, process or environment. It is stopped after `codeModeTimeoutMs` (5 seconds by default) or at 32 MiB of memory. A question that joins several plugins takes one step and borrows no cloud computer.

Set `subagents` to give the assistant a `subagents` tool. It hands one to three self-contained briefs to helpers that have no tools and no memory. `parallel` runs them side by side. `chain` runs them in order and passes each helper the previous answer. Each helper is a child row in `jobs` with `parent_job_id` and `batch_id`. It is billed to the parent job and is left out of `list`, boot recovery and the coordinator work list. If the parent stops or the host restarts mid-batch, running the same call again, or calling `recover` with the batch id, returns the finished answers. Helpers that did not finish are marked aborted. Nothing is run or billed again.

### Sandbox benchmark and eval

`flySpritesSandbox` is a `SandboxBackend` on the Fly Sprites REST API. It creates one Sprite per session, sets a deny-all network policy before running code, and deletes the Sprite on close. `node scripts/sandbox-bench.ts --rounds 3 --out report.md` runs the same draft workload on exe.dev (when `EXE_TOKEN` is set), Fly Sprites (when `SPRITES_TOKEN` is set) and a local process baseline. It measures the first command, a warm borrow, end-to-end time and cost per draft. Cost is held seconds times `--exe-rate` or `--sprites-rate` in µ$/s, not an invoice. A backend without a token is listed as not measured.

`node scripts/agent-eval/live.ts` runs 12 community cases: recaps with citations, memory recall and updates, staying quiet, and joining plugins. It scores invented citations, needless cloud computers, memory updates, unwanted actions and missed sources. Without `--live` it plays reference scripts, which checks the scoring. With `--live` and `POL_EVAL_BASE`, `POL_EVAL_MODEL` and `POL_EVAL_KEY` it calls a real model and prints pass rates, tokens and cost.

## Private Garden preview

Only the host with the exact site origin `https://polis.exe.xyz` can use this opt-in transport. Reserve up to three new personal Bots for one consenting test coordinator. Turn off Web Search, connect Garden and start each draft in the normal Assistant UI. An operator must have an active connection to that tester's private model worker. Never put a Codex login or token on the host.

The service account owns a mode 0700 directory `~/.pol-garden-preview`. Forward its Unix socket `model.sock` privately to the worker. Put a temporary `scope.json` beside it with the coordinator DID in `owner`, an array of personal Bot IDs in `bots`, and an expiry in Unix milliseconds in `expires` within four hours. Remove both files and the directory on disconnect. The Assistant status is per identity. Other Bots still require their own normal model route.

The worker accepts HTTP `POST /complete` over that socket only. The JSON body contains `bot`, `slot`, `messages` (including images), optional `tools`, `think` and `maxTokens`. The worker returns an AgentChatAnswer for `gpt-6.3-astra`. Use a fresh context for each invocation, disable local tools, and discard temporary inputs. Pi on the host still executes the tools, enforces approvals and meters usage. Disconnecting interrupts the task. An existing preview conversation requires the private connection to continue.

The private model uses the coordinator's own subscription. An admitted request pins the active socket before queueing. The runner tracks actual model usage on each job and on a separate in-memory preview meter with no additional daily token ceiling or city API charge. The subscription's own limits still apply. Private turns have a 30-minute deadline and keep the normal step and task limits. The city model meters and other conversations retain their existing settings.

If a commissioned private Garden turn finishes with text while delivery still needs review, the runner can continue it twice within the same turn. It keeps the review state and the original request. A draft still requires the independent verdict and matching file hashes. A cancellation, a provider error or an exhausted limit stops the turn.
