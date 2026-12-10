import { createHash } from "node:crypto";
import { type Live, readLive } from "@pol/boot/config";
import type { AgentJobState } from "@pol/contract/svc/agent";
import { asArray, asFailure, asObject, type CityServiceHub, type KeyState, type Meter, SvcFailure } from "@pol/svc-kit";
import type { SandboxBackend } from "./sandbox.ts";
import type { AgentEventRow, AgentJobRow, AgentStore, PendingApproval, StoredMessage, ToolCallItem } from "./store.ts";
import { type ReaderScope, type SessionTaintTracker, TaintFlowError } from "./taint.ts";
import {
  type AgentTool,
  buildProposedDraft,
  checkToolDestinationFlow,
  type ToolRegistry,
  type ToolRunContext,
  toOpenAiTool,
} from "./tools.ts";

export interface AgentChatRequest {
  readonly messages: readonly StoredMessage[];
  readonly slot: "main" | "fast" | "vision";
  readonly maxTokens: number;
  readonly think: boolean;
  readonly tools?: readonly unknown[];
  readonly user: string;
}

export interface AgentChatAnswer {
  readonly text: string;
  readonly calls?: readonly unknown[];
  readonly model: string;
  readonly tokens: number;
  readonly cut: boolean;
}

export interface AgentCompleter {
  readonly provider: string;
  readonly model: string;
  chat(req: AgentChatRequest, key: string): Promise<AgentChatAnswer>;
}

export interface LoopLimits {
  readonly enabled: Live<boolean>;
  readonly defaultSlot: Live<string>;
  readonly running: Live<number>;
  readonly maxPerPerson: Live<number>;
  readonly maxSteps: Live<number>;
  readonly maxTokensPerJob: Live<number>;
  readonly defaultStepTokens: Live<number>;
  readonly maxMessages: Live<number>;
  readonly maxChars: Live<number>;
  readonly wallTimeMs: Live<number>;
  readonly sandboxEnabled: Live<boolean>;
}

export interface StartJobInput {
  readonly id?: string;
  readonly ask: string;
  readonly slot?: string;
  readonly think?: boolean;
  readonly sandbox?: boolean;
  readonly maxSteps?: number;
}

export interface ApproveJobInput {
  readonly job: string;
  readonly callId: string;
  readonly allow: boolean;
  readonly input?: string;
}

export interface AgentRunnerOptions {
  readonly city: string;
  readonly store: AgentStore;
  readonly tools: ToolRegistry;
  readonly limits: LoopLimits;
  readonly keys: KeyState;
  readonly completer: AgentCompleter;
  readonly hub?: CityServiceHub;
  readonly meter: Meter;
  readonly getSandbox: () => SandboxBackend | undefined;
  readonly taint?: SessionTaintTracker;
  readonly onJobClosed?: (jobId: string) => void;
  readonly now?: () => number;
}

interface ActiveRun {
  readonly asker: string;
  readonly controller: AbortController;
  readonly startedAt: number;
  readonly steers: string[];
  stopped: boolean;
  promise: Promise<void>;
}

const SYSTEM_PROMPT =
  "You are a helpful cloud assistant for a Zu city user. Use read-only tools to gather facts, propose drafts for write actions, and keep answers concise and grounded in tool observations.";

function parseSlot(raw: string | undefined): "main" | "fast" | "vision" {
  return raw === "fast" || raw === "vision" ? raw : "main";
}

function estimateTokens(messages: readonly StoredMessage[], text: string): number {
  let chars = text.length;
  for (const m of messages) chars += m.content.length;
  return Math.max(1, Math.ceil(chars / 4));
}

function parseToolCalls(rawCalls: readonly unknown[] | undefined): ToolCallItem[] {
  if (!rawCalls || rawCalls.length === 0) return [];
  const out: ToolCallItem[] = [];
  for (let i = 0; i < rawCalls.length; i++) {
    const item = asObject(rawCalls[i]);
    const fn = asObject(item?.function);
    const name = typeof fn?.name === "string" ? fn.name : "";
    if (!name) continue;
    const id = typeof item?.id === "string" && item.id.trim() !== "" ? item.id : `call_${i + 1}`;
    const rawArgs = fn?.arguments;
    const args = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {});
    out.push({ id, name, arguments: args });
  }
  return out;
}

