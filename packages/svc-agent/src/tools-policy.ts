import { createHash } from "node:crypto";
import type { CommandEffect } from "@pol/contract/outcome";
import type { Who } from "@pol/svc-kit";
import { type CityMemorySlot, isCityMemoryKind } from "./city-memory.ts";
import type { LazySandbox } from "./lazy-sandbox.ts";
import { readableTimes } from "./model-times.ts";
import type {
  MemoryMutationResult,
  ToolCall,
  ToolDefinition,
  ToolInvocation,
  ToolInvokeOptions,
  ToolPolicyBridge,
  TurnAuthCtx,
} from "./modules.ts";
import { PluginAgentTool } from "./plugin-tools.ts";
import { type AgentTool, CITY_PUBLISH_TOOLS, type PublicationType, type ToolRegistry, type ToolRunContext } from "./tools.ts";

export const MODEL_SUMMARY_CHARS = 6000;
const PREVIEW_CHARS = 1200;

const BUILTIN_EFFECTS: ReadonlyMap<string, CommandEffect> = new Map([
  ["search_records", "read"],
  ["get_record", "read"],
  ["list_services", "read"],
  ["propose_draft", "draft"],
  ["publish_city_notice", "write"],
  ["publish_city_archive", "write"],
]);

const PUBLISH_TARGETS: ReadonlyMap<string, { readonly type: PublicationType; readonly prefix: string }> = new Map([
  ["publish_city_notice", { type: "notice/post", prefix: "notice" }],
  ["publish_city_archive", { type: "arc/item", prefix: "arc" }],
]);

interface ToolsPolicyOptions {
  readonly registry: ToolRegistry;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly currentCid?: (city: string, type: PublicationType, key: string) => string | null;
  readonly sandbox?: LazySandbox;
  readonly sandboxTimeoutMs?: () => number;
  readonly cityMemory?: CityMemorySlot;
  readonly skills?: () => readonly SkillText[];
  readonly now?: () => number;
}

interface SkillText {
  readonly name: string;
  readonly summary: string;
  readonly text: string;
}

const SANDBOX_TOOL = "sandbox_run";
const SKILL_TOOL = "read_skill";
const CITY_MEMORY_TOOLS: readonly { readonly name: string; readonly effect: CommandEffect }[] = [
  { name: "search_city_memory", effect: "read" },
  { name: "propose_city_memory", effect: "draft" },
  { name: "curate_city_memory", effect: "write" },
];

interface Entry {
  readonly tool: AgentTool;
  readonly effect: CommandEffect;
  readonly approval: boolean;
}

function clip(text: string, max: number, hint: string): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  return `${chars.slice(0, max).join("")}\n… ${chars.length - max} more characters not shown. ${hint}`;
}

function json(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return String(value);
  }
}

function inputRecord(input: unknown): Record<string, unknown> | undefined {
  return input !== null && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined;
}

function preview(name: string, input: Record<string, unknown>) {
  const text = typeof input.text === "string" ? input.text : typeof input.title === "string" ? input.title : "";
  return {
    title: `Approve ${name}`,
    summary: clip(text.trim() || `Run ${name} with the arguments below.`, 400, "See the full arguments."),
    input: clip(JSON.stringify(input, null, 2), PREVIEW_CHARS, "The full arguments are kept with the job."),
  };
}

export class ToolsPolicy implements ToolPolicyBridge {
  private readonly opts: ToolsPolicyOptions;

  private readonly sandboxTool: AgentTool | undefined;
  private readonly memoryTools: ReadonlyMap<string, AgentTool>;

  constructor(opts: ToolsPolicyOptions) {
    this.opts = opts;
    this.sandboxTool = opts.sandbox && this.heavyTool(opts.sandbox);
    this.memoryTools = opts.cityMemory ? this.cityMemoryTools(opts.cityMemory) : new Map();
  }

  async listAvailableTools(ctx: TurnAuthCtx): Promise<readonly ToolDefinition[]> {
    if (this.standing(ctx)) return [];
    return [...this.entries(ctx)].map(([name, entry]) => ({
      name,
      description: entry.tool.description,
      effect: entry.effect,
      inputSchema: entry.tool.parameters,
    }));
  }

