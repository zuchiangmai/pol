import type { Context } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { CodemodeSandbox, type CodemodeSandboxBase } from "@earendil-works/pi-codemode";
import {
  type ConversationId,
  type DocumentReader,
  defineDoc,
  defineExtension,
  defineSignal,
  defineTool,
  type Extension,
  GenerationTask,
  type HookApi,
  hook,
  type JsonObject,
  type Registry,
  type SignalToken,
  type TaskId,
  type ToolExecutionResult,
  type ToolHookCall,
  type ToolRegistration,
  ToolTask,
  UsageDoc,
} from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { createCodingTools, type ImageProcessor } from "@earendil-works/pi-durable/tools";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import type { Storage } from "@pol/host";
import { type AiBudget, asObject, type Meter, verifyStoredPass } from "@pol/svc-kit";
import { Cid, passAllowsCall } from "@pol/zu";
import { READ_TOOL_RESULT, readToolResult, TOOL_RESULT_UNAVAILABLE, type ToolResultRecovery } from "rakazo-context";
import { boundCliToolOutput, searchIndex, type ToolOutputShortenInfo } from "./tool-results.ts";
import type { AgentTool, ToolRunContext } from "./tools.ts";

export type PolWorkspaceDocState = {
  checkpointSeq?: number;
  workspaceSeq?: number | null;
  archiveHash?: string;
  updatedAt?: number;
};

export const PolWorkspaceDoc = defineDoc<PolWorkspaceDocState>({
  kind: "pol.workspace",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({}),
  checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 16,
});

export type PolGardenDocState = {
  revision?: boolean;
  commission?: { brief: string; materials: string };
  pending?: string;
  rejected?: string;
  inspected?: {
    fingerprint: string;
    views: Array<{ focus: string; desktop: string; mobile: string }>;
  };
};

export const PolGardenDoc = defineDoc<PolGardenDocState>({
  kind: "pol.garden",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({}),
  checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 16,
});

export type PolSessionMetaState = {
  jobId?: string;
  city: string;
  asker: string;
  owner: string;
  payer?: string;
  bot?: string;
  holder?: string;
  cap?: string;
  foreground?: boolean;
  maxTokensPerJob?: number;
  subagentIds?: number[];
  styledArticle?: string;
};

export const PolSessionMetaDoc = defineDoc<PolSessionMetaState>({
  kind: "pol.meta",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: () => ({ city: "", asker: "", owner: "" }),
  checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 16,
});

const approvalDecisionSchema = obj({
  allow: bool(),
  inputJson: opt(str()),
  reason: opt(str()),
  approver: opt(str()),
  approvalId: opt(str()),
  targetKey: opt(str()),
  priorCid: opt(str()),
  stale: opt(bool()),
});

export type PolApprovalDecision = {
  readonly allow: boolean;
  readonly inputJson?: string | undefined;
  readonly reason?: string | undefined;
  readonly approver?: string | undefined;
  readonly approvalId?: string | undefined;
  readonly targetKey?: string | undefined;
  readonly priorCid?: string | undefined;
  readonly stale?: boolean | undefined;
};

export const PolApprovalSignal: SignalToken<PolApprovalDecision> = defineSignal({
  name: "pol.approval",
  version: 1,
  schema: approvalDecisionSchema,
});

export interface PolQuotaExtensionOptions {
  readonly meter?: Meter;
  readonly ledger?: AiBudget;
  readonly payerOf?: (conversationId: ConversationId, meta: Readonly<PolSessionMetaState> | undefined) => string;
  readonly maxTokensPerJob?: number | (() => number);
  readonly maxCodemodeNestedCalls?: number;
  readonly onToolStart?: (
    call: ToolHookCall,
    api: HookApi,
    meta: Readonly<PolSessionMetaState> | undefined,
    context: Context,
  ) => void | Promise<void>;
  readonly onAssistantResponse?: (
    message: AssistantMessage,
    api: HookApi,
    meta: Readonly<PolSessionMetaState> | undefined,
    context: Context,
  ) => void | Promise<void>;
  readonly onToolResult?: (
    call: ToolHookCall,
    result: ToolExecutionResult,
    api: HookApi,
    meta: Readonly<PolSessionMetaState> | undefined,
    context: Context,
  ) => ToolExecutionResult | undefined | Promise<ToolExecutionResult | undefined>;
}

