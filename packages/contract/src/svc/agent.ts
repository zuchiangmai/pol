import { argsOf, type FieldShape, service, type Value, valueProblem } from "@pol/zu";
import { KEY_CALL, STATE_CALL } from "./keyed.ts";

/** Lifecycle states of an asynchronous cloud agent job. */
export type AgentJobState = "queued" | "running" | "waiting_approval" | "needs_reconcile" | "done" | "stopped" | "failed";

/** Whose assistant a job runs for: the city's shared assistant or the caller's own. */
export const AGENT_SCOPES = ["city", "self"] as const;
/** Whose assistant a job runs for. */
export type AgentScope = (typeof AGENT_SCOPES)[number];

/** How a message reaches a job: between steps of the running turn, or after the turn ends. */
export const AGENT_SAY_MODES = ["steer", "followup"] as const;
/** How a message reaches a job. */
export type AgentSayMode = (typeof AGENT_SAY_MODES)[number];

/** What a shared work item asks for. */
export const WORK_ITEM_KINDS = ["event_recap", "pending_review", "event_preflight", "scheduled_notice"] as const;
/** What a shared work item asks for. */
export type WorkItemKind = (typeof WORK_ITEM_KINDS)[number];

/** Where a shared work item stands. */
export const WORK_ITEM_STATES = ["new", "doing", "review", "snoozed", "done", "dismissed"] as const;
/** Where a shared work item stands. */
export type WorkItemState = (typeof WORK_ITEM_STATES)[number];

/** What a person may do to a shared work item. */
export const WORK_ITEM_ACTIONS = ["claim", "snooze", "dismiss", "reopen"] as const;
/** What a person may do to a shared work item. */
export type WorkItemAction = (typeof WORK_ITEM_ACTIONS)[number];

/** What a city memory holds: a preference, a standing rule, or a fact. */
export const CITY_MEMORY_KINDS = ["preference", "rule", "fact"] as const;
/** What a city memory holds. */
export type CityMemoryKind = (typeof CITY_MEMORY_KINDS)[number];

/** The uses an owner may give a personal bot memory, and the kinds of a city memory. */
export const MEMORY_KINDS = ["general", "profile", "project", "article", ...CITY_MEMORY_KINDS] as const;

/** What a routine's last check found: it acted, it waits for something, or it had nothing to say. */
export const ROUTINE_CHECK_STATUSES = ["acted", "waited", "silent"] as const;
/** What a routine's last check found. */
export type RoutineCheckStatus = (typeof ROUTINE_CHECK_STATUSES)[number];

/** Where a routine's reminder goes: the in-app stream, or also the city's webhook. */
export const NOTIFY_CHANNELS = ["in_app", "webhook"] as const;

/** Where a memory search hit comes from. */
export const MEMORY_HIT_SOURCES = ["memory", "history"] as const;

/** The longest personal profile a turn may carry, in characters. It is used in memory only. */
export const EPHEMERAL_PROFILE_MAX_CHARS = 2000;
/** The most personal notes a turn may carry. */
export const EPHEMERAL_NOTES_MAX = 20;
/** The longest personal note a turn may carry, in characters. */
export const EPHEMERAL_NOTE_MAX_CHARS = 2000;
/** The longest one memory entry may be, in characters. */
export const MEMORY_ENTRY_MAX_CHARS = 240;
/** The most characters the city's hot memory may hold in all. */
export const CITY_HOT_MEMORY_MAX_CHARS = 3000;
/** The most hits or items one list or search call returns. */
export const AGENT_LIST_MAX = 100;

/** Specialist role profile identifiers for personal and community tasks. */
export type AgentRoleId = "general" | "editor" | "curator" | "clerk";

/** Deliverable artifact kinds produced by an agent run for local device sign-off. */
export type AgentDeliverableKind = "post_article" | "archive_batch" | "bulletin_notice" | "report" | "plugin_actions";

/** Trigger kinds for persistent bot routines. */
export type AgentRoutineTriggerKind = "schedule" | "event";

/** Event kinds persisted in a job's append-only log. */
export type AgentEventKind =
  | "user"
  | "steer"
  | "assistant"
  | "tool_call"
  | "approval_req"
  | "approval_res"
  | "tool_result"
  | "plan"
  | "checkpoint"
  | "question"
  | "deliverable"
  | "handoff"
  | "routine"
  | "memory"
  | "step"
  | "done"
  | "stopped"
  | "error";

const EVENT_SHAPE = {
  type: "map",
  req: ["seq", "kind", "at", "data"],
  fields: {
    seq: { type: "integer", doc: "Monotonic sequence number within the job." },
    kind: {
      type: "string",
      doc: "Event kind: user, steer, assistant, tool_call, approval_req, approval_res, tool_result, plan, checkpoint, question, deliverable, handoff, routine, memory (memory ids injected with role user), step (model step trace: model, ttftMs, tokens, costMicros, vmAcquired), done, stopped, or error.",
    },
    at: { type: "integer", doc: "Timestamp in epoch milliseconds." },
    data: { type: "string", doc: "JSON-encoded event payload." },
  },
} as const satisfies FieldShape;

const PENDING_SHAPE = {
  type: "map",
  req: ["callId", "tool", "input"],
  fields: {
    callId: { type: "string", doc: "Identifier of the tool call awaiting approval." },
    tool: { type: "string", doc: "Name of the tool awaiting approval." },
    input: { type: "string", doc: "JSON-encoded arguments proposed by the model." },
  },
} as const satisfies FieldShape;