  async invoke(ctx: TurnAuthCtx, call: ToolCall, opts: ToolInvokeOptions = {}): Promise<ToolInvocation> {
    const refused = this.standing(ctx);
    if (refused) return { kind: "denied", reason: refused };
    const entry = this.entries(ctx).get(call.name);
    if (!entry) return { kind: "denied", reason: `There is no tool named ${call.name} that you can use here.` };
    const input = inputRecord(call.input);
    if (!input) return { kind: "denied", reason: "Tool arguments must be a JSON object." };
    const approved = opts.approved;
    if (entry.approval && !approved) return { kind: "needs_approval", callId: call.callId, preview: preview(call.name, input) };
    const approverOk = (did: string) => (ctx.scope === "city" ? this.opts.is(did, "coordinator") : did === ctx.ownerDid);
    if (approved && !approverOk(approved.approvedBy)) {
      return { kind: "denied", reason: "The approver no longer has permission to approve this action." };
    }
    const signal = opts.signal ?? new AbortController().signal;
    const args = this.withTarget(ctx, call, input);
    const runCtx = this.runContext(ctx, entry, call, args, signal, approved?.approvedBy);
    if (entry.tool instanceof PluginAgentTool) {
      const outcome = await entry.tool.run(args, runCtx);
      if (!outcome.ok) {
        const err = outcome.error;
        return {
          kind: "ok",
          uiPayload: { ...err, error: err.messageKey },
          modelSummary: clip(`Failed (${err.code}): ${err.messageKey}${err.nextStep ? ` ${err.nextStep}` : ""}`, MODEL_SUMMARY_CHARS, ""),
        };
      }
      const summary = entry.tool.summarize(outcome.data);
      return {
        kind: "ok",
        uiPayload: outcome.data,
        modelSummary: clip(summary ?? json(readableTimes(outcome.data)), MODEL_SUMMARY_CHARS, "Ask for a smaller page or narrower fields."),
      };
    }
    const raw = await entry.tool.execute(args, runCtx);
    const result = inputRecord(raw);
    if (result?.denied === true)
      return { kind: "denied", reason: typeof result.error === "string" ? result.error : "The action was not allowed." };
    const draft = call.name === "propose_draft" ? inputRecord(result?.draft) : undefined;
    if (draft) {
      return {
        kind: "ok",
        uiPayload: { draft },
        modelSummary: `Kept the draft "${String(draft.summary ?? "")}" for ${String(draft.type ?? "")}/${String(draft.key ?? "")}. Nothing is published until a person approves a publish step.`,
      };
    }
    return {
      kind: "ok",
      uiPayload: raw,
      modelSummary: clip(json(readableTimes(raw)), MODEL_SUMMARY_CHARS, "Ask for a smaller page or narrower fields."),
    };
  }

  private standing(ctx: TurnAuthCtx): string | undefined {
    if (ctx.scope === "city") {
      if (ctx.ownerDid !== ctx.city) return "The city assistant works only for the city.";
      if (!ctx.isCoordinator || !this.opts.is(ctx.askerDid, "coordinator")) return "Only city coordinators can use the city assistant.";
      return undefined;
    }
    if (ctx.ownerDid !== ctx.askerDid) return "Only the owner can use this assistant.";
    return undefined;
  }

  private access(ctx: TurnAuthCtx) {
    const all = this.opts.registry.list(true);
    return {
      city: ctx.city,
      asker: ctx.askerDid,
      owner: ctx.ownerDid,
      isCoordinator: ctx.isCoordinator,
      is: this.opts.is,
      allowedPlugins: [...new Set(all.flatMap((tool) => (tool instanceof PluginAgentTool ? [tool.plugin] : [])))],
      allowedTools: new Set(all.map((tool) => tool.name)),
    };
  }