function sumConversationTokens(usage: Awaited<ReturnType<DocumentReader["snapshot"]>>): number {
  if (!usage || typeof usage !== "object" || !("models" in usage)) return 0;
  const models = (usage as { models: Record<string, { totalTokens?: number }> }).models;
  let sum = 0;
  for (const item of Object.values(models)) {
    sum += typeof item.totalTokens === "number" ? item.totalTokens : 0;
  }
  return sum;
}

const DEFAULT_CODEMODE_TIMEOUT_MS = 60_000;
const DEFAULT_CODEMODE_MEMORY_LIMIT_BYTES = 16 * 1024 * 1024;
const MAX_CODEMODE_WORKERS = 4;
const MAX_CODEMODE_NESTED_CALLS = 32;

let activeCodemodeWorkers = 0;

function acquireCodemodeWorker(): () => void {
  if (activeCodemodeWorkers >= MAX_CODEMODE_WORKERS) {
    throw new Error(`Codemode worker concurrency limit reached (max ${MAX_CODEMODE_WORKERS})`);
  }
  activeCodemodeWorkers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeCodemodeWorkers = Math.max(0, activeCodemodeWorkers - 1);
  };
}

export function createPolQuotaExtension(options: PolQuotaExtensionOptions = {}): Extension {
  const nestedCallsByParent = new Map<string, Set<string>>();
  const maxCodemodeNestedCalls = options.maxCodemodeNestedCalls ?? MAX_CODEMODE_NESTED_CALLS;
  const checkLimits = async (api: HookApi, context: Context): Promise<string | undefined> => {
    const meta = await api.snapshot(PolSessionMetaDoc, api.conversationId, context);
    const payer = options.payerOf ? options.payerOf(api.conversationId, meta) : meta?.payer || meta?.owner || meta?.asker || "anonymous";
    try {
      options.meter?.check(payer);
      if (payer) options.ledger?.check(payer);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    const rawCap =
      meta?.maxTokensPerJob ?? (typeof options.maxTokensPerJob === "function" ? options.maxTokensPerJob() : options.maxTokensPerJob) ?? 0;
    if (rawCap > 0) {
      const usageSnap = await api.snapshot(UsageDoc, api.conversationId, context);
      const used = sumConversationTokens(usageSnap);
      if (used >= rawCap) {
        return `Token limit reached (${used} >= ${rawCap})`;
      }
    }
    return undefined;
  };

  return defineExtension({
    name: "pol.quota",
    hooks: [
      hook(ToolTask, {
        async beforeTool(call, api, context) {
          if (call.parent && maxCodemodeNestedCalls > 0) {
            const parentKey = `${String(api.conversationId)}:${String(call.parent.taskId)}`;
            let seen = nestedCallsByParent.get(parentKey);
            if (!seen) {
              seen = new Set<string>();
              nestedCallsByParent.set(parentKey, seen);
            }
            if (!seen.has(call.id)) {
              if (seen.size >= maxCodemodeNestedCalls) {
                return {
                  block: `Codemode nested tool call limit exceeded (max ${maxCodemodeNestedCalls} calls per execution)`,
                };
              }
              seen.add(call.id);
            }
          }
          const denied = await checkLimits(api, context);
          if (denied) return { block: denied };
          if (options.onToolStart) {
            const meta = await api.snapshot(PolSessionMetaDoc, api.conversationId, context);
            await options.onToolStart(call, api, meta, context);
          }
          return undefined;
        },
        async afterTool(call, result, api, context) {
          if (call.name === "codemode") {
            nestedCallsByParent.delete(`${String(api.conversationId)}:${String(api.taskId)}`);
          }
          const meta = await api.snapshot(PolSessionMetaDoc, api.conversationId, context);
          if (options.onToolResult) {
            return options.onToolResult(call, result, api, meta, context);
          }
          return undefined;
        },
      }),
      hook(GenerationTask, {
        async afterResponse(message, api, context) {
          const meta = await api.snapshot(PolSessionMetaDoc, api.conversationId, context);
          const meter = options.meter;
          if (meter) {
            const total = Math.max(0, Math.trunc(message.usage.totalTokens || 0));
            if (total > 0) {
              const payer = options.payerOf
                ? options.payerOf(api.conversationId, meta)
                : meta?.payer || meta?.owner || meta?.asker || "anonymous";
              const costMicros = options.ledger ? 0 : Math.max(0, Math.round((message.usage.cost?.total ?? 0) * 1_000_000));
              meter.add(payer, total, costMicros);
            }
          }
          if (options.onAssistantResponse) {
            await options.onAssistantResponse(message, api, meta, context);
          }
        },
      }),
    ],
  });
}

export interface PolGovernanceExtensionOptions {
  readonly storage?: Storage;
  readonly requiresApproval?: (call: ToolHookCall, meta: Readonly<PolSessionMetaState> | undefined) => boolean | { readonly block: string };
  readonly approvalTimeoutMs?: number;
  readonly onApprovalPark?: (info: {
    readonly conversationId: ConversationId;
    readonly taskId: TaskId;
    readonly callId: string;
    readonly toolName: string;
    readonly args: ToolHookCall["arguments"];
    readonly meta: Readonly<PolSessionMetaState> | undefined;
  }) => { readonly block?: string } | undefined | Promise<{ readonly block?: string } | undefined>;
  readonly onApprovalWake?: (info: {
    readonly conversationId: ConversationId;
    readonly taskId: TaskId;
    readonly callId: string;
    readonly toolName: string;
    readonly decision: PolApprovalDecision;
    readonly meta: Readonly<PolSessionMetaState> | undefined;
  }) => void | Promise<void>;
}

const CITY_PASS_CALL_BY_TOOL: Readonly<Record<string, { readonly service: string; readonly call: string }>> = {
  publish_city_notice: { service: "agent", call: "publish-notice" },
  publish_city_archive: { service: "agent", call: "publish-archive" },
};

const DEFAULT_FOREGROUND_APPROVAL_TOOLS: ReadonlySet<string> = new Set([
  "ask_owner",
  "routine_save",
  "publish_city_notice",
  "publish_city_archive",
]);

export function createPolGovernanceExtension(options: PolGovernanceExtensionOptions = {}): Extension {
  return defineExtension({
    name: "pol.governance",
    hooks: [
      hook(ToolTask, {
        async beforeTool(call, api, context) {
          const meta = await api.snapshot(PolSessionMetaDoc, api.conversationId, context);
          const passRequirement = CITY_PASS_CALL_BY_TOOL[call.name];
          if (passRequirement && meta?.city) {
            let capCid: Cid | undefined;
            if (meta.cap) {
              try {
                capCid = Cid.parse(meta.cap);
              } catch {
                return { block: JSON.stringify({ published: false, denied: true, error: "invalid cap CID" }) };
              }
            }
            const verified = verifyStoredPass(options.storage, meta.city, meta.holder ?? "", capCid, api.now());
            if (!verified.ok || verified.giver !== meta.city) {
              const reason = verified.ok ? "cap/grant issuer or city mismatch" : verified.reason;
              return { block: JSON.stringify({ published: false, denied: true, error: reason }) };
            }
            if (!passAllowsCall(verified.grant, passRequirement.service, passRequirement.call)) {
              return {
                block: JSON.stringify({
                  published: false,
                  denied: true,
                  error: `city cap/grant pass does not allow ${passRequirement.service}/${passRequirement.call}`,
                }),
              };
            }
          }

          const check = options.requiresApproval
            ? options.requiresApproval(call, meta)
            : call.name === "ask_owner" || (meta?.foreground !== false && DEFAULT_FOREGROUND_APPROVAL_TOOLS.has(call.name));

          if (typeof check === "object" && "block" in check) {
            return { block: check.block };
          }
          if (!check) return undefined;

          const signalState = await api.readSignal(PolApprovalSignal, call.id, context);
          if (!signalState) {
            const parkOutcome = await options.onApprovalPark?.({
              conversationId: api.conversationId,
              taskId: api.taskId,
              callId: call.id,
              toolName: call.name,
              args: call.arguments,
              meta,
            });
            if (parkOutcome?.block) {
              return { block: parkOutcome.block };
            }
            const until =
              options.approvalTimeoutMs && options.approvalTimeoutMs > 0 ? api.now() + Math.trunc(options.approvalTimeoutMs) : undefined;
            return {
              sleep: {
                signals: [PolApprovalSignal.key(call.id)],
                ...(until !== undefined ? { until } : {}),
              },
            };
          }

          if (signalState.kind !== "value") {
            return { block: "Approval request expired before receiving a decision" };
          }

          const decision = signalState.value;
          await options.onApprovalWake?.({
            conversationId: api.conversationId,
            taskId: api.taskId,
            callId: call.id,
            toolName: call.name,
            decision,
            meta,
          });

          if (!decision.allow) {
            const reason =
              call.name === "ask_owner"
                ? JSON.stringify({
                    answered: false,
                    declined: true,
                    message: "Owner declined the question; proceed with the safest default.",
                  })
                : CITY_PASS_CALL_BY_TOOL[call.name]
                  ? JSON.stringify({
                      published: false,
                      denied: true,
                      reason: decision.reason ?? "rejected by user",
                    })
                  : JSON.stringify({
                      approved: false,
                      denied: true,
                      reason: decision.reason ?? "rejected by user",
                    });
            return { block: reason };
          }

          if (CITY_PASS_CALL_BY_TOOL[call.name] && decision.stale) {
            return {
              block: JSON.stringify({
                published: false,
                denied: true,
                error: "The task or its approval has changed. Review it again.",
              }),
            };
          }

          if (decision.inputJson) {
            const parsed = asObject(JSON.parse(decision.inputJson));
            if (parsed) {
              return { arguments: parsed as JsonObject };
            }
          }
          return undefined;
        },
      }),
    ],
  });
}

export interface PolDeliveryExtensionOptions {
  readonly verify: (answer: AssistantMessage, api: HookApi, context: Context) => Promise<string | undefined> | string | undefined;
}

export function createPolDeliveryExtension(options: PolDeliveryExtensionOptions): Extension {
  return defineExtension({
    name: "pol.delivery",
    hooks: [
      hook(GenerationTask, {
        async onYield(answer, api, context) {
          const continuation = await options.verify(answer, api, context);
          if (continuation && continuation.trim().length > 0) {
            return { kind: "continue", continue: continuation };
          }
          return undefined;
        },
      }),
    ],
  });
}

export interface DurableToolStateAccess {
  readonly readGarden: () => Promise<Readonly<PolGardenDocState>>;
  readonly writeGarden: (mutate: (draft: PolGardenDocState) => void) => Promise<void>;
  readonly readStyledArticle: () => Promise<string | undefined>;
  readonly writeStyledArticle: (jobId: string | undefined) => Promise<void>;
}

export interface BridgePolToolsOptions {
  readonly tools: readonly AgentTool[];
  readonly resolveTool?: (toolName: string) => AgentTool | undefined;
  readonly buildContext: (
    sessionKey: string,
    conversationId: ConversationId,
    callId: string,
    approvedDecision: PolApprovalDecision | undefined,
    meta: Readonly<PolSessionMetaState> | undefined,
    nowMs: number,
    signal?: AbortSignal,
    durableState?: DurableToolStateAccess,
  ) => ToolRunContext;
  readonly deferPredicate?: (tool: AgentTool) => boolean;
  readonly maxToolOutputBytes?: number;
  readonly onShorten?: (
    info: ToolOutputShortenInfo & {
      readonly callId: string;
      readonly conversationId: ConversationId;
      readonly sessionKey: string;
    },
  ) => string | undefined;
}

function createWorkspaceLsTool(): ToolRegistration {
  return defineTool({
    name: "ls",
    description: "List files and directories inside a workspace directory.",
    parameters: obj({
      path: opt(str()),
    }),
    replay: "safe",
    async execute(args, api, context) {
      if (!api.env) {
        return { isError: true, output: [{ type: "text", text: "No execution environment available" }] };
      }
      const target = typeof args.path === "string" && args.path.trim() !== "" ? args.path.trim() : ".";
      const res = await api.env.listDir(target, context);
      if (!res.ok) {
        return { isError: true, output: [{ type: "text", text: res.error.message }] };
      }
      const lines = res.value
        .map((item) => (item.kind === "directory" ? `${item.name}/` : item.name))
        .sort()
        .join("\n");
      return { output: [{ type: "text", text: lines }] };
    },
  });
}

export function createReadToolResultTool(resolveRecovery: (sessionKey: string) => ToolResultRecovery | undefined): ToolRegistration {
  return defineTool({
    name: READ_TOOL_RESULT,
    description: readToolResult.description,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string", description: "Result ID from the truncation notice." },
        offset: { type: "integer", minimum: 0, description: "Start at zero or use nextOffset." },
      },
    },
    replay: "safe",
    async execute(args, api, context) {
      const meta = await api.snapshot(PolSessionMetaDoc, api.conversationId, context);
      const sessionKey = meta?.jobId ?? String(api.conversationId);
      const recovery = resolveRecovery(sessionKey);
      if (!recovery) {
        return { output: [{ type: "text", text: JSON.stringify({ error: TOOL_RESULT_UNAVAILABLE }) }] };
      }
      const rawArgs = (asObject(args) ?? {}) as Record<string, unknown>;
      return { output: [{ type: "text", text: recovery.read(rawArgs) }] };
    },
  });
}

