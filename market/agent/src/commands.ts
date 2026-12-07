import { type ActionOutcome, defineCommands, s } from "@pol/app-kit";
import type { AgentJobItem, AgentMode, AgentSnapshot } from "./model.ts";

interface AgentStatusOutput {
  readonly mode: AgentMode;
  readonly busy: boolean;
  readonly totalJobs: number;
  readonly activeJob?: string;
  readonly activeState?: string;
  readonly error?: string;
}

interface AgentListOutput {
  readonly total: number;
  readonly jobs: readonly AgentJobItem[];
}

interface AgentOpenOutput {
  readonly job: string;
  readonly state: string;
  readonly steps: number;
  readonly tokens: number;
  readonly model?: string;
  readonly text?: string;
  readonly error?: string;
  readonly pendingTool?: string;
  readonly eventCount: number;
}

interface AgentStartOutput {
  readonly job: string;
  readonly mode: AgentMode;
}

interface AgentApproveOutput {
  readonly job: string;
  readonly callId: string;
  readonly allow: boolean;
}

interface AgentSayOutput {
  readonly sent: boolean;
  readonly job?: string;
}

interface AgentStopOutput {
  readonly stopped: boolean;
  readonly job?: string;
  readonly state?: string;
}

interface AgentCommandOps {
  snapshot(): AgentSnapshot;
  refresh(): Promise<void>;
  open(jobId: string): Promise<void>;
  start(ask: string, options?: { readonly sandbox?: boolean }): Promise<string | undefined>;
  approve(callId: string, allow: boolean, input?: string): Promise<void>;
  say(text: string): Promise<void>;
  stop(): Promise<void>;
}

interface AgentCommandArgs {
  readonly status: Readonly<Record<string, never>>;
  readonly list: {
    readonly limit?: number;
  };
  readonly open: {
    readonly job: string;
  };
  readonly start: {
    readonly ask: string;
    readonly sandbox?: boolean;
  };
  readonly approve: {
    readonly callId: string;
    readonly allow: boolean;
    readonly input?: string;
  };
  readonly say: {
    readonly text: string;
  };
  readonly stop: Readonly<Record<string, never>>;
}

interface AgentCommandRet {
  readonly status: AgentStatusOutput;
  readonly list: AgentListOutput;
  readonly open: AgentOpenOutput;
  readonly start: AgentStartOutput;
  readonly approve: AgentApproveOutput;
  readonly say: AgentSayOutput;
  readonly stop: AgentStopOutput;
}

const jobItemSchema = s.object({
  job: s.doc(s.string(), "Job identifier"),
  state: s.doc(s.string(), "Current job state"),
  ask: s.doc(s.string(), "Initial prompt text"),
  steps: s.doc(s.int(), "Completed step count"),
  tokens: s.doc(s.int(), "Total tokens consumed"),
  model: s.optional(s.doc(s.string(), "Model identifier")),
  createdAt: s.doc(s.int(), "Creation timestamp in milliseconds"),
  updatedAt: s.doc(s.int(), "Last update timestamp in milliseconds"),
});

