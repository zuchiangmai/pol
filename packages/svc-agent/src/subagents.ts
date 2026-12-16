import { createHash } from "node:crypto";
import type { AgentJobState } from "@pol/contract/svc/agent";
import { type AiBilling, asObject } from "@pol/svc-kit";
import type { AgentDb } from "./agent-db.ts";
import type { ToolCall, ToolDefinition, ToolInvocation, ToolInvokeOptions, ToolPolicyBridge, TurnAuthCtx } from "./modules.ts";
import type { AgentChatAnswer, AgentChatRequest } from "./pi-models.ts";
import { MODEL_SUMMARY_CHARS } from "./tools-policy.ts";

const SUBAGENTS_TOOL = "subagents";
const MAX_BRIEFS = 3;
const BRIEF_CHARS = 4_000;
const CHILD_TEXT_CHARS = 1_800;
const OPEN: readonly AgentJobState[] = ["queued", "running", "waiting_approval", "needs_reconcile"];

const CHILD_SYSTEM =
  "You are a helper working on one brief for the Pol community assistant. You have no tools and no memory. Work only from the brief and answer in plain text, under 250 words. Say so plainly when the brief does not give you enough to go on.";

const SUBAGENTS_DEFINITION: ToolDefinition = {
  name: SUBAGENTS_TOOL,
  description: [
    "Hand one to three self-contained briefs to helpers that think without tools, then read their answers.",
    "mode parallel runs the briefs side by side; chain runs them in order and gives each the previous answer.",
    "Put every fact a helper needs into its brief: helpers cannot read records, memory or this conversation.",
    "mode recover with a batch id returns the answers a batch finished before an interruption, without running anything again.",
  ].join("\n"),
  effect: "read",
  inputSchema: {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["parallel", "chain", "recover"] },
      briefs: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_BRIEFS },
      batch: { type: "string", description: "The batch id, for recover." },
    },
    required: ["mode"],
    additionalProperties: false,
  },
};

interface SubagentOptions {
  readonly db: AgentDb;
  readonly enabled: () => boolean;
  readonly chat: (req: AgentChatRequest, billing: AiBilling | undefined) => Promise<AgentChatAnswer>;
  readonly billing: (payer: string, task: string, step: string) => AiBilling | undefined;
  readonly admit?: (payer: string) => void;
  readonly stepTokens: () => number;
  readonly now: () => number;
}

type ChildRow = ReturnType<AgentDb["childJobs"]>[number];

interface ChildResult {
  readonly id: string;
  readonly index: number;
  readonly state: AgentJobState | "aborted";
  readonly text?: string;
}