const ATTACHMENT_SHAPE = {
  type: "map",
  req: ["name", "mime"],
  fields: {
    name: { type: "string", doc: "Filename staged under /workspace/inputs/." },
    mime: { type: "string", doc: "MIME media type of the attachment." },
    text: { type: "string", doc: "Optional UTF-8 text payload." },
    base64: { type: "string", doc: "Optional base64-encoded binary payload." },
    cid: { type: "string", doc: "Optional host blob CID string to stage directly." },
  },
} as const satisfies FieldShape;

const PLAN_STEP_SHAPE = {
  type: "map",
  req: ["title", "status"],
  fields: {
    title: { type: "string", doc: "Short step label." },
    status: { type: "string", doc: "Step status: pending, in_progress, done, or skipped." },
  },
} as const satisfies FieldShape;

const CHECKPOINT_SHAPE = {
  type: "map",
  req: ["seq", "label", "createdAt", "bytes"],
  fields: {
    seq: { type: "integer", doc: "Monotonic checkpoint sequence number within the job." },
    label: { type: "string", doc: "Short summary of what changed at this checkpoint." },
    createdAt: { type: "integer", doc: "Creation timestamp in epoch milliseconds." },
    bytes: { type: "integer", doc: "Compressed .tar.zst archive byte size." },
  },
} as const satisfies FieldShape;

const BLOB_ITEM_SHAPE = {
  type: "map",
  req: ["path", "cid", "mime", "size"],
  fields: {
    path: { type: "string", doc: "Relative workspace path that produced this blob." },
    cid: { type: "string", doc: "Content-addressed blob CID string held by the city host." },
    mime: { type: "string", doc: "Verified media MIME type." },
    size: { type: "integer", doc: "Size in bytes." },
    alt: { type: "string", doc: "Optional accessibility caption." },
  },
} as const satisfies FieldShape;

const DELIVERABLE_SHAPE = {
  type: "map",
  req: ["id", "kind", "title", "summary", "body", "createdAt"],
  fields: {
    id: { type: "string", doc: "Stable deliverable identifier within the job." },
    kind: { type: "string", doc: "Deliverable kind: post_article, archive_batch, bulletin_notice, or report." },
    title: { type: "string", doc: "Human-readable deliverable title." },
    summary: { type: "string", doc: "Brief summary for review cards." },
    body: { type: "string", doc: "JSON-encoded structured deliverable payload ready for local signing." },
    createdAt: { type: "integer", doc: "Creation timestamp in epoch milliseconds." },
    blobs: { type: "list", items: BLOB_ITEM_SHAPE, doc: "Generated or promoted host blobs referenced by this deliverable." },
  },
} as const satisfies FieldShape;

const QUESTION_SHAPE = {
  type: "map",
  req: ["callId", "prompt", "options"],
  fields: {
    callId: { type: "string", doc: "Pending callId to answer via approve." },
    prompt: { type: "string", doc: "Clarifying question for the task owner." },
    options: { type: "list", items: { type: "string" }, doc: "Suggested multiple-choice answers." },
  },
} as const satisfies FieldShape;

