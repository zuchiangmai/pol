import { type FieldShape, service } from "@pol/zu";
import { KEY_CALL, STATE_CALL } from "./keyed.ts";

/** Lifecycle states of an asynchronous cloud agent job. */
export type AgentJobState = "queued" | "running" | "waiting_approval" | "done" | "stopped" | "failed";

/** Specialist role profile identifiers for personal and community tasks. */
export type AgentRoleId = "general" | "editor" | "curator" | "clerk";

/** Deliverable artifact kinds produced by an agent run for local device sign-off. */
export type AgentDeliverableKind = "post_article" | "archive_batch" | "bulletin_notice" | "report" | "plugin_actions";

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
      doc: "Event kind: user, steer, assistant, tool_call, approval_req, approval_res, tool_result, plan, checkpoint, question, deliverable, done, stopped, or error.",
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
    bot: { type: "string" },
    owner: { type: "string" },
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

export const description = service({
  $type: "svc",
  v: 1,
  name: "agent",
  doc: "Asynchronous cloud agent with persistent event log, approval pause, steering, checkpoints, and ephemeral sandbox execution.",
  calls: {
    start: {
      doc: "Queues a new cloud agent job under personal or city ownership and returns its job id immediately.",
      args: {
        type: "map",
        req: ["ask"],
        fields: {
          id: { type: "string", doc: "Optional client-chosen idempotency key." },
          bot: { type: "string", doc: "Optional persistent Demos bot identifier." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller; city DID requires coordinator role)." },
          role: { type: "string", doc: "Optional specialist role: general, editor, curator, or clerk." },
          profile: {
            type: "string",
            doc: "Optional Embassy-governed AI capability profile: writing, assistant, curation, or operations.",
          },
          uses: {
            type: "list",
            items: { type: "string" },
            doc: "Optional caller-requested atomic sub-capabilities (records, blobs, vision, art, sandbox) narrowed against the capability profile.",
          },
          ask: { type: "string", doc: "The user prompt to execute." },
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
          sandbox: { type: "boolean", doc: "Request access to the ephemeral cloud sandbox when enabled by the host." },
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
          bot: { type: "string" },
          owner: { type: "string" },
          role: { type: "string" },
          profile: { type: "string" },
          state: { type: "string" },
          steps: { type: "integer" },
          tokens: { type: "integer" },
          model: { type: "string" },
          text: { type: "string" },
          error: { type: "string" },
          pending: PENDING_SHAPE,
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
    state: STATE_CALL,
    key: KEY_CALL,
  },
});
