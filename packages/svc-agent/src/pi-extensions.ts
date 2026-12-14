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
  type ToolHookCall,
  type ToolRegistration,
  ToolTask,
  type Tx,
  UsageDoc,
} from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { createCodingTools, type ImageProcessor } from "@earendil-works/pi-durable/tools";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import type { Storage } from "@pol/host";
import { type AiBudget, asObject, type Meter, verifyStoredPass } from "@pol/svc-kit";
import { Cid, passAllowsCall } from "@pol/zu";
import {
  canFlowTo,
  intersectReaderScopes,
  observeRecord,
  PUBLIC_SCOPE,
  type ReaderScope,
  type RecordScopeInput,
  type SessionTaintTracker,
} from "./taint.ts";
import type { AgentTool, ToolRunContext } from "./tools.ts";

export type PolTaintDocState = {
  kind: "public" | "readers";
  dids: string[];
  sources: string[];
};

export const PolTaintDoc = defineDoc<PolTaintDocState>({
  kind: "pol.taint",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ kind: "public", dids: [], sources: [] }),
  checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 16,
});

export type PolWorkspaceDocState = {
  checkpointSeq?: number;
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

export type PolSessionMetaState = {
  city: string;
  asker: string;
  owner: string;
  bot?: string;
  holder?: string;
  cap?: string;
  foreground?: boolean;
  maxTokensPerJob?: number;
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
});

export type PolApprovalDecision = {
  readonly allow: boolean;
  readonly inputJson?: string | undefined;
  readonly reason?: string | undefined;
};

export const PolApprovalSignal: SignalToken<PolApprovalDecision> = defineSignal({
  name: "pol.approval",
  version: 1,
  schema: approvalDecisionSchema,
});

export function taintStateToScope(state: Readonly<PolTaintDocState> | undefined): ReaderScope {
  if (!state || state.kind === "public") return PUBLIC_SCOPE;
  return {
    kind: "readers",
    dids: new Set(state.dids),
    sources: [...state.sources],
  };
}

export function scopeToTaintState(scope: ReaderScope): PolTaintDocState {
  if (scope.kind === "public") {
    return { kind: "public", dids: [], sources: [] };
  }
  return {
    kind: "readers",
    dids: [...scope.dids].sort(),
    sources: [...scope.sources],
  };
}

export async function readConversationTaint(
  reader: DocumentReader,
  conversationId: ConversationId,
  context: Context,
): Promise<ReaderScope> {
  const snap = await reader.snapshot(PolTaintDoc, conversationId, context);
  return taintStateToScope(snap);
}

export async function applyConversationTaintScope(
  tx: Tx,
  conversationId: ConversationId,
  observedScope: ReaderScope,
): Promise<{ readonly previous: ReaderScope; readonly current: ReaderScope; readonly narrowedFromPublic: boolean }> {
  const draft = await tx.doc(PolTaintDoc, conversationId);
  const previous = taintStateToScope(draft);
  const current = intersectReaderScopes(previous, observedScope);
  const next = scopeToTaintState(current);
  draft.kind = next.kind;
  draft.dids = next.dids;
  draft.sources = next.sources;
  return {
    previous,
    current,
    narrowedFromPublic: previous.kind === "public" && current.kind === "readers",
  };
}

export async function observeRecordsInTx(
  tx: Tx,
  conversationId: ConversationId,
  records: readonly RecordScopeInput[],
): Promise<{ readonly previous: ReaderScope; readonly current: ReaderScope; readonly narrowedFromPublic: boolean }> {
  const draft = await tx.doc(PolTaintDoc, conversationId);
  const previous = taintStateToScope(draft);
  let current = previous;
  for (const record of records) {
    current = observeRecord(current, record);
  }
  const next = scopeToTaintState(current);
  draft.kind = next.kind;
  draft.dids = next.dids;
  draft.sources = next.sources;
  return {
    previous,
    current,
    narrowedFromPublic: previous.kind === "public" && current.kind === "readers",
  };
}

const DEFAULT_PUBLIC_EGRESS_TOOLS: ReadonlySet<string> = new Set([
  "web_search",
  "read_web_page",
  "fetch_url",
  "publish_city_notice",
  "publish_city_archive",
]);

export interface PolTaintExtensionOptions {
  readonly destinationOf?: (toolName: string, args: ToolHookCall["arguments"]) => "public" | ReadonlySet<string> | undefined;
  readonly tracker?: SessionTaintTracker;
}