function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max).join("")}…`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export function subagentBatchId(parentJobId: string, callId: string): string {
  return `bat_${createHash("sha256").update(`${parentJobId}\n${callId}`).digest("hex").slice(0, 16)}`;
}

export class SubagentTools implements ToolPolicyBridge {
  private readonly inner: ToolPolicyBridge;
  private readonly opts: SubagentOptions;

  constructor(inner: ToolPolicyBridge, opts: SubagentOptions) {
    this.inner = inner;
    this.opts = opts;
  }

  async listAvailableTools(ctx: TurnAuthCtx): Promise<readonly ToolDefinition[]> {
    const base = await this.inner.listAvailableTools(ctx);
    return this.opts.enabled() ? [...base, SUBAGENTS_DEFINITION] : base;
  }

  async invoke(ctx: TurnAuthCtx, call: ToolCall, opts: ToolInvokeOptions = {}): Promise<ToolInvocation> {
    if (call.name !== SUBAGENTS_TOOL) return this.inner.invoke(ctx, call, opts);
    if (!this.opts.enabled()) return { kind: "denied", reason: `There is no tool named ${SUBAGENTS_TOOL} that you can use here.` };
    const input = asObject(call.input);
    const mode = input?.mode;
    if (mode === "recover") {
      const batch = typeof input?.batch === "string" ? input.batch : "";
      const children = batch ? this.opts.db.childJobs(ctx.jobId, batch) : [];
      if (children.length === 0) return { kind: "denied", reason: "This job has no batch with that id." };
      return this.report(batch, "recover", this.recover(children));
    }
    if (mode !== "parallel" && mode !== "chain") return { kind: "denied", reason: "mode must be parallel, chain or recover." };
    const briefs = Array.isArray(input?.briefs) ? input.briefs : [];
    if (briefs.length < 1 || briefs.length > MAX_BRIEFS || briefs.some((brief) => typeof brief !== "string" || !brief.trim())) {
      return { kind: "denied", reason: `Give between 1 and ${MAX_BRIEFS} non-empty briefs.` };
    }
    if (briefs.some((brief) => String(brief).length > BRIEF_CHARS)) {
      return { kind: "denied", reason: `Keep each brief under ${BRIEF_CHARS} characters.` };
    }
    const parent = this.opts.db.getJob(ctx.jobId);
    if (!parent) return { kind: "denied", reason: "The job that asked for helpers is gone." };
    const batch = subagentBatchId(ctx.jobId, call.callId);
    const existing = this.opts.db.childJobs(ctx.jobId, batch);
    if (existing.length > 0) return this.report(batch, mode, this.recover(existing));
    const children = briefs.map((_, index) =>
      this.opts.db.createJob({
        id: `${batch}-${index + 1}`,
        parentJobId: parent.id,
        batchId: batch,
        city: parent.city,
        ownerDid: parent.ownerDid,
        askerDid: parent.askerDid,
        payerDid: parent.payerDid,
        scope: parent.scope,
        botId: parent.botId,
      }),
    );
    const signal = opts.signal ?? new AbortController().signal;
    const results: ChildResult[] = [];
    if (mode === "parallel") {
      results.push(...(await Promise.all(children.map((child, index) => this.runChild(child, index, String(briefs[index]), signal)))));
    } else {
      let previous: string | undefined;
      for (const [index, child] of children.entries()) {
        const brief =
          previous === undefined ? String(briefs[index]) : `${String(briefs[index])}\n\nThe previous helper answered:\n${previous}`;
        const result = await this.runChild(child, index, brief, signal);
        results.push(result);
        if (result.state !== "done") {
          for (const [rest, later] of children.slice(index + 1).entries()) results.push(this.abort(later, index + 1 + rest));
          break;
        }
        previous = result.text;
      }
    }
    return this.report(batch, mode, results);
  }

  private async runChild(child: ChildRow, index: number, brief: string, signal: AbortSignal): Promise<ChildResult> {
    const db = this.opts.db;
    if (signal.aborted) return this.abort(child, index);
    if (!db.moveJob(child.id, ["queued"], "running").ok) return this.abort(child, index);
    db.appendEvent(child.id, "user", JSON.stringify({ text: brief, asker: child.askerDid }));
    const startedAt = this.opts.now();
    try {
      this.opts.admit?.(child.payerDid);
      const parentJob = child.parentJobId ?? child.id;
      const answer = await untilAborted(
        this.opts.chat(
          {
            messages: [
              { role: "system", content: CHILD_SYSTEM },
              { role: "user", content: brief },
            ],
            slot: "main",
            maxTokens: this.opts.stepTokens(),
            think: false,
            user: child.payerDid,
            signal,
          },
          this.opts.billing(child.payerDid, parentJob, `sub-${child.id}`),
        ),
        signal,
      );
      if (signal.aborted) return this.abort(child, index);
      const text = answer.text.trim();
      db.appendEvent(child.id, "assistant", JSON.stringify({ text }));
      db.appendEvent(
        child.id,
        "step",
        JSON.stringify({ step: 1, model: answer.model, ms: this.opts.now() - startedAt, tokens: answer.tokens, vmAcquired: false }),
      );
      if (!db.moveJob(child.id, ["running"], "done").ok) return this.abort(child, index);
      db.appendEvent(child.id, "done", JSON.stringify({ text }));
      return { id: child.id, index, state: "done", text };
    } catch (err) {
      if (signal.aborted) return this.abort(child, index);
      if (db.moveJob(child.id, ["running"], "failed").ok) db.appendEvent(child.id, "error", JSON.stringify({ message: errorText(err) }));
      return { id: child.id, index, state: "failed", text: errorText(err) };
    }
  }

  private abort(child: ChildRow, index: number): ChildResult {
    if (this.opts.db.moveJob(child.id, OPEN, "stopped").ok) {
      this.opts.db.appendEvent(child.id, "stopped", JSON.stringify({ reason: "aborted" }));
    }
    return { id: child.id, index, state: "aborted" };
  }

  private recover(children: readonly ChildRow[]): ChildResult[] {
    return children.map((child, index) => {
      if (child.state === "done") return { id: child.id, index, state: "done", text: this.doneText(child.id) };
      if (child.state === "failed") return { id: child.id, index, state: "failed" };
      return this.abort(child, index);
    });
  }

  private doneText(jobId: string): string {
    const done = this.opts.db.eventsAfter(jobId).findLast((ev) => ev.kind === "done");
    const text = done ? asObject(JSON.parse(done.payloadJson))?.text : undefined;
    return typeof text === "string" ? text : "";
  }

  private report(batch: string, mode: string, results: readonly ChildResult[]): ToolInvocation {
    const lines = results.map((result) => {
      const head = `[${result.index + 1}] ${result.state}`;
      if (result.state === "done") return `${head}\n${clip(result.text ?? "", CHILD_TEXT_CHARS)}`;
      if (result.state === "aborted") return `${head}: interrupted before it finished; nothing was billed again.`;
      return result.text ? `${head}: ${clip(result.text, 200)}` : head;
    });
    return {
      kind: "ok",
      uiPayload: {
        batch,
        mode,
        children: results.map((result) => ({ id: result.id, state: result.state, ...(result.text ? { text: result.text } : {}) })),
      },
      modelSummary: clip(`Batch ${batch} (${mode}):\n${lines.join("\n\n")}`, MODEL_SUMMARY_CHARS),
    };
  }
}