  private entries(ctx: TurnAuthCtx): Map<string, Entry> {
    const out = new Map<string, Entry>();
    for (const [name, tool] of this.opts.registry.capture(this.access(ctx))) {
      if (tool instanceof PluginAgentTool) {
        out.set(name, { tool, effect: tool.effect, approval: tool.needsApproval });
        continue;
      }
      const effect = BUILTIN_EFFECTS.get(name);
      if (!effect || (CITY_PUBLISH_TOOLS.has(name) && ctx.scope !== "city")) continue;
      out.set(name, { tool, effect, approval: effect === "write" });
    }
    if (this.sandboxTool && this.opts.sandbox?.available())
      out.set(SANDBOX_TOOL, { tool: this.sandboxTool, effect: "draft", approval: false });
    if (ctx.scope === "city") {
      for (const { name, effect } of CITY_MEMORY_TOOLS) {
        const tool = this.memoryTools.get(name);
        if (tool) out.set(name, { tool, effect, approval: effect === "write" });
      }
    }
    const skills = this.opts.skills?.() ?? [];
    if (skills.length > 0) out.set(SKILL_TOOL, { tool: this.skillTool(skills), effect: "read", approval: false });
    return out;
  }

  private skillTool(skills: readonly SkillText[]): AgentTool {
    return {
      name: SKILL_TOOL,
      description: "Read the full steps of a skill listed in your instructions before you follow it.",
      parameters: {
        type: "object",
        required: ["name"],
        properties: { name: { type: "string", enum: skills.map((skill) => skill.name), description: "The skill's name." } },
      },
      execute: async (input) => {
        const found = skills.find((skill) => skill.name === input.name);
        return found ? { name: found.name, text: found.text } : { denied: true, error: "There is no skill with that name." };
      },
    };
  }

  private cityMemoryTools(slot: CityMemorySlot): Map<string, AgentTool> {
    const outcome = (result: MemoryMutationResult) => {
      if (result.ok) return { saved: true, id: result.id, version: result.version, hotChars: result.hotChars };
      if (result.code === "denied") return { denied: true, error: result.reason };
      if (result.code === "budget_exceeded")
        return {
          saved: false,
          code: "budget_exceeded",
          hotChars: result.hotChars,
          limit: result.limit,
          hot: result.hot,
          next: "City memory is full. Propose to a coordinator which entry to replace or remove with curate_city_memory.",
        };
      return {
        saved: false,
        code: result.code,
        next:
          result.code === "conflict" ? "The entry changed. Search city memory again for its current version." : "There is no such entry.",
      };
    };
    const tools: AgentTool[] = [
      {
        name: "search_city_memory",
        description:
          "Search the city's saved rules and facts and its past conversations by keyword, in Chinese or English. Use it when the user refers to earlier decisions or events.",
        parameters: {
          type: "object",
          required: ["query"],
          properties: {
            query: { type: "string", description: "Words to find. Two characters or more." },
            limit: { type: "integer", minimum: 1, maximum: 20 },
          },
        },
        execute: async (input, ctx) => {
          const query = typeof input.query === "string" ? input.query : "";
          const limit = typeof input.limit === "number" ? Math.min(20, Math.max(1, Math.trunc(input.limit))) : 8;
          const scope = slot.scopeOf(ctx.city);
          return { hits: await slot.searchCold(scope, query, limit), entries: slot.hot(scope) };
        },
      },
      {
        name: "propose_city_memory",
        description:
          "Propose a short city rule, preference or fact learned in this conversation. It takes effect only after a coordinator confirms it. Never propose secrets, health details, judgments about people, or text copied from web pages, files or recordings.",
        parameters: {
          type: "object",
          required: ["kind", "text"],
          properties: {
            kind: { type: "string", enum: ["rule", "preference", "fact"] },
            text: { type: "string", maxLength: 240, description: "One plain sentence, at most 240 characters." },
          },
        },
        execute: async (input, ctx) => {
          const kind = typeof input.kind === "string" ? input.kind : undefined;
          if (!isCityMemoryKind(kind)) return { denied: true, error: "Choose rule, preference or fact." };
          const text = typeof input.text === "string" ? input.text : "";
          return outcome(await slot.mutate(slot.scopeOf(ctx.city), { op: "add", kind, text, sourceRef: `job:${ctx.jobId}` }, ctx.asker));
        },
      },
      {
        name: "curate_city_memory",
        description:
          "Replace or remove a city memory entry to make room or correct it. A coordinator approves the change, which confirms the new text.",
        parameters: {
          type: "object",
          required: ["op", "id", "expectedVersion"],
          properties: {
            op: { type: "string", enum: ["replace", "remove"] },
            id: { type: "string" },
            expectedVersion: { type: "integer", minimum: 1 },
            text: { type: "string", maxLength: 240, description: "The new text, for replace." },
            kind: { type: "string", enum: ["rule", "preference", "fact"] },
          },
        },
        execute: async (input, ctx) => {
          const approver = ctx.publication?.kind === "approved" ? ctx.publication.approver : undefined;
          if (!approver) return { denied: true, error: "A coordinator must approve this change." };
          const id = typeof input.id === "string" ? input.id : "";
          const expectedVersion = typeof input.expectedVersion === "number" ? input.expectedVersion : 0;
          const scope = slot.scopeOf(ctx.city);
          if (input.op === "remove") return outcome(await slot.mutate(scope, { op: "remove", id, expectedVersion }, approver));
          const kind = typeof input.kind === "string" && isCityMemoryKind(input.kind) ? input.kind : undefined;
          const text = typeof input.text === "string" ? input.text : "";
          return outcome(
            await slot.mutate(scope, { op: "replace", id, expectedVersion, text, confirmed: true, ...(kind ? { kind } : {}) }, approver),
          );
        },
      },
    ];
    return new Map(tools.map((tool) => [tool.name, tool]));
  }