const EMPTY_TOOL_SCHEMA: Record<string, unknown> = { type: "object", properties: {} };
const normalizedToolSchemaCache = new WeakMap<object, Record<string, unknown>>();

function normalizeToolParameters(rawParams: unknown): Record<string, unknown> {
  const raw = asObject(rawParams);
  if (!raw || Object.keys(raw).length === 0) {
    return EMPTY_TOOL_SCHEMA;
  }
  const cached = normalizedToolSchemaCache.get(raw);
  if (cached) return cached;
  const normalized = typeof raw.type === "string" ? raw : { type: "object", ...raw };
  normalizedToolSchemaCache.set(raw, normalized);
  return normalized;
}

export function bridgePolToolsToDurable(options: BridgePolToolsOptions): ToolRegistration[] {
  const bridged = options.tools.map((agentTool) =>
    defineTool({
      name: agentTool.name,
      description: agentTool.description,
      parameters: normalizeToolParameters(agentTool.parameters),
      ...(options.deferPredicate?.(agentTool) ? { deferred: true } : {}),
      async execute(args, api, context) {
        const meta = await api.snapshot(PolSessionMetaDoc, api.conversationId, context);
        const sessionKey = meta?.jobId ?? String(api.conversationId);
        const sigState = await api.readSignal(PolApprovalSignal, api.callId, context);
        const approvedDecision = sigState?.kind === "value" && sigState.value.allow ? sigState.value : undefined;
        const liveTool = options.resolveTool ? options.resolveTool(agentTool.name) : agentTool;
        if (!liveTool) {
          return {
            isError: true,
            output: [{ type: "text", text: JSON.stringify({ ok: false, error: "This agent tool is no longer available." }) }],
          };
        }
        const effectiveCallId = approvedDecision?.approvalId ?? api.callId;
        const toolCtx = options.buildContext(
          sessionKey,
          api.conversationId,
          effectiveCallId,
          approvedDecision,
          meta,
          api.now(),
          context.abortSignal,
          {
            readGarden: async () => (await api.snapshot(PolGardenDoc, api.conversationId, context)) ?? {},
            writeGarden: async (mutate) => {
              await api.commit(async (tx) => {
                const doc = await tx.doc(PolGardenDoc, api.conversationId);
                mutate(doc);
              }, context);
            },
            readStyledArticle: async () => (await api.snapshot(PolSessionMetaDoc, api.conversationId, context))?.styledArticle,
            writeStyledArticle: async (articleJobId) => {
              await api.commit(async (tx) => {
                const doc = await tx.doc(PolSessionMetaDoc, api.conversationId);
                if (articleJobId) doc.styledArticle = articleJobId;
                else delete doc.styledArticle;
              }, context);
            },
          },
        );
        const rawArgs = (asObject(args) ?? {}) as Record<string, unknown>;
        let rawOut: unknown;
        try {
          if (toolCtx.allowedTools && !toolCtx.allowedTools.has(liveTool.name)) throw new Error("This tool is no longer available.");
          rawOut = await liveTool.execute(rawArgs, toolCtx);
        } catch (err) {
          const obj = asObject(err);
          const message =
            err instanceof Error
              ? err.message
              : typeof obj?.text === "string"
                ? obj.text
                : typeof obj?.message === "string"
                  ? obj.message
                  : String(err);
          return {
            isError: true,
            output: [{ type: "text", text: JSON.stringify({ ok: false, error: message }) }],
          };
        }
        const out = agentTool.name === "search_records" ? searchIndex(rawOut) : rawOut;
        const rawText = typeof out === "string" ? out : JSON.stringify(out);
        const bounded = boundCliToolOutput({
          toolName: agentTool.name,
          text: rawText,
          ...(options.maxToolOutputBytes !== undefined ? { maxBytes: options.maxToolOutputBytes } : {}),
          ...(options.onShorten
            ? {
                onShorten: (info) =>
                  options.onShorten?.({
                    ...info,
                    callId: effectiveCallId,
                    conversationId: api.conversationId,
                    sessionKey,
                  }),
              }
            : {}),
        });
        return {
          output: [{ type: "text", text: bounded ? bounded.text : rawText }],
        };
      },
    }),
  );
  return [createWorkspaceLsTool(), ...bridged];
}

