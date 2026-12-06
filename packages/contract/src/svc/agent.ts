import { type FieldShape, service } from "@pol/zu";
import { KEY_CALL, STATE_CALL } from "./keyed.ts";

/** Lifecycle states of an asynchronous cloud agent job. */
export type AgentJobState = "queued" | "running" | "waiting_approval" | "done" | "stopped" | "failed";

/** Event kinds persisted in a job's append-only log. */
export type AgentEventKind =
  | "user"
  | "steer"
  | "assistant"
  | "tool_call"
  | "approval_req"
  | "approval_res"
  | "tool_result"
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
      doc: "Event kind: user, steer, assistant, tool_call, approval_req, approval_res, tool_result, done, stopped, or error.",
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

const SUMMARY_SHAPE = {
  type: "map",
  req: ["job", "state", "ask", "steps", "tokens", "createdAt", "updatedAt"],
  fields: {
    job: { type: "string" },
    state: { type: "string" },
    ask: { type: "string" },
    steps: { type: "integer" },
    tokens: { type: "integer" },
    model: { type: "string" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const description = service({
  $type: "svc",
  v: 1,
  name: "agent",
  doc: "Asynchronous cloud agent with persistent event log, approval pause, steering, and optional sandbox execution.",
  calls: {
    start: {
      doc: "Queues a new single-user cloud agent job and returns its job id immediately.",
      args: {
        type: "map",
        req: ["ask"],
        fields: {
          id: { type: "string", doc: "Optional client-chosen idempotency key." },
          ask: { type: "string", doc: "The user prompt to execute." },
          slot: { type: "string", doc: "Optional AI router slot: main, fast, or vision." },
          think: { type: "boolean", doc: "Enable model reasoning mode when supported." },
          sandbox: { type: "boolean", doc: "Request access to the sandbox_exec tool when enabled by the host." },
          maxSteps: { type: "integer", doc: "Optional step cap clamped by the host's volatile maxSteps limit." },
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
    get: {
      doc: "Returns current job state and incremental events after `after`.",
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
          state: { type: "string" },
          steps: { type: "integer" },
          tokens: { type: "integer" },
          model: { type: "string" },
          text: { type: "string" },
          error: { type: "string" },
          pending: PENDING_SHAPE,
          events: { type: "list", items: EVENT_SHAPE },
        },
      },
    },
    approve: {
      doc: "Approves or rejects a paused tool call and resumes the job.",
      args: {
        type: "map",
        req: ["job", "callId", "allow"],
        fields: {
          job: { type: "string" },
          callId: { type: "string" },
          allow: { type: "boolean" },
          input: { type: "string", doc: "Optional JSON object overriding the tool arguments when allowing." },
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
      doc: "Lists the caller's recent cloud agent jobs.",
      args: {
        type: "map",
        fields: {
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
    state: STATE_CALL,
    key: KEY_CALL,
  },
});