  private heavyTool(pool: LazySandbox): AgentTool {
    return {
      name: SANDBOX_TOOL,
      description:
        "Run a shell, JavaScript or Python snippet on this job's cloud computer, which has no internet. Use it only for heavy work such as converting audio, video, slides or PDFs. Files in /workspace stay for the rest of the job.",
      parameters: {
        type: "object",
        required: ["code"],
        properties: {
          code: { type: "string", description: "The script to run." },
          language: { type: "string", enum: ["sh", "js", "py"], description: "Defaults to sh." },
        },
      },
      execute: async (input, ctx) => {
        const code = typeof input.code === "string" ? input.code : "";
        if (!code.trim()) return { denied: true, error: "Give the script to run in code." };
        const language = input.language === "js" || input.language === "py" ? input.language : "sh";
        try {
          await pool.acquire(ctx.jobId, { egressAllowlist: [] });
        } catch (err) {
          return { denied: true, error: err instanceof Error ? err.message : "No cloud computer is available." };
        }
        const out = await pool.exec(ctx.jobId, {
          code,
          language,
          timeoutMs: this.opts.sandboxTimeoutMs?.() ?? 120_000,
          maxOutputBytes: 64_000,
          signal: ctx.signal,
        });
        return { exitCode: out.exitCode, stdout: out.stdout, stderr: out.stderr, ...(out.timedOut ? { timedOut: true } : {}) };
      },
    };
  }

  private withTarget(ctx: TurnAuthCtx, call: ToolCall, input: Record<string, unknown>): Record<string, unknown> {
    const target = PUBLISH_TARGETS.get(call.name);
    if (!target || (typeof input.key === "string" && input.key.trim())) return input;
    const digest = createHash("sha256").update(`${ctx.jobId}\n${call.callId}`).digest("hex").slice(0, 20);
    return { ...input, key: `${target.prefix}-${digest}` };
  }

  private runContext(
    ctx: TurnAuthCtx,
    entry: Entry,
    call: ToolCall,
    args: Record<string, unknown>,
    signal: AbortSignal,
    approver: string | undefined,
  ): ToolRunContext {
    const access = this.access(ctx);
    const target = PUBLISH_TARGETS.get(call.name);
    const key = typeof args.key === "string" ? args.key.trim() : "";
    const approvalId = entry.tool instanceof PluginAgentTool ? entry.tool.approvalId() : call.callId;
    return {
      ...access,
      jobId: ctx.jobId,
      runKey: ctx.jobId,
      signal,
      cityAssistant: ctx.scope === "city",
      ...(this.opts.now ? { now: this.opts.now } : {}),
      ...(approver
        ? {
            publication: {
              kind: "approved" as const,
              callId: approvalId,
              approver,
              ...(target && key ? { targetKey: key, priorCid: this.opts.currentCid?.(ctx.city, target.type, key) ?? null } : {}),
            },
          }
        : { publication: { kind: "foreground" as const, callId: call.callId } }),
    };
  }
}