export function createPolTaintExtension(options: PolTaintExtensionOptions = {}): Extension {
  return defineExtension({
    name: "pol.taint",
    hooks: [
      hook(ToolTask, {
        async beforeTool(call, api, context) {
          const scope = await readConversationTaint(api, api.conversationId, context);
          if (options.tracker) {
            options.tracker.hydrate(String(api.conversationId), scope);
          }
          if (scope.kind === "public") return undefined;
          const destination =
            options.destinationOf?.(call.name, call.arguments) ?? (DEFAULT_PUBLIC_EGRESS_TOOLS.has(call.name) ? "public" : undefined);
          if (!destination) return undefined;
          const decision = canFlowTo(scope, destination);
          if (!decision.ok) {
            return { block: decision.reason };
          }
          return undefined;
        },
      }),
    ],
  });
}

export interface PolQuotaExtensionOptions {
  readonly meter?: Meter;
  readonly ledger?: AiBudget;
  readonly payerOf?: (conversationId: ConversationId, meta: Readonly<PolSessionMetaState> | undefined) => string;
  readonly maxTokensPerJob?: number | (() => number);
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

export function createPolQuotaExtension(options: PolQuotaExtensionOptions = {}): Extension {
  const checkLimits = async (api: HookApi, context: Context): Promise<string | undefined> => {
    const meta = await api.snapshot(PolSessionMetaDoc, api.conversationId, context);
    const payer = options.payerOf ? options.payerOf(api.conversationId, meta) : meta?.owner || meta?.asker || "anonymous";
    try {
      if (options.meter) {
        options.meter.check(payer);
      }
      if (options.ledger && payer) {
        options.ledger.check(payer);
      }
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
        async beforeTool(_call, api, context) {
          const denied = await checkLimits(api, context);
          return denied ? { block: denied } : undefined;
        },
      }),
      hook(GenerationTask, {
        async afterResponse(message, api, context) {
          if (!options.meter) return;
          const total = Math.max(0, Math.trunc(message.usage.totalTokens || 0));
          if (total <= 0) return;
          const meta = await api.snapshot(PolSessionMetaDoc, api.conversationId, context);
          const payer = options.payerOf ? options.payerOf(api.conversationId, meta) : meta?.owner || meta?.asker || "anonymous";
          const costMicros = Math.max(0, Math.round((message.usage.cost?.total ?? 0) * 1_000_000));
          options.meter.add(payer, total, costMicros);
        },
      }),
    ],
  });
}

export interface PolGovernanceExtensionOptions {
  readonly storage?: Storage;
  readonly requiresApproval?: (call: ToolHookCall, meta: Readonly<PolSessionMetaState> | undefined) => boolean;
  readonly approvalTimeoutMs?: number;
  readonly onApprovalPark?: (info: {
    readonly conversationId: ConversationId;
    readonly taskId: TaskId;
    readonly callId: string;
    readonly toolName: string;
    readonly args: ToolHookCall["arguments"];
  }) => void | Promise<void>;
  readonly onApprovalWake?: (info: {
    readonly conversationId: ConversationId;
    readonly taskId: TaskId;
    readonly callId: string;
    readonly decision: PolApprovalDecision;
  }) => void | Promise<void>;
}

const CITY_PASS_CALL_BY_TOOL: Readonly<Record<string, { readonly service: string; readonly call: string }>> = {
  publish_city_notice: { service: "agent", call: "publish-notice" },
  publish_city_archive: { service: "agent", call: "publish-archive" },
};

const DEFAULT_FOREGROUND_APPROVAL_TOOLS: ReadonlySet<string> = new Set([
  "ask_owner",
  "skill_save",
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
                return { block: "invalid cap CID" };
              }
            }
            const verified = verifyStoredPass(options.storage, meta.city, meta.holder ?? "", capCid, api.now());
            if (!verified.ok || verified.giver !== meta.city) {
              return { block: verified.ok ? "cap/grant issuer or city mismatch" : verified.reason };
            }
            if (!passAllowsCall(verified.grant, passRequirement.service, passRequirement.call)) {
              return { block: `city cap/grant pass does not allow ${passRequirement.service}/${passRequirement.call}` };
            }
          }

          const needsApproval = options.requiresApproval
            ? options.requiresApproval(call, meta)
            : call.name === "ask_owner" || (meta?.foreground !== false && DEFAULT_FOREGROUND_APPROVAL_TOOLS.has(call.name));

          if (!needsApproval) return undefined;

          const signalState = await api.readSignal(PolApprovalSignal, call.id, context);
          if (!signalState) {
            await options.onApprovalPark?.({
              conversationId: api.conversationId,
              taskId: api.taskId,
              callId: call.id,
              toolName: call.name,
              args: call.arguments,
            });
            const until =
              options.approvalTimeoutMs && options.approvalTimeoutMs > 0 ? api.now() + Math.trunc(options.approvalTimeoutMs) : undefined;
            return {
              sleep: {
                signals: [PolApprovalSignal.key(call.id)],
                ...(until !== undefined ? { until } : {}),
              },
            };
          }

          if (!("value" in signalState)) {
            return { block: "Approval request expired before receiving a decision" };
          }

          const decision = signalState.value;
          await options.onApprovalWake?.({
            conversationId: api.conversationId,
            taskId: api.taskId,
            callId: call.id,
            decision,
          });

          if (!decision.allow) {
            return { block: decision.reason ?? `Owner rejected ${call.name}` };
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
            return { continue: continuation };
          }
          return undefined;
        },
      }),
    ],
  });
}