function parseToolArgs(raw: string): Record<string, unknown> {
  if (!raw || raw.trim() === "") return {};
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("tool arguments must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function condenseMessages(messages: readonly StoredMessage[], maxMessages: number, maxChars: number): StoredMessage[] {
  const list = [...messages];
  const totalChars = (items: readonly StoredMessage[]): number => items.reduce((sum, m) => sum + m.content.length, 0);
  if (list.length <= maxMessages && totalChars(list) <= maxChars) return list;
  const head = list.slice(0, Math.min(2, list.length));
  const tail: StoredMessage[] = [];
  let budget = Math.max(2_000, maxChars - totalChars(head) - 512);
  const maxTail = Math.max(2, maxMessages - head.length - 1);
  for (let i = list.length - 1; i >= head.length && tail.length < maxTail; i--) {
    const msg = list[i];
    if (!msg) continue;
    if (tail.length > 0 && msg.content.length > budget) break;
    tail.unshift(msg);
    budget -= msg.content.length;
  }
  const omitted = list.length - head.length - tail.length;
  if (omitted <= 0) return list;
  return [...head, { role: "system", content: `[context condensed: ${omitted} earlier intermediate messages omitted]` }, ...tail];
}

function needsToolApproval(tool: AgentTool, input: Record<string, unknown>, ctx: ToolRunContext): boolean {
  if (typeof tool.needsApproval === "function") return tool.needsApproval(input, ctx);
  return tool.needsApproval === true;
}

export class AgentRunner {
  private readonly city: string;
  private readonly store: AgentStore;
  private readonly tools: ToolRegistry;
  private readonly limits: LoopLimits;
  private readonly keys: KeyState;
  private readonly completer: AgentCompleter;
  private readonly hub?: CityServiceHub;
  private readonly meter: Meter;
  private readonly getSandbox: () => SandboxBackend | undefined;
  private readonly taint: SessionTaintTracker;
  private readonly onJobClosed?: (jobId: string) => void;
  private readonly now: () => number;
  private readonly active = new Map<string, ActiveRun>();
  private disposed = false;

  constructor(opts: AgentRunnerOptions) {
    this.city = opts.city;
    this.store = opts.store;
    this.tools = opts.tools;
    this.limits = opts.limits;
    this.keys = opts.keys;
    this.completer = opts.completer;
    if (opts.hub) this.hub = opts.hub;
    this.meter = opts.meter;
    this.getSandbox = opts.getSandbox;
    this.taint = opts.taint ?? opts.tools.taint;
    this.taint.bindPersistence({
      load: (jobId) => this.store.getJobTaint(jobId),
      save: (jobId, scope) => {
        this.store.setJobTaint(jobId, scope);
      },
    });
    if (opts.onJobClosed) this.onJobClosed = opts.onJobClosed;
    this.now = opts.now ?? Date.now;
  }

  getSessionTaint(jobId: string): ReaderScope {
    return this.taint.current(jobId);
  }

  hasModelBackend(): boolean {
    const routed = this.hub !== undefined && this.hub.aiChain("main").length > 0;
    return routed || this.keys.key !== undefined;
  }

  start(asker: string, input: StartJobInput): { readonly job: string; readonly state: AgentJobState } {
    this.assertEnabled();
    const ask = input.ask.trim();
    if (!ask) throw new SvcFailure("bad", "give a non-empty prompt in ask");
    const maxChars = readLive(this.limits.maxChars);
    if (ask.length > maxChars) throw new SvcFailure("big", `ask has more than ${maxChars} characters`);
    this.meter.check(asker, 1);

    const slot = parseSlot(input.slot ?? readLive(this.limits.defaultSlot));
    const maxStepsLimit = readLive(this.limits.maxSteps);
    const maxSteps = input.maxSteps === undefined ? undefined : Math.max(1, Math.min(maxStepsLimit, Math.trunc(input.maxSteps)));

    const initialMessages: StoredMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: ask },
    ];

    const { job, created } = this.store.createJob({
      city: this.city,
      asker,
      ...(input.id !== undefined && input.id.trim() !== "" ? { clientId: input.id.trim() } : {}),
      ask,
      slot,
      think: input.think === true,
      sandboxAllowed: input.sandbox === true,
      ...(maxSteps !== undefined ? { maxSteps } : {}),
      messages: initialMessages,
      now: this.now(),
    });

    if (created) {
      try {
        this.assertCapacity(asker);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.store.updateJob(job.id, { state: "failed", error: message, updatedAt: this.now() });
        this.store.appendEvent(job.id, "error", { error: message }, this.now());
        throw err;
      }
      this.schedule(job.id, asker);
    }
    return { job: job.id, state: job.state };
  }

  get(asker: string, jobId: string, after = 0): { readonly job: AgentJobRow; readonly events: readonly AgentEventRow[] } {
    const job = this.requireOwned(asker, jobId);
    const events = this.store.eventsAfter(job.id, Math.max(0, Math.trunc(after)));
    return { job, events };
  }

  list(asker: string, limit = 20): readonly AgentJobRow[] {
    const clamped = Math.max(1, Math.min(100, Math.trunc(limit)));
    return this.store.listOwnedJobs(this.city, asker, clamped);
  }

  approve(asker: string, input: ApproveJobInput): { readonly job: string; readonly state: AgentJobState } {
    this.assertEnabled();
    const job = this.requireOwned(asker, input.job);
    if (job.state !== "waiting_approval" || !job.pending) {
      throw new SvcFailure("bad", "job is not waiting for approval");
    }
    if (job.pending.callId !== input.callId) {
      throw new SvcFailure("bad", `callId ${input.callId} does not match pending approval ${job.pending.callId}`);
    }
    let patchedInput = job.pending.input;
    if (input.allow && input.input !== undefined) {
      try {
        parseToolArgs(input.input);
      } catch (err) {
        throw new SvcFailure("bad", err instanceof Error ? err.message : "invalid override input JSON");
      }
      patchedInput = input.input;
    }
    this.assertCapacity(asker);
    this.meter.check(asker, 1);

    const decision: PendingApproval = {
      ...job.pending,
      input: patchedInput,
    };
    const now = this.now();
    this.store.appendEvent(job.id, "approval_res", { callId: decision.callId, tool: decision.tool, allow: input.allow }, now);
    this.store.updateJob(job.id, { state: "queued", pending: null, updatedAt: now });
    this.schedule(job.id, asker, { decision, allow: input.allow });
    return { job: job.id, state: "queued" };
  }

  say(asker: string, jobId: string, rawText: string): { readonly job: string; readonly state: AgentJobState } {
    const text = rawText.trim();
    if (!text) throw new SvcFailure("bad", "give non-empty text");
    const job = this.requireOwned(asker, jobId);
    if (job.state === "waiting_approval") {
      throw new SvcFailure("bad", "job is waiting for approval; approve or stop it first");
    }
    const active = this.active.get(job.id);
    const now = this.now();
    if (active && !active.stopped) {
      active.steers.push(text);
      this.store.appendEvent(job.id, "steer", { text }, now);
      return { job: job.id, state: job.state };
    }
    this.assertEnabled();
    this.assertCapacity(asker);
    this.meter.check(asker, 1);
    const nextMessages: StoredMessage[] = [...job.messages, { role: "user", content: text }];
    this.store.appendEvent(job.id, "user", { text }, now);
    this.store.updateJob(job.id, {
      state: "queued",
      text: null,
      error: null,
      messages: nextMessages,
      updatedAt: now,
    });
    this.schedule(job.id, asker);
    return { job: job.id, state: "queued" };
  }

  stop(asker: string, jobId: string): { readonly job: string; readonly state: AgentJobState } {
    const job = this.requireOwned(asker, jobId);
    const active = this.active.get(job.id);
    if (active) {
      active.stopped = true;
      active.controller.abort(new Error("stopped by user"));
    }
    this.releaseJobSession(job.id);
    if (job.state === "done" || job.state === "stopped" || job.state === "failed") {
      return { job: job.id, state: job.state };
    }
    const now = this.now();
    this.store.updateJob(job.id, { state: "stopped", pending: null, updatedAt: now });
    this.store.appendEvent(job.id, "stopped", { reason: "stopped by user" }, now);
    return { job: job.id, state: "stopped" };
  }

  async drain(): Promise<void> {
    await Promise.allSettled([...this.active.values()].map((run) => run.promise));
  }

  dispose(): void {
    this.disposed = true;
    for (const run of this.active.values()) {
      run.stopped = true;
      run.controller.abort(new Error("host shutting down"));
    }
    const sandbox = this.getSandbox();
    if (sandbox?.dispose) {
      void sandbox.dispose().catch(() => undefined);
    }
  }

  private releaseJobSession(jobId: string): void {
    this.taint.deleteSession(jobId);
    const sandbox = this.getSandbox();
    if (sandbox?.closeSession) {
      void sandbox.closeSession(jobId).catch(() => undefined);
    }
    this.onJobClosed?.(jobId);
  }

  private assertEnabled(): void {
    if (!readLive(this.limits.enabled)) throw new SvcFailure("busy", "agent service is paused by operator");
  }

  private assertCapacity(asker: string): void {
    const maxTotal = readLive(this.limits.running);
    const maxPerPerson = readLive(this.limits.maxPerPerson);
    let total = 0;
    let mine = 0;
    for (const run of this.active.values()) {
      if (run.stopped) continue;
      total++;
      if (run.asker === asker) mine++;
    }
    if (total >= maxTotal || mine >= maxPerPerson) {
      throw new SvcFailure("busy", "too many agent jobs running; wait for one to finish");
    }
  }

  private requireOwned(asker: string, jobId: string): AgentJobRow {
    const job = this.store.getOwnedJob(this.city, asker, jobId);
    if (!job) throw new SvcFailure("none", `no agent job ${jobId}`);
    return job;
  }

  private schedule(jobId: string, asker: string, resume?: { readonly decision: PendingApproval; readonly allow: boolean }): void {
    const controller = new AbortController();
    const run: ActiveRun = {
      asker,
      controller,
      startedAt: this.now(),
      steers: [],
      stopped: false,
      promise: Promise.resolve(),
    };
    this.active.set(jobId, run);
    run.promise = Promise.resolve()
      .then(() => this.runLoop(jobId, run, resume))
      .finally(() => {
        if (this.active.get(jobId) === run) this.active.delete(jobId);
      });
  }

  private async runLoop(
    jobId: string,
    run: ActiveRun,
    resume?: { readonly decision: PendingApproval; readonly allow: boolean },
  ): Promise<void> {
    let job = this.store.getJob(jobId);
    if (!job) return;
    if (run.stopped || this.disposed || job.state === "stopped") return;

    this.store.updateJob(jobId, { state: "running", updatedAt: this.now() });
    let messages: StoredMessage[] = [...job.messages];
    if (job.taint.kind === "readers") {
      this.taint.hydrate(jobId, job.taint);
    }
    this.rehydrateTaint(jobId, messages);
    let stepsUsed = job.stepsUsed;
    let tokensUsed = job.tokensUsed;
    let model = job.model;

    try {
      if (resume) {
        const paused = await this.executeToolCalls(
          job,
          run,
          messages,
          [
            {
              id: resume.decision.callId,
              name: resume.decision.tool,
              arguments: resume.decision.input,
            },
            ...resume.decision.remainingCalls,
          ],
          { callId: resume.decision.callId, allow: resume.allow },
        );
        if (paused) {
          this.store.updateJob(jobId, {
            state: "waiting_approval",
            pending: paused,
            messages,
            stepsUsed,
            tokensUsed,
            ...(model !== undefined ? { model } : {}),
            updatedAt: this.now(),
          });
          return;
        }
        this.store.updateJob(jobId, { messages, updatedAt: this.now() });
      }

      while (true) {
        if (run.stopped || this.disposed) {
          this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "stopped");
          return;
        }
        if (!readLive(this.limits.enabled)) {
          this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "paused by operator");
          return;
        }
        const wallTimeMs = readLive(this.limits.wallTimeMs);
        if (this.now() - run.startedAt >= wallTimeMs) {
          this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "wall time limit reached");
          return;
        }
        const hostStepCap = readLive(this.limits.maxSteps);
        const stepCap = job.maxSteps !== undefined ? Math.min(job.maxSteps, hostStepCap) : hostStepCap;
        if (stepsUsed >= stepCap) {
          this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "step limit reached");
          return;
        }
        const tokenCap = readLive(this.limits.maxTokensPerJob);
        if (tokensUsed >= tokenCap) {
          this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "token limit reached");
          return;
        }

        if (run.steers.length > 0) {
          const steers = run.steers.splice(0, run.steers.length);
          for (const steer of steers) messages.push({ role: "user", content: steer });
        }

        this.meter.check(job.asker, 1);

        const maxMessages = readLive(this.limits.maxMessages);
        const maxChars = readLive(this.limits.maxChars);
        messages = condenseMessages(messages, maxMessages, maxChars);

        const includeSandbox = job.sandboxAllowed && readLive(this.limits.sandboxEnabled) && this.getSandbox() !== undefined;
        const activeTools = this.tools.list(includeSandbox);
        const openAiTools = activeTools.length > 0 ? activeTools.map(toOpenAiTool) : undefined;
        const stepBudget = Math.min(readLive(this.limits.defaultStepTokens), Math.max(1, tokenCap - tokensUsed));

        const answer = await this.callModel(job, {
          messages,
          slot: parseSlot(job.slot),
          maxTokens: stepBudget,
          think: job.think,
          ...(openAiTools ? { tools: openAiTools } : {}),
          user: createHash("sha256").update(`${this.city}${job.asker}`).digest("hex").slice(0, 16),
        });

        stepsUsed += 1;
        model = answer.model;
        const used = answer.tokens > 0 ? answer.tokens : estimateTokens(messages, answer.text);
        tokensUsed += used;
        this.meter.add(job.asker, used);

        const calls = parseToolCalls(answer.calls);
        const assistantMessage: StoredMessage = {
          role: "assistant",
          content: answer.text,
          ...(answer.calls && answer.calls.length > 0 ? { tool_calls: answer.calls } : {}),
        };
        messages.push(assistantMessage);

        this.store.appendEvent(
          jobId,
          "assistant",
          { step: stepsUsed, text: answer.text, model: answer.model, tokens: used, calls: calls.length },
          this.now(),
        );

        if (calls.length === 0) {
          const now = this.now();
          this.store.updateJob(jobId, {
            state: "done",
            model,
            stepsUsed,
            tokensUsed,
            text: answer.text,
            pending: null,
            messages,
            updatedAt: now,
          });
          this.store.appendEvent(jobId, "done", { text: answer.text, steps: stepsUsed, tokens: tokensUsed }, now);
          return;
        }

        const paused = await this.executeToolCalls(job, run, messages, calls);
        if (paused) {
          this.store.updateJob(jobId, {
            state: "waiting_approval",
            model,
            stepsUsed,
            tokensUsed,
            pending: paused,
            messages,
            updatedAt: this.now(),
          });
          return;
        }

        this.store.updateJob(jobId, {
          model,
          stepsUsed,
          tokensUsed,
          messages,
          updatedAt: this.now(),
        });

        job = this.store.getJob(jobId) ?? job;
      }
    } catch (err) {
      if (run.stopped || this.disposed) {
        this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "stopped");
        return;
      }
      const failure = err instanceof SvcFailure ? err : asFailure(err, this.useHub() ? undefined : this.keys);
      const now = this.now();
      this.store.updateJob(jobId, {
        state: "failed",
        ...(model !== undefined ? { model } : {}),
        stepsUsed,
        tokensUsed,
        error: failure.message,
        pending: null,
        messages,
        updatedAt: now,
      });
      this.store.appendEvent(jobId, "error", { word: failure.word, error: failure.message }, now);
      this.releaseJobSession(jobId);
    }
  }

  private async executeToolCalls(
    job: AgentJobRow,
    run: ActiveRun,
    messages: StoredMessage[],
    calls: readonly ToolCallItem[],
    preApproved?: { readonly callId: string; readonly allow: boolean },
  ): Promise<PendingApproval | undefined> {
    const includeSandbox = job.sandboxAllowed && readLive(this.limits.sandboxEnabled) && this.getSandbox() !== undefined;
    const toolCtx: ToolRunContext = {
      city: this.city,
      asker: job.asker,
      jobId: job.id,
      signal: run.controller.signal,
      includeSandbox,
      getTaint: () => this.taint.current(job.id),
    };

    for (let i = 0; i < calls.length; i++) {
      if (run.stopped || this.disposed) return undefined;
      const call = calls[i];
      if (!call) continue;

      if (i > 0 && run.steers.length > 0) {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({ skipped: true, reason: "interrupted by user steering message" }),
        });
        continue;
      }

      const tool = this.tools.get(call.name);
      if (!tool) {
        const result = { error: `unknown tool: ${call.name}` };
        this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        continue;
      }

      if ((tool.requiresSandbox === true || call.name === "sandbox_exec") && !includeSandbox) {
        const result = { error: `${call.name} is disabled for this job` };
        this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        continue;
      }

      let parsedArgs: Record<string, unknown>;
      try {
        parsedArgs = parseToolArgs(call.arguments);
      } catch (err) {
        const result = { error: err instanceof Error ? err.message : "invalid tool JSON arguments" };
        this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        continue;
      }

      const matchedDecision = preApproved && preApproved.callId === call.id ? preApproved : undefined;
      if (matchedDecision && !matchedDecision.allow) {
        const result = { denied: true, reason: "user rejected tool execution" };
        this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        continue;
      }

      const flow = checkToolDestinationFlow(tool, parsedArgs, toolCtx, this.taint.current(job.id));
      if (!flow.ok) {
        const result = {
          blocked: true,
          code: flow.code,
          error: flow.reason,
          taintSources: [...flow.sources],
        };
        this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        continue;
      }

      if (!matchedDecision && needsToolApproval(tool, parsedArgs, toolCtx)) {
        const pending: PendingApproval = {
          callId: call.id,
          tool: call.name,
          input: JSON.stringify(parsedArgs),
          remainingCalls: calls.slice(i + 1),
        };
        const draftPreview =
          pending.tool === "propose_draft" ? buildProposedDraft(parsedArgs, toolCtx, this.taint.current(job.id)) : undefined;
        this.store.appendEvent(
          job.id,
          "approval_req",
          {
            callId: pending.callId,
            tool: pending.tool,
            input: pending.input,
            ...(draftPreview ? { draft: draftPreview } : {}),
          },
          this.now(),
        );
        return pending;
      }

      this.store.appendEvent(job.id, "tool_call", { callId: call.id, tool: call.name, input: parsedArgs }, this.now());
      let result: unknown;
      try {
        result = await tool.execute(parsedArgs, toolCtx);
      } catch (err) {
        if (err instanceof TaintFlowError) {
          result = {
            blocked: true,
            code: err.code,
            error: err.message,
            taintSources: [...err.sources],
          };
        } else {
          result = { error: err instanceof Error ? err.message : String(err) };
        }
      }
      this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
    return undefined;
  }

  private rehydrateTaint(jobId: string, messages: readonly StoredMessage[]): void {
    for (const msg of messages) {
      if (msg.role !== "tool" || !msg.content) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(msg.content);
      } catch {
        continue;
      }
      const obj = asObject(parsed);
      if (!obj) continue;
      if (obj.found === true && typeof obj.by === "string" && typeof obj.type === "string") {
        const bodyObj = asObject(obj.body);
        this.taint.observe(jobId, {
          by: obj.by,
          type: obj.type,
          ...(bodyObj ? { body: bodyObj } : {}),
        });
      }
      const records = asArray(obj.records);
      if (records) {
        for (const item of records) {
          const rec = asObject(item);
          if (!rec || typeof rec.by !== "string" || typeof rec.type !== "string") continue;
          const bodyObj = asObject(rec.body);
          this.taint.observe(jobId, {
            by: rec.by,
            type: rec.type,
            ...(bodyObj ? { body: bodyObj } : {}),
          });
        }
      }
    }
  }

  private finishStopped(
    jobId: string,
    messages: readonly StoredMessage[],
    stepsUsed: number,
    tokensUsed: number,
    model: string | undefined,
    reason: string,
  ): void {
    const existing = this.store.getJob(jobId);
    if (existing?.state === "stopped") return;
    const now = this.now();
    this.store.updateJob(jobId, {
      state: "stopped",
      ...(model !== undefined ? { model } : {}),
      stepsUsed,
      tokensUsed,
      pending: null,
      messages,
      updatedAt: now,
    });
    this.store.appendEvent(jobId, "stopped", { reason }, now);
    this.releaseJobSession(jobId);
  }

  private useHub(): boolean {
    return this.hub !== undefined && this.hub.aiChain("main").length > 0;
  }

  private async callModel(_job: AgentJobRow, req: AgentChatRequest): Promise<AgentChatAnswer> {
    if (this.useHub() && this.hub) {
      const answer = await this.hub.chat({
        messages: req.messages,
        slot: req.slot,
        maxTokens: req.maxTokens,
        think: req.think,
        ...(req.tools ? { tools: req.tools } : {}),
        user: req.user,
      });
      return {
        text: answer.text,
        ...(answer.calls ? { calls: asArray(answer.calls) ?? [] } : {}),
        model: answer.model,
        tokens: answer.tokens,
        cut: answer.cut,
      };
    }
    const key = this.keys.need(this.completer.provider);
    const answer = await this.completer.chat(req, key);
    this.keys.worked();
    return answer;
  }
}
