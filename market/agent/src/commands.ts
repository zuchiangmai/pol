import { type ActionOutcome, type CommandEffect, type CommandEnv, defineCommands, type Schema, s } from "@pol/app-kit";
import type { AgentSnapshot } from "./model.ts";

function cmd<A = Record<never, never>, R = never>(spec: {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly args?: Schema<A>;
  readonly ret?: Schema<unknown>;
  readonly errs?: Readonly<Record<string, string>>;
  readonly nextStep?: string;
  readonly run: (args: NoInfer<A>, env?: CommandEnv) => Promise<ActionOutcome<R>>;
}) {
  return spec;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> }
    ? [A] extends [never]
      ? Record<never, never>
      : A
    : Record<never, never>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...a: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

interface AgentCommandOps {
  snapshot(): AgentSnapshot;
  refresh(): Promise<void>;
  open(jobId: string): Promise<void>;
  start(ask: string, options?: { readonly sandbox?: boolean }): Promise<string | undefined>;
  approve(callId: string, allow: boolean, input?: string): Promise<void>;
  say(text: string): Promise<void>;
  stop(): Promise<void>;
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

function paginateJobs<T extends { readonly job: string }>(
  all: readonly T[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  let start = 0;
  if (trimmed !== "") {
    const matched = all.findIndex((item) => item.job === trimmed);
    if (matched >= 0) {
      start = matched + 1;
    } else {
      const match = /^(?:offset:)?(\d+)$/.exec(trimmed);
      start = match ? Math.min(all.length, Number.parseInt(match[1] ?? "0", 10)) : all.length;
    }
  }
  if (limit === undefined && trimmed === "") {
    return { items: all };
  }
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : all.length;
  const page = cap === 0 ? [] : all.slice(start, start + cap);
  if (cap === 0 || start + page.length >= all.length) {
    return { items: page };
  }
  const lastJob = page.at(-1)?.job ?? "";
  return { items: page, nextCursor: lastJob !== "" ? lastJob : String(start + page.length) };
}

export function agentCommands(ops: AgentCommandOps) {
  const defs = {
    status: cmd({
      doc: "Return local assistant mode, job count, and active task summary offline.",
      effect: "read",
      ret: s.object({
        mode: s.oneOf("agent", "ai", "none"),
        busy: s.boolean(),
        totalJobs: s.int(),
        activeJob: s.optional(s.string()),
        activeState: s.optional(s.string()),
        error: s.optional(s.string()),
      }),
      async run() {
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
    }),
    list: cmd({
      doc: "List locally cached and synced assistant jobs.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of newest jobs to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        jobs: s.array(jobItemSchema),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        const all = ops.snapshot().jobs;
        const page = paginateJobs(all, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            total: all.length,
            jobs: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    open: cmd({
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
      async run(args) {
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
    }),
    start: cmd({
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
      async run(args) {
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
    }),
    approve: cmd({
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
      async run(args) {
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
    }),
    say: cmd({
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
      async run(args) {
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
    }),
    stop: cmd({
      doc: "Stop the currently active Cloud Agent job.",
      effect: "write",
      ret: s.object({
        stopped: s.boolean(),
        job: s.optional(s.string()),
        state: s.optional(s.string()),
      }),
      errs: {
        not_found: "No active assistant job to stop.",
        offline: "Cloud Agent service is not connected.",
      },
      async run() {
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
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type AgentCommands = ReturnType<typeof agentCommands>;