export interface BridgePolToolsOptions {
  readonly tools: readonly AgentTool[];
  readonly buildContext: (
    sessionKey: string,
    conversationId: ConversationId,
    meta: Readonly<PolSessionMetaState> | undefined,
    nowMs: number,
    signal?: AbortSignal,
  ) => ToolRunContext;
  readonly tracker?: SessionTaintTracker;
  readonly onRestrictEgress?: (conversationId: ConversationId, sessionKey: string) => void | Promise<void>;
  readonly deferPredicate?: (tool: AgentTool) => boolean;
}

export function bridgePolToolsToDurable(options: BridgePolToolsOptions): ToolRegistration[] {
  return options.tools.map((agentTool) =>
    defineTool({
      name: agentTool.name,
      description: agentTool.description,
      parameters: agentTool.parameters as Record<string, unknown>,
      ...(options.deferPredicate?.(agentTool) ? { deferred: true } : {}),
      async execute(args, api, context) {
        const sessionKey = String(api.conversationId);
        const meta = await api.snapshot(PolSessionMetaDoc, api.conversationId, context);
        const currentScope = await readConversationTaint(api, api.conversationId, context);
        if (options.tracker) {
          options.tracker.deleteSession(sessionKey);
          if (currentScope.kind === "readers") {
            options.tracker.hydrate(sessionKey, currentScope);
          }
        }
        const toolCtx = options.buildContext(sessionKey, api.conversationId, meta, api.now(), context.abortSignal);
        const rawArgs = (asObject(args) ?? {}) as Record<string, unknown>;
        const out = await agentTool.execute(rawArgs, toolCtx);
        if (options.tracker) {
          const afterScope = options.tracker.current(sessionKey);
          if (afterScope.kind === "readers") {
            const transition = await api.commit((tx) => applyConversationTaintScope(tx, api.conversationId, afterScope), context);
            if (transition.narrowedFromPublic) {
              await options.onRestrictEgress?.(api.conversationId, sessionKey);
            }
          }
        }
        const text = typeof out === "string" ? out : JSON.stringify(out);
        return {
          output: [{ type: "text", text }],
        };
      },
    }),
  );
}

export interface InstallPolDurableSuiteOptions {
  readonly registry: Registry;
  readonly images?: ImageProcessor;
  readonly codemodeSandbox?: CodemodeSandboxBase;
  readonly enableCodemode?: boolean;
  readonly enableToolSearch?: boolean;
  readonly taint?: PolTaintExtensionOptions;
  readonly quota?: PolQuotaExtensionOptions;
  readonly governance?: PolGovernanceExtensionOptions;
  readonly delivery?: PolDeliveryExtensionOptions;
  readonly extraExtensions?: readonly Extension[];
}

export function createPolPhotonImageProcessor(worker = true): Promise<ImageProcessor> {
  return createNodePhotonImages({ worker });
}

export function installPolDurableSuite(options: InstallPolDurableSuiteOptions): {
  readonly codemodeSandbox?: CodemodeSandboxBase;
} {
  options.registry.install(createCodingTools(options.images ? { images: options.images } : undefined));
  if (options.enableToolSearch !== false) {
    options.registry.install(createToolSearchExtension());
  }
  let codemodeSandbox: CodemodeSandboxBase | undefined;
  if (options.enableCodemode !== false) {
    codemodeSandbox = options.codemodeSandbox ?? new CodemodeSandbox();
    options.registry.install(createCodemodeExtension({ sandbox: codemodeSandbox }));
  }
  options.registry.install(createPolTaintExtension(options.taint));
  options.registry.install(createPolQuotaExtension(options.quota));
  options.registry.install(createPolGovernanceExtension(options.governance));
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