export interface InstallPolDurableSuiteOptions {
  readonly registry: Registry;
  readonly images?: ImageProcessor;
  readonly codemodeSandbox?: CodemodeSandboxBase;
  readonly enableCodemode?: boolean;
  readonly enableToolSearch?: boolean;
  readonly resolveToolRecovery?: (sessionKey: string) => ToolResultRecovery | undefined;
  readonly quota?: PolQuotaExtensionOptions;
  readonly governance?: PolGovernanceExtensionOptions;
  readonly delivery?: PolDeliveryExtensionOptions;
  readonly extraExtensions?: readonly Extension[];
}

let sharedDefaultPhotonImages: ImageProcessor | undefined;

function getDefaultPhotonImageProcessor(): ImageProcessor {
  if (!sharedDefaultPhotonImages) {
    let innerPromise: Promise<ImageProcessor | undefined> | undefined;
    sharedDefaultPhotonImages = {
      async prepare(bytes, mimeType, limits) {
        innerPromise ??= createNodePhotonImages().catch(() => undefined);
        const processor = await innerPromise;
        if (!processor) return undefined;
        try {
          return await processor.prepare(bytes, mimeType, limits);
        } catch {
          return undefined;
        }
      },
    };
  }
  return sharedDefaultPhotonImages;
}