const SUMMARY_SHAPE = {
  type: "map",
  req: ["job", "state", "ask", "steps", "tokens", "createdAt", "updatedAt"],
  fields: {
    job: { type: "string" },
    projectId: { type: "string", doc: "Opaque project identifier for routing personal conversations and drafts." },
    bot: { type: "string" },
    owner: { type: "string" },
    holder: { type: "string" },
    cap: { type: "string" },
    role: { type: "string" },
    profile: { type: "string" },
    state: { type: "string" },
    ask: { type: "string" },
    steps: { type: "integer" },
    tokens: { type: "integer" },
    model: { type: "string" },
    deliverableCount: { type: "integer" },
    checkpointCount: { type: "integer" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

const CITY_PASS_SHAPE = {
  type: "map",
  req: ["bot", "key", "who", "cap", "can", "active", "createdAt", "updatedAt"],
  fields: {
    bot: { type: "string", doc: "City bot identifier bound to this pass." },
    key: { type: "string", doc: "Record key of the city-signed cap/grant record." },
    who: { type: "string", doc: "Agent Ed25519 did:key public identity." },
    cap: { type: "string", doc: "CID of the current city-signed cap/grant record." },
    can: { type: "list", items: { type: "string" }, doc: "Granted service call scopes (<service>/<call> or <service>/*)." },
    end: { type: "integer", doc: "Optional expiry timestamp in epoch milliseconds." },
    active: { type: "boolean", doc: "Whether the cap/grant record is currently live and unexpired in city storage." },
    createdAt: { type: "integer", doc: "Creation timestamp in epoch milliseconds." },
    updatedAt: { type: "integer", doc: "Last update timestamp in epoch milliseconds." },
  },
} as const satisfies FieldShape;

const MEMORY_SHAPE = {
  type: "map",
  req: ["id", "bot", "topic", "text", "tainted", "updatedAt"],
  fields: {
    id: { type: "string", doc: "Stable memory entry identifier." },
    bot: { type: "string", doc: "Persistent bot identifier." },
    topic: { type: "string", doc: "Memory topic category." },
    text: { type: "string", doc: "Memory entry text." },
    origin: { type: "string", doc: "Server-recorded save channel (owner or agent). Omitted for unknown sources." },
    kind: {
      type: "string",
      doc: "Owner-selected use of a personal memory (general, profile, project or article), or the kind of a city memory (preference, rule or fact).",
    },
    sourceRef: { type: "string", doc: "Where the memory came from: a job, a record, or the person who wrote it." },
    confirmedBy: { type: "string", doc: "DID of the coordinator who confirmed a city memory. Absent until confirmed." },
    version: { type: "integer", doc: "Optimistic version, starting at 1. Pass it back as expectedVersion to change the entry." },
    tainted: { type: "boolean", doc: "Deprecated: always false. Restricted reader data never enters memory." },
    updatedAt: { type: "integer", doc: "Last update timestamp in epoch milliseconds." },
  },
} as const satisfies FieldShape;

const QUIET_HOURS_SHAPE = {
  type: "map",
  req: ["start", "end"],
  fields: {
    start: { type: "string", doc: "Start of the quiet hours as HH:MM in the routine's timezone." },
    end: { type: "string", doc: "End of the quiet hours as HH:MM in the routine's timezone. May be before start to cross midnight." },
  },
} as const satisfies FieldShape;

const ROUTINE_SHAPE = {
  type: "map",
  req: ["id", "bot", "owner", "role", "name", "prompt", "enabled", "triggerKind", "createdAt", "updatedAt"],
  fields: {
    id: { type: "string", doc: "Stable routine identifier." },
    bot: { type: "string", doc: "Target persistent bot identifier." },
    owner: { type: "string", doc: "Owner DID of the routine." },
    role: { type: "string", doc: "Specialist role for routine turns." },
    name: { type: "string", doc: "Human-readable routine label." },
    prompt: { type: "string", doc: "Instruction prompt executed when triggered." },
    enabled: { type: "boolean", doc: "Whether automatic routine ticks are active." },
    triggerKind: { type: "string", doc: "Trigger kind: schedule or event." },
    schedule: { type: "string", doc: "Schedule specification (once:<epochMs>, daily:HH:MM, weekdays:HH:MM, weekly:<0-6>:HH:MM)." },
    timezone: { type: "string", doc: "IANA timezone identifier (defaults to UTC)." },
    eventType: { type: "string", doc: "City record type watched by an event routine." },
    plugins: { type: "list", items: { type: "string" }, doc: "Optional granted city plugin identifiers." },
    lastRunAt: { type: "integer", doc: "Timestamp of the most recent run or precheck in epoch milliseconds." },
    lastStatus: { type: "string", doc: "Most recent execution or precheck status." },
    lastJob: { type: "string", doc: "Job identifier of the most recent execution." },
    creatorDid: { type: "string", doc: "DID of the person who created the routine. Their standing is checked before every run." },
    lastCheckStatus: { type: "string", doc: "What the most recent check found: acted, waited, or silent." },
    quietHours: QUIET_HOURS_SHAPE,
    notifyChannel: { type: "string", doc: "Where reminders go: in_app (default) or webhook." },
    createdAt: { type: "integer", doc: "Creation timestamp in epoch milliseconds." },
    updatedAt: { type: "integer", doc: "Last update timestamp in epoch milliseconds." },
  },
} as const satisfies FieldShape;

const WORK_ITEM_SHAPE = {
  type: "map",
  req: ["id", "scope", "kind", "title", "state", "version", "createdAt", "updatedAt"],
  fields: {
    id: { type: "string", doc: "Stable work item identifier." },
    scope: { type: "string", doc: "city for the shared city list, self for the caller's own." },
    kind: { type: "string", doc: "event_recap, pending_review, event_preflight, or scheduled_notice." },
    title: { type: "string", doc: "Short human-readable title." },
    about: { type: "string", doc: "JSON-encoded references the item is about (event, take, deck, job)." },
    state: { type: "string", doc: "new, doing, review, snoozed, done, or dismissed." },
    assignee: { type: "string", doc: "DID of the coordinator who claimed the item." },
    job: { type: "string", doc: "Job working on the item." },
    outputs: { type: "string", doc: "JSON-encoded drafts and results attached to the item." },
    remindAt: { type: "integer", doc: "When a snoozed item comes back, in epoch milliseconds." },
    version: { type: "integer", doc: "Optimistic version. Pass it back as expectedVersion to act on the item." },
    createdAt: { type: "integer", doc: "Creation timestamp in epoch milliseconds." },
    updatedAt: { type: "integer", doc: "Last update timestamp in epoch milliseconds." },
  },
} as const satisfies FieldShape;

const MEMORY_HIT_SHAPE = {
  type: "map",
  req: ["id", "source", "snippet", "at", "score"],
  fields: {
    id: { type: "string", doc: "Memory entry or history identifier." },
    source: { type: "string", doc: "memory for a saved memory, history for an archived conversation." },
    snippet: { type: "string", doc: "Matching text around the query." },
    at: { type: "integer", doc: "When the source was last updated, in epoch milliseconds." },
    score: { type: "integer", doc: "Relevance from 0 to 1000; higher is closer." },
  },
} as const satisfies FieldShape;

const RECONCILE_SHAPE = {
  type: "map",
  req: ["callId", "tool", "idempotencyKey"],
  fields: {
    callId: { type: "string", doc: "The write call that was executing when the host stopped." },
    tool: { type: "string", doc: "The tool of that call." },
    idempotencyKey: { type: "string", doc: "The idempotency key the write was sent with, to check whether it took effect." },
  },
} as const satisfies FieldShape;

const TRACE_SHAPE = {
  type: "map",
  req: ["usedMemoryIds", "vmAcquired", "vmUsedMs", "toolCalls", "costMicros"],
  fields: {
    usedMemoryIds: { type: "list", items: { type: "string" }, doc: "Memories injected into this job's turns." },
    vmAcquired: { type: "boolean", doc: "Whether a cloud computer was borrowed for this job." },
    vmUsedMs: { type: "integer", doc: "Active cloud computer time in milliseconds." },
    toolCalls: { type: "integer", doc: "Tool calls made so far." },
    costMicros: { type: "integer", doc: "Recorded cost in micro-dollars, model and cloud computer together." },
  },
} as const satisfies FieldShape;

const EPHEMERAL_NOTE_SHAPE = {
  type: "map",
  req: ["id", "text"],
  fields: {
    id: { type: "string", doc: "Device-side note identifier." },
    text: { type: "string", doc: "Note text, up to 2,000 characters." },
  },
} as const satisfies FieldShape;

const EPHEMERAL = {
  ephemeralProfile: {
    type: "string",
    doc: "Optional personal profile decrypted on the device, up to 2,000 characters. Used for this turn only: never stored, never put on a cloud computer.",
  },
  ephemeralNotes: {
    type: "list",
    items: EPHEMERAL_NOTE_SHAPE,
    doc: "Optional personal notes the person attached to this turn, at most 20. Used for this turn only: never stored, never put on a cloud computer.",
  },
} as const;

const ROSTER_SHAPE = {
  type: "map",
  req: ["revision", "state", "conflict"],
  fields: { revision: { type: "string" }, state: { type: "string" }, conflict: { type: "boolean" } },
} as const satisfies FieldShape;

const STUDY_SHAPE = {
  type: "map",
  req: ["revision", "state", "learned", "pending", "conflict"],
  fields: {
    revision: { type: "string" },
    state: { type: "string" },
    learned: { type: "string" },
    pending: { type: "boolean" },
    conflict: { type: "boolean" },
  },
} as const satisfies FieldShape;

const BOT_STATUS_SHAPE = {
  type: "map",
  req: ["bot", "owner", "unread", "memoryCount", "routineCount", "updatedAt"],
  fields: {
    bot: { type: "string" },
    hasStudy: { type: "boolean", doc: "The owner has private projects or learning settings for this assistant." },
    owner: { type: "string" },
    job: { type: "string" },
    state: { type: "string" },
    unread: { type: "integer" },
    memoryCount: { type: "integer" },
    routineCount: { type: "integer" },
    lastSummary: { type: "string" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

const TURN_CONTEXT = {
  articleStyles: { type: "list", items: { type: "string" }, doc: "Optional owner-selected writing styles for a personal article." },
  projectContext: { type: "string", doc: "Optional selected project summary for this request only, up to 4096 UTF-8 bytes." },
} as const;

const UI_LANG = { type: "string", doc: "Optional UI language tag for replies when no conversation language is available." } as const;

export const description = service({
  $type: "svc",
  v: 1,
  name: "agent",
  doc: "Asynchronous cloud agent that runs every job in a cloud computer, with persistent event log, approval pause, steering, and checkpoints.",
  calls: {
    start: {
      doc: "Queues a new cloud agent job under personal or city ownership and returns its job id immediately.",
      args: {
        type: "map",
        req: ["ask"],
        fields: {
          id: { type: "string", doc: "Optional client-chosen idempotency key." },
          bot: { type: "string", doc: "Optional persistent Demos bot identifier." },
          scope: { type: "string", doc: "Optional assistant: city (coordinators only, paid by the city) or self (default)." },
          itemId: { type: "string", doc: "Optional shared work item this job works on." },
          ...EPHEMERAL,
          soul: { type: "string", doc: "Optional system-layer bot persona and standing rules." },
          ...TURN_CONTEXT,
          continueBot: { type: "boolean", doc: "Continue or seed workspace and history from this bot's persistent Home Session." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller; city DID requires coordinator role)." },
          role: { type: "string", doc: "Optional specialist role: general, editor, curator, or clerk." },
          profile: {
            type: "string",
            doc: "Optional Embassy-governed AI capability profile: writing, assistant, curation, or operations.",
          },
          uses: {
            type: "list",
            items: { type: "string" },
            doc: "Optional caller-requested atomic sub-capabilities (records, blobs, vision, web, art) narrowed against the capability profile.",
          },
          egress: {
            type: "list",
            items: { type: "string" },
            doc: "Optional per-task outbound domain allowlist approved by the caller. Without it the cloud computer has no outbound internet. Private, loopback and metadata addresses stay blocked.",
          },
          ask: { type: "string", doc: "The user prompt to execute." },
          uiLang: UI_LANG,
          plugins: {
            type: "list",
            items: { type: "string" },
            doc: "Optional granted plugin names for semantic reads and action proposals.",
          },
          pluginSchemas: { type: "string", doc: "Optional JSON-encoded command schemas of granted device plugins." },
          tainted: { type: "boolean", doc: "Mark session tainted at start when device-private plugin data is attached." },
          attachments: { type: "list", items: ATTACHMENT_SHAPE, doc: "Optional input files staged into /workspace/inputs/." },
          fromJob: { type: "string", doc: "Optional source job identifier when branching from a checkpoint." },
          fromCheckpoint: { type: "integer", doc: "Optional checkpoint sequence number to restore before running." },
          slot: { type: "string", doc: "Optional AI router slot: main, fast, vision, or writing." },
          think: { type: "boolean", doc: "Enable model reasoning mode when supported." },
          maxSteps: { type: "integer", doc: "Optional step cap clamped by the host's volatile maxSteps limit." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
          bot: { type: "string" },
          owner: { type: "string" },
          role: { type: "string" },
          profile: { type: "string" },
          scope: { type: "string" },
          itemId: { type: "string" },
        },
      },
    },
    get: {
      doc: "Returns current job state, structured deliverables, checkpoints, and incremental events after `after`.",
      args: {
        type: "map",
        req: ["job"],
        fields: {
          job: { type: "string" },
          after: { type: "integer", doc: "Return only events with seq greater than this cursor." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state", "steps", "tokens", "events"],
        fields: {
          job: { type: "string" },
          projectId: { type: "string", doc: "Opaque project identifier for routing personal conversations and drafts." },
          bot: { type: "string" },
          owner: { type: "string" },
          holder: { type: "string" },
          cap: { type: "string" },
          role: { type: "string" },
          profile: { type: "string" },
          scope: { type: "string" },
          itemId: { type: "string" },
          state: {
            type: "string",
            doc: "queued, running, waiting_approval, needs_reconcile, done, stopped, or failed. needs_reconcile means a write may have taken effect before the host stopped: a person must check it.",
          },
          steps: { type: "integer" },
          tokens: { type: "integer" },
          model: { type: "string" },
          text: { type: "string" },
          draftText: { type: "string", doc: "In-progress streaming assistant text for the active step." },
          pollMs: { type: "integer", doc: "Suggested client poll interval in milliseconds." },
          tainted: { type: "boolean", doc: "Whether this session holds restricted or private reader taint." },
          stopReason: {
            type: "string",
            doc: "Reason when state is stopped (e.g. step limit reached, wall time limit reached, stopped by user).",
          },
          unread: { type: "integer", doc: "Unread background routine or handoff items for this bot." },
          error: { type: "string" },
          pending: PENDING_SHAPE,
          reconcile: RECONCILE_SHAPE,
          trace: TRACE_SHAPE,
          question: QUESTION_SHAPE,
          plan: { type: "list", items: PLAN_STEP_SHAPE },
          checkpoints: { type: "list", items: CHECKPOINT_SHAPE },
          deliverables: { type: "list", items: DELIVERABLE_SHAPE },
          events: { type: "list", items: EVENT_SHAPE },
        },
      },
    },
    approve: {
      doc: "Approves, answers, or rejects a paused tool call or owner question and resumes the job.",
      args: {
        type: "map",
        req: ["job", "callId", "allow"],
        fields: {
          job: { type: "string" },
          callId: { type: "string" },
          allow: { type: "boolean" },
          input: { type: "string", doc: "Optional JSON object overriding the tool arguments or answering a question." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
        },
      },
    },
    say: {
      doc: "Injects a mid-run steering message or starts a follow-up turn on a finished job.",
      args: {
        type: "map",
        req: ["job", "text"],
        fields: {
          job: { type: "string" },
          text: { type: "string" },
          mode: {
            type: "string",
            doc: "Optional: steer reaches the running turn between steps; followup waits until the turn ends. Defaults to steer while running.",
          },
          ...EPHEMERAL,
          ...TURN_CONTEXT,
          uiLang: UI_LANG,
          attachments: { type: "list", items: ATTACHMENT_SHAPE, doc: "Optional follow-up files staged into /workspace/inputs/." },
          soul: { type: "string", doc: "Optional updated system-layer bot persona." },
          pluginSchemas: { type: "string", doc: "Optional refreshed device plugin command schemas." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
        },
      },
    },
    stop: {
      doc: "Requests cancellation of an active or paused job.",
      args: {
        type: "map",
        req: ["job"],
        fields: {
          job: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
        },
      },
    },
    list: {
      doc: "Lists recent cloud agent jobs owned by the caller or by the city (for coordinators).",
      args: {
        type: "map",
        fields: {
          owner: { type: "string", doc: "Optional owner DID filter (defaults to caller)." },
          bot: { type: "string", doc: "Optional Demos bot identifier filter." },
          limit: { type: "integer", doc: "Maximum number of jobs to return (1 to 100)." },
        },
      },
      ret: {
        type: "map",
        req: ["jobs"],
        fields: {
          jobs: { type: "list", items: SUMMARY_SHAPE },
        },
      },
    },
    checkpoints: {
      doc: "Lists saved workspace and session checkpoints for a job.",
      args: {
        type: "map",
        req: ["job"],
        fields: {
          job: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["job", "checkpoints"],
        fields: {
          job: { type: "string" },
          checkpoints: { type: "list", items: CHECKPOINT_SHAPE },
        },
      },
    },
    restore: {
      doc: "Restores a job from a saved checkpoint archive and optionally queues a follow-up instruction.",
      args: {
        type: "map",
        req: ["job", "seq"],
        fields: {
          job: { type: "string" },
          seq: { type: "integer" },
          ask: { type: "string", doc: "Optional new instruction to execute immediately after restoring." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state", "restoredSeq"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
          restoredSeq: { type: "integer" },
        },
      },
    },
    "bot-home": {
      doc: "Returns persistent Home Session state, unread count, memory and routine counts, and workspace status for a bot.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string", doc: "Persistent bot identifier." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller; city DID requires coordinator role)." },
          markRead: { type: "boolean", doc: "Reset unread count to zero when opening Home Chat." },
        },
      },
      ret: {
        type: "map",
        req: ["bot", "owner", "unread", "memoryCount", "routineCount"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
          job: { type: "string" },
          state: { type: "string" },
          unread: { type: "integer" },
          memoryCount: { type: "integer" },
          routineCount: { type: "integer" },
          workspaceSeq: { type: "integer" },
          workspaceBytes: { type: "integer" },
          updatedAt: { type: "integer" },
        },
      },
    },
    "bots-status": {
      doc: "Lists status summaries for all persistent bots owned by the caller or city.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string", doc: "Optional owner DID filter (defaults to caller)." },
        },
      },
      ret: {
        type: "map",
        req: ["bots"],
        fields: {
          bots: { type: "list", items: BOT_STATUS_SHAPE },
        },
      },
    },
    "roster-read": {
      doc: "Read the signed-in coordinator's private assistant profiles, groups and main assistant.",
      args: { type: "map", fields: {} },
      ret: ROSTER_SHAPE,
    },
    "roster-save": {
      doc: "Save personal assistant profiles and preferences without device permissions at a known revision.",
      args: {
        type: "map",
        req: ["base", "state"],
        fields: {
          base: { type: "string", doc: "Last revision this owner read. Empty for a new roster." },
          state: { type: "string", doc: "Validated private assistant profiles, groups and main assistant as JSON." },
        },
      },
      ret: ROSTER_SHAPE,
    },
    "study-read": {
      doc: "Read the signed-in owner's private projects and writing preferences for one personal assistant.",
      args: { type: "map", req: ["bot"], fields: { bot: { type: "string" } } },
      ret: STUDY_SHAPE,
    },
    "study-save": {
      doc: "Save private projects and writing signals at a known revision. Draft bodies are never accepted.",
      args: {
        type: "map",
        req: ["bot", "base", "state"],
        fields: {
          bot: { type: "string" },
          base: { type: "string", doc: "Last revision read by this owner. Empty for a new assistant." },
          state: { type: "string", doc: "Validated projects, writing choices and fixed style signals as JSON." },
        },
      },
      ret: STUDY_SHAPE,
    },
    "memory-list": {
      doc: "Lists transparent persistent memories for a bot.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string", doc: "Persistent bot identifier." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller)." },
        },
      },
      ret: {
        type: "map",
        req: ["memories"],
        fields: {
          memories: { type: "list", items: MEMORY_SHAPE },
        },
      },
    },
    "memory-save": {
      doc: "Creates or updates a transparent persistent memory entry for a bot.",
      args: {
        type: "map",
        req: ["bot", "text"],
        fields: {
          bot: { type: "string", doc: "Persistent bot identifier." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller)." },
          id: { type: "string", doc: "Optional existing memory identifier to update." },
          topic: { type: "string", doc: "Optional memory topic label." },
          text: { type: "string", doc: "Memory fact or standing preference." },
          kind: {
            type: "string",
            doc: "Optional use (general, profile, project or article), or for the city assistant preference, rule or fact. Only the owner can select a special use.",
          },
          expectedVersion: { type: "integer", doc: "Optional version last read; the save fails with conflict when the entry has changed." },
          confirmed: { type: "boolean", doc: "A coordinator confirms a city rule or preference so it takes effect." },
        },
      },
      ret: {
        type: "map",
        req: ["memory"],
        fields: {
          memory: MEMORY_SHAPE,
        },
      },
      errs: {
        conflict: "The memory changed since it was read. Read it again.",
        "budget-exceeded": "The city's hot memory would pass 3,000 characters. List the memories, then replace or remove some first.",
      },
    },
    "memory-delete": {
      doc: "Deletes a persistent memory entry from a bot.",
      args: {
        type: "map",
        req: ["bot", "id"],
        fields: {
          bot: { type: "string", doc: "Persistent bot identifier." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller)." },
          id: { type: "string", doc: "Memory entry identifier to remove." },
          expectedVersion: {
            type: "integer",
            doc: "Optional version last read; the delete fails with conflict when the entry has changed.",
          },
        },
      },
      ret: {
        type: "map",
        req: ["deleted"],
        fields: {
          deleted: { type: "boolean" },
        },
      },
      errs: { conflict: "The memory changed since it was read. Read it again." },
    },
    "memory-search": {
      doc: "Searches the city's saved memories and archived conversations by keyword, at no model cost.",
      args: {
        type: "map",
        req: ["scope", "query"],
        fields: {
          scope: { type: "string", doc: "city: coordinators only." },
          query: { type: "string", doc: "Words to find, Chinese or English. Two characters or more work best." },
          limit: { type: "integer", doc: "Most hits to return, 1 to 100 (default 10)." },
        },
      },
      ret: {
        type: "map",
        req: ["hits"],
        fields: {
          hits: { type: "list", items: MEMORY_HIT_SHAPE },
        },
      },
    },
    "item-list": {
      doc: "Lists shared city work items or the caller's own, newest first.",
      args: {
        type: "map",
        req: ["scope"],
        fields: {
          scope: { type: "string", doc: "city (coordinators only) or self." },
          states: {
            type: "list",
            items: { type: "string" },
            doc: "Optional states to keep: new, doing, review, snoozed, done, dismissed.",
          },
          limit: { type: "integer", doc: "Most items to return, 1 to 100 (default 20)." },
        },
      },
      ret: {
        type: "map",
        req: ["items"],
        fields: {
          items: { type: "list", items: WORK_ITEM_SHAPE },
        },
      },
    },
    "item-action": {
      doc: "Claims, snoozes, dismisses or reopens a work item at a known version, so two coordinators never both take it.",
      args: {
        type: "map",
        req: ["id", "action", "expectedVersion"],
        fields: {
          id: { type: "string" },
          action: { type: "string", doc: "claim, snooze, dismiss, or reopen." },
          remindAt: { type: "integer", doc: "When a snoozed item comes back, in epoch milliseconds. Required to snooze." },
          expectedVersion: { type: "integer", doc: "The version last read." },
        },
      },
      ret: {
        type: "map",
        req: ["item"],
        fields: {
          item: WORK_ITEM_SHAPE,
        },
      },
      errs: { conflict: "Someone else changed the item first. Read it again." },
    },
    "routine-list": {
      doc: "Lists scheduled and record-triggered routines for an owner or specific bot.",
      args: {
        type: "map",
        fields: {
          bot: { type: "string", doc: "Optional persistent bot identifier filter." },
          owner: { type: "string", doc: "Optional owner DID filter (defaults to caller)." },
        },
      },
      ret: {
        type: "map",
        req: ["routines"],
        fields: {
          routines: { type: "list", items: ROUTINE_SHAPE },
        },
      },
    },
    "routine-save": {
      doc: "Creates or updates a scheduled or record-triggered bot routine.",
      args: {
        type: "map",
        req: ["bot", "name", "prompt"],
        fields: {
          id: { type: "string", doc: "Optional existing routine identifier to update." },
          bot: { type: "string", doc: "Target persistent bot identifier." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller)." },
          role: { type: "string", doc: "Optional specialist role: general, editor, curator, or clerk." },
          name: { type: "string", doc: "Human-readable routine label." },
          prompt: { type: "string", doc: "Instruction prompt executed when triggered." },
          enabled: { type: "boolean", doc: "Whether automatic routine ticks are active." },
          schedule: { type: "string", doc: "Optional schedule trigger specification." },
          timezone: { type: "string", doc: "Optional IANA timezone identifier (defaults to UTC)." },
          eventType: { type: "string", doc: "Optional city record type trigger." },
          plugins: { type: "list", items: { type: "string" }, doc: "Optional granted city plugin identifiers." },
          quietHours: QUIET_HOURS_SHAPE,
          notifyChannel: { type: "string", doc: "Optional reminder channel: in_app (default) or webhook." },
        },
      },
      ret: {
        type: "map",
        req: ["routine"],
        fields: {
          routine: ROUTINE_SHAPE,
        },
      },
    },
    "routine-delete": {
      doc: "Deletes a saved bot routine.",
      args: {
        type: "map",
        req: ["id"],
        fields: {
          id: { type: "string", doc: "Routine identifier to delete." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller)." },
        },
      },
      ret: {
        type: "map",
        req: ["deleted"],
        fields: {
          deleted: { type: "boolean" },
        },
      },
    },
    "routine-run": {
      doc: "Executes an immediate run of a saved bot routine on the bot's Home Session.",
      args: {
        type: "map",
        req: ["id"],
        fields: {
          id: { type: "string", doc: "Routine identifier to trigger." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller)." },
        },
      },
      ret: {
        type: "map",
        req: ["state"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
          skipped: { type: "boolean" },
          reason: { type: "string" },
        },
      },
    },
    handoff: {
      doc: "Hands off context, reader taint, and optional workspace archive to another bot owned by the same principal.",
      args: {
        type: "map",
        req: ["fromBot", "toBot", "summary", "ask"],
        fields: {
          fromJob: { type: "string", doc: "Optional source job identifier." },
          fromBot: { type: "string", doc: "Source persistent bot identifier." },
          toBot: { type: "string", doc: "Destination persistent bot identifier." },
          owner: { type: "string", doc: "Optional owner DID (must match source job owner)." },
          toRole: { type: "string", doc: "Optional specialist role for destination bot." },
          summary: { type: "string", doc: "Concise handoff summary from source bot." },
          ask: { type: "string", doc: "Task instruction for destination bot." },
          uiLang: UI_LANG,
          includeWorkspace: { type: "boolean", doc: "Import source bot workspace archive into destination bot." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state", "toBot"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
          toBot: { type: "string" },
        },
      },
    },
    "pass-grant": {
      doc: "Signs a city-issued cap/grant pass for a city assistant's independent did:key.",
      args: {
        type: "map",
        req: ["bot", "can"],
        fields: {
          bot: { type: "string", doc: "City bot identifier." },
          can: { type: "list", items: { type: "string" }, doc: "Allowed service call scopes (<service>/<call> or <service>/*)." },
          ttlSeconds: { type: "integer", doc: "Optional time-to-live in seconds from now." },
          end: { type: "integer", doc: "Optional expiry timestamp in epoch milliseconds." },
          key: { type: "string", doc: "Optional cap/grant record key override." },
        },
      },
      ret: {
        type: "map",
        req: ["pass"],
        fields: {
          pass: CITY_PASS_SHAPE,
        },
      },
    },
    "pass-list": {
      doc: "Lists city-signed cap/grant passes with live validity status.",
      args: {
        type: "map",
        fields: {
          bot: { type: "string", doc: "Optional city bot identifier filter." },
        },
      },
      ret: {
        type: "map",
        req: ["passes"],
        fields: {
          passes: { type: "list", items: CITY_PASS_SHAPE },
        },
      },
    },
    "pass-revoke": {
      doc: "Revokes a city assistant's cap/grant pass by signing a tombstone record.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string", doc: "City bot identifier whose pass should be revoked." },
        },
      },
      ret: {
        type: "map",
        req: ["revoked"],
        fields: {
          revoked: { type: "boolean" },
          cid: { type: "string" },
        },
      },
    },
    "publish-notice": {
      doc: "Publishes a city-signed notice/post record when authorized by a city cap/grant pass or coordinator.",
      args: {
        type: "map",
        req: ["text"],
        fields: {
          title: { type: "string", doc: "Optional notice title (max 80 chars)." },
          text: { type: "string", doc: "Notice body text (max 4000 chars)." },
          pinned: { type: "boolean", doc: "Optional pin flag." },
          key: { type: "string", doc: "Optional record key." },
          bot: { type: "string", doc: "Optional originating bot id." },
          job: { type: "string", doc: "Optional originating job id." },
        },
      },
      ret: {
        type: "map",
        req: ["key", "cid", "type"],
        fields: {
          key: { type: "string" },
          cid: { type: "string" },
          type: { type: "string" },
        },
      },
    },
    "publish-archive": {
      doc: "Publishes a city-signed arc/item record when authorized by a city cap/grant pass or coordinator.",
      args: {
        type: "map",
        req: ["title"],
        fields: {
          title: { type: "string", doc: "Archive item title (max 120 chars)." },
          kind: { type: "string", doc: "Choose text (default), transcript, questions, or link." },
          text: { type: "string", doc: "Required for text, transcripts, and sign-up questions. Up to 300,000 UTF-16 code units." },
          url: { type: "string", doc: "Optional URL (max 2000 chars)." },
          about: { type: "string", doc: "Optional summary (max 1000 chars)." },
          desc: { type: "string", doc: "Optional short description (max 400 chars)." },
          tags: { type: "list", items: { type: "string" }, doc: "Optional tag list." },
          key: { type: "string", doc: "Optional record key." },
          bot: { type: "string", doc: "Optional originating bot id." },
          job: { type: "string", doc: "Optional originating job id." },
        },
      },
      ret: {
        type: "map",
        req: ["key", "cid", "type"],
        fields: {
          key: { type: "string" },
          cid: { type: "string" },
          type: { type: "string" },
        },
      },
    },
    state: STATE_CALL,
    key: KEY_CALL,
  },
});

/** An input that fits its call's shape but not the agent's closed words or limits: where, and why. */
export interface AgentInputProblem {
  readonly at: string;
  readonly text: string;
}

/** Characters as a person counts them: code points, so a CJK character or an emoji is one. */
export function memoryChars(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

type Check = (args: { readonly [name: string]: Value | undefined }) => AgentInputProblem | undefined;

const oneOf = (words: readonly string[], value: Value | undefined, at: string): AgentInputProblem | undefined =>
  value === undefined || (typeof value === "string" && words.includes(value))
    ? undefined
    : { at, text: `${at} must be one of ${words.join(", ")}` };

const inRange = (value: Value | undefined, at: string, min: number, max: number): AgentInputProblem | undefined => {
  if (value === undefined) return undefined;
  const n = typeof value === "bigint" ? Number(value) : value;
  return typeof n === "number" && n >= min && n <= max ? undefined : { at, text: `${at} must be from ${min} to ${max}` };
};

const longest = (value: Value | undefined, at: string, max: number): AgentInputProblem | undefined =>
  typeof value === "string" && memoryChars(value) > max ? { at, text: `${at} must be at most ${max} characters` } : undefined;

const first = (...problems: (AgentInputProblem | undefined)[]): AgentInputProblem | undefined => problems.find((p) => p !== undefined);

const ephemeral: Check = (args) => {
  const notes = Array.isArray(args.ephemeralNotes) ? args.ephemeralNotes : [];
  if (notes.length > EPHEMERAL_NOTES_MAX)
    return { at: "input.ephemeralNotes", text: `input.ephemeralNotes must hold at most ${EPHEMERAL_NOTES_MAX} notes` };
  return first(
    longest(args.ephemeralProfile, "input.ephemeralProfile", EPHEMERAL_PROFILE_MAX_CHARS),
    ...notes.map((note, i) =>
      longest((note as { readonly text?: Value }).text, `input.ephemeralNotes[${i}].text`, EPHEMERAL_NOTE_MAX_CHARS),
    ),
  );
};

const version = (value: Value | undefined, at: string) => inRange(value, at, 1, Number.MAX_SAFE_INTEGER);

const CHECKS: { readonly [call: string]: Check } = {
  start: (args) => first(oneOf(AGENT_SCOPES, args.scope, "input.scope"), ephemeral(args)),
  say: (args) => first(oneOf(AGENT_SAY_MODES, args.mode, "input.mode"), ephemeral(args)),
  "memory-save": (args) =>
    first(
      oneOf(MEMORY_KINDS, args.kind, "input.kind"),
      version(args.expectedVersion, "input.expectedVersion"),
      CITY_MEMORY_KINDS.some((kind) => kind === args.kind) ? longest(args.text, "input.text", MEMORY_ENTRY_MAX_CHARS) : undefined,
    ),
  "memory-delete": (args) => version(args.expectedVersion, "input.expectedVersion"),
  "memory-search": (args) =>
    first(
      oneOf(["city"], args.scope, "input.scope"),
      typeof args.query === "string" && args.query.trim() === "" ? { at: "input.query", text: "input.query is empty" } : undefined,
      inRange(args.limit, "input.limit", 1, AGENT_LIST_MAX),
    ),
  "item-list": (args) =>
    first(
      oneOf(AGENT_SCOPES, args.scope, "input.scope"),
      ...(Array.isArray(args.states) ? args.states.map((state, i) => oneOf(WORK_ITEM_STATES, state, `input.states[${i}]`)) : []),
      inRange(args.limit, "input.limit", 1, AGENT_LIST_MAX),
    ),
  "item-action": (args) =>
    first(
      oneOf(WORK_ITEM_ACTIONS, args.action, "input.action"),
      version(args.expectedVersion, "input.expectedVersion"),
      args.action === "snooze" && args.remindAt === undefined
        ? { at: "input.remindAt", text: "input.remindAt is needed to snooze" }
        : undefined,
      inRange(args.remindAt, "input.remindAt", 0, Number.MAX_SAFE_INTEGER),
    ),
  "routine-save": (args) => {
    const quiet = args.quietHours as { readonly start?: Value; readonly end?: Value } | undefined;
    const clock = (value: Value | undefined, at: string) =>
      typeof value === "string" && !HH_MM.test(value) ? { at, text: `${at} must be HH:MM` } : undefined;
    return first(
      oneOf(NOTIFY_CHANNELS, args.notifyChannel, "input.notifyChannel"),
      clock(quiet?.start, "input.quietHours.start"),
      clock(quiet?.end, "input.quietHours.end"),
    );
  },
};

/**
 * Why `input` is not one the agent's `call` accepts, or undefined: first its shape, as the host checks it, then the
 * closed words and limits the shape cannot say. Callers and the service use the same check.
 */
export function agentInputProblem(call: string, input: Value): AgentInputProblem | undefined {
  if (!(call in description.calls)) return { at: "call", text: `no call ${call}` };
  const shape = valueProblem(argsOf(description, call), input);
  if (shape) return { at: shape.split(" ")[0] ?? "input", text: shape };
  const check = CHECKS[call];
  return check ? check(input as { readonly [name: string]: Value | undefined }) : undefined;
}