export function agentCommands(ops: AgentCommandOps) {
  return defineCommands<AgentCommandArgs, AgentCommandRet>({
    status: {
      doc: "Return local assistant mode, job count, and active task summary offline.",
      effect: "read",
      args: s.object({}),
      ret: s.object({
        mode: s.oneOf("agent", "ai", "none"),
        busy: s.boolean(),
        totalJobs: s.int(),
        activeJob: s.optional(s.string()),
        activeState: s.optional(s.string()),
        error: s.optional(s.string()),
      }),
      async run(): Promise<ActionOutcome<AgentStatusOutput>> {
        const snap = ops.snapshot();
        return {
          ok: true,
          data: {
            mode: snap.mode,
            busy: snap.busy,
            totalJobs: snap.jobs.length,
            ...(snap.active ? { activeJob: snap.active.job, activeState: snap.active.state } : {}),
            ...(snap.error !== undefined ? { error: snap.error } : {}),
          },
        };
      },
    },
    list: {
      doc: "List locally cached and synced assistant jobs.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of newest jobs to return")),
      }),
      ret: s.object({
        total: s.int(),
        jobs: s.array(jobItemSchema),
      }),
      async run(args): Promise<ActionOutcome<AgentListOutput>> {
        const all = ops.snapshot().jobs;
        const cap = args.limit !== undefined ? Math.max(0, Math.trunc(args.limit)) : all.length;
        return {
          ok: true,
          data: {
            total: all.length,
            jobs: all.slice(0, cap),
          },
        };
      },
    },
    open: {
      doc: "Open an assistant job and load its timeline.",
      effect: "read",
      args: s.object({
        job: s.doc(s.string(), "Job identifier to open"),
      }),
      ret: s.object({
        job: s.string(),
        state: s.string(),
        steps: s.int(),
        tokens: s.int(),
        model: s.optional(s.string()),
        text: s.optional(s.string()),
        error: s.optional(s.string()),
        pendingTool: s.optional(s.string()),
        eventCount: s.int(),
      }),
      errs: {
        not_found: "No assistant job matches that identifier.",
      },
      async run(args): Promise<ActionOutcome<AgentOpenOutput>> {
        await ops.open(args.job);
        const active = ops.snapshot().active;
        if (!active || active.job !== args.job) {
          return {
            ok: false,
            error: { code: "not_found", retryable: false, messageKey: "No assistant job matches that identifier." },
          };
        }
        return {
          ok: true,
          data: {
            job: active.job,
            state: active.state,
            steps: active.steps,
            tokens: active.tokens,
            ...(active.model !== undefined ? { model: active.model } : {}),
            ...(active.text !== undefined ? { text: active.text } : {}),
            ...(active.error !== undefined ? { error: active.error } : {}),
            ...(active.pending !== undefined ? { pendingTool: active.pending.tool } : {}),
            eventCount: active.events.length,
          },
        };
      },
    },
    start: {
      doc: "Start a new assistant task using Cloud Agent or single-turn AI fallback.",
      effect: "write",
      args: s.object({
        ask: s.doc(s.string(), "Prompt describing the task"),
        sandbox: s.optional(s.doc(s.boolean(), "Enable code sandbox for this task")),
      }),
      ret: s.object({
        job: s.string(),
        mode: s.oneOf("agent", "ai", "none"),
      }),
      errs: {
        invalid: "Task prompt must not be empty.",
        offline: "No cloud agent or AI service is available.",
      },
      async run(args): Promise<ActionOutcome<AgentStartOutput>> {
        if (!args.ask.trim()) {
          return {
            ok: false,
            error: { code: "invalid", field: "ask", retryable: false, messageKey: "Task prompt must not be empty." },
          };
        }
        const job = await ops.start(args.ask, args.sandbox !== undefined ? { sandbox: args.sandbox } : undefined);
        const snap = ops.snapshot();
        if (!job) {
          return {
            ok: false,
            error: {
              code: "offline",
              retryable: true,
              messageKey: snap.error ?? "No cloud agent or AI service is available.",
            },
          };
        }
        return { ok: true, data: { job, mode: snap.mode } };
      },
    },
    approve: {
      doc: "Approve or reject a pending tool call on the active assistant job.",
      effect: "write",
      args: s.object({
        callId: s.doc(s.string(), "Pending tool call identifier"),
        allow: s.doc(s.boolean(), "Whether to approve the tool call"),
        input: s.optional(s.doc(s.string(), "Optional edited JSON tool input")),
      }),
      ret: s.object({
        job: s.string(),
        callId: s.string(),
        allow: s.boolean(),
      }),
      errs: {
        not_found: "No active assistant job to approve.",
        offline: "Cloud Agent service is not connected.",
      },
      async run(args): Promise<ActionOutcome<AgentApproveOutput>> {
        const before = ops.snapshot();
        if (before.mode !== "agent") {
          return {
            ok: false,
            error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
          };
        }
        if (!before.active) {
          return {
            ok: false,
            error: { code: "not_found", retryable: false, messageKey: "No active assistant job to approve." },
          };
        }
        await ops.approve(args.callId, args.allow, args.input);
        return { ok: true, data: { job: before.active.job, callId: args.callId, allow: args.allow } };
      },
    },
    say: {
      doc: "Send a steering message to the active assistant job or start a new task.",
      effect: "write",
      args: s.object({
        text: s.doc(s.string(), "Message to send to the assistant"),
      }),
      ret: s.object({
        sent: s.boolean(),
        job: s.optional(s.string()),
      }),
      errs: {
        invalid: "Message text must not be empty.",
      },
      async run(args): Promise<ActionOutcome<AgentSayOutput>> {
        if (!args.text.trim()) {
          return {
            ok: false,
            error: { code: "invalid", field: "text", retryable: false, messageKey: "Message text must not be empty." },
          };
        }
        await ops.say(args.text);
        const active = ops.snapshot().active;
        return { ok: true, data: { sent: true, ...(active ? { job: active.job } : {}) } };
      },
    },
    stop: {
      doc: "Stop the currently active Cloud Agent job.",
      effect: "write",
      args: s.object({}),
      ret: s.object({
        stopped: s.boolean(),
        job: s.optional(s.string()),
        state: s.optional(s.string()),
      }),
      errs: {
        not_found: "No active assistant job to stop.",
        offline: "Cloud Agent service is not connected.",
      },
      async run(): Promise<ActionOutcome<AgentStopOutput>> {
        const before = ops.snapshot();
        if (before.mode !== "agent") {
          return {
            ok: false,
            error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
          };
        }
        if (!before.active) {
          return {
            ok: false,
            error: { code: "not_found", retryable: false, messageKey: "No active assistant job to stop." },
          };
        }
        await ops.stop();
        const after = ops.snapshot().active;
        return {
          ok: true,
          data: {
            stopped: true,
            job: before.active.job,
            ...(after ? { state: after.state } : {}),
          },
        };
      },
    },
  });
}

export type AgentCommands = ReturnType<typeof agentCommands>;