export function createPolPhotonImageProcessor(worker = true): Promise<ImageProcessor> {
  return createNodePhotonImages({ worker });
}

export function installPolDurableSuite(options: InstallPolDurableSuiteOptions): {
  readonly codemodeSandbox?: CodemodeSandboxBase;
} {
  const images = options.images ?? getDefaultPhotonImageProcessor();
  options.registry.install(createCodingTools({ images }));
  options.registry.install(createFitImagesExtension(images));
  if (options.enableToolSearch !== false) {
    options.registry.install(createToolSearchExtension());
  }
  let codemodeSandbox: CodemodeSandboxBase | undefined;
  if (options.enableCodemode !== false) {
    codemodeSandbox =
      options.codemodeSandbox ??
      new CodemodeSandbox({
        timeoutMs: DEFAULT_CODEMODE_TIMEOUT_MS,
        memoryLimitBytes: DEFAULT_CODEMODE_MEMORY_LIMIT_BYTES,
        acquireWorker: acquireCodemodeWorker,
      });
    options.registry.install(createCodemodeExtension({ sandbox: codemodeSandbox, models: false }));
  }
  options.registry.install(createPolQuotaExtension(options.quota));
  options.registry.install(createPolGovernanceExtension(options.governance));
  if (options.resolveToolRecovery) {
    options.registry.install(
      defineExtension({
        name: "pol.recovery",
        tools: [createReadToolResultTool(options.resolveToolRecovery)],
      }),
    );
  }
  if (options.delivery) {
    options.registry.install(createPolDeliveryExtension(options.delivery));
  }
  if (options.extraExtensions) {
    for (const ext of options.extraExtensions) {
      options.registry.install(ext);
    }
  }
  return { ...(codemodeSandbox ? { codemodeSandbox } : {}) };
}
