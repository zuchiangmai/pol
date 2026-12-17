import type { CommandEffect } from "@pol/contract/outcome";
import type { AgentJobState, AgentScope, CityMemoryKind } from "@pol/contract/svc/agent";

export interface TurnAuthCtx {
  readonly city: string;
  readonly jobId: string;
  readonly scope: AgentScope;
  readonly ownerDid: string;
  readonly askerDid: string;
  readonly payerDid: string;
  readonly isCoordinator: boolean;
}

export interface EphemeralContext {
  readonly profile?: string;
  readonly notes?: readonly { readonly id: string; readonly text: string }[];
}

export interface EngineStartReq {
  readonly city: string;
  readonly scope: AgentScope;
  readonly ownerDid: string;
  readonly askerDid: string;
  readonly payerDid: string;
  readonly botId: string;
  readonly ask: string;
  readonly itemId?: string;
  readonly parentJobId?: string;
  readonly batchId?: string;
  readonly egressAllowlist?: readonly string[];
  readonly ephemeral?: EphemeralContext;
}

export interface EngineJobRef {
  readonly jobId: string;
  readonly state: AgentJobState;
}

export interface EngineMessage {
  readonly askerDid: string;
  readonly text: string;
  readonly ephemeral?: EphemeralContext;
}

export interface ApprovalDecision {
  readonly callId: string;
  readonly allow: boolean;
  readonly approverDid: string;
  readonly input?: string;
}

export interface EngineTrace {
  readonly usedMemoryIds: readonly string[];
  readonly vmAcquired: boolean;
  readonly vmUsedMs: number;
  readonly toolCalls: number;
  readonly costMicros: number;
}

export interface EngineSnapshot {
  readonly jobId: string;
  readonly ownerDid: string;
  readonly scope: AgentScope;
  readonly botId: string;
  readonly itemId?: string;
  readonly state: AgentJobState;
  readonly steps: number;
  readonly tokens: number;
  readonly model?: string;
  readonly text?: string;
  readonly draftText?: string;
  readonly stopReason?: string;
  readonly error?: string;
  readonly events: readonly { readonly seq: number; readonly kind: string; readonly at: number; readonly data: string }[];
  readonly pending?: { readonly callId: string; readonly tool: string; readonly input: string };
  readonly reconcile?: { readonly callId: string; readonly tool: string; readonly idempotencyKey: string };
  readonly trace: EngineTrace;
}

export interface AgentEngine {
  start(req: EngineStartReq): Promise<EngineJobRef>;
  say(jobId: string, msg: EngineMessage, mode: "steer" | "followup"): Promise<void>;
  approve(jobId: string, decision: ApprovalDecision): Promise<void>;
  stop(jobId: string, reason: string): Promise<void>;
  getSnapshot(jobId: string, afterSeq?: number): Promise<EngineSnapshot>;
  recoverOnBoot(): Promise<void>;
}

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly effect: CommandEffect;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface ToolCall {
  readonly callId: string;
  readonly name: string;
  readonly input: unknown;
}

export interface ApprovalPreview {
  readonly title: string;
  readonly summary: string;
  readonly input: string;
}

export type ToolInvocation =
  | { readonly kind: "ok"; readonly uiPayload: unknown; readonly modelSummary: string }
  | { readonly kind: "needs_approval"; readonly callId: string; readonly preview: ApprovalPreview }
  | { readonly kind: "denied"; readonly reason: string };

export interface ToolInvokeOptions {
  readonly approved?: { readonly approvedBy: string; readonly idempotencyKey: string };
  readonly signal?: AbortSignal;
}

export interface ToolPolicyBridge {
  listAvailableTools(ctx: TurnAuthCtx): Promise<readonly ToolDefinition[]>;
  invoke(ctx: TurnAuthCtx, call: ToolCall, opts?: ToolInvokeOptions): Promise<ToolInvocation>;
}

export interface MemoryScope {
  readonly slot: "city" | "personal";
  readonly city: string;
  readonly ownerDid: string;
}

export type MemoryMutation =
  | { readonly op: "add"; readonly kind: CityMemoryKind; readonly text: string; readonly sourceRef: string; readonly confirmed?: boolean }
  | {
      readonly op: "replace";
      readonly id: string;
      readonly expectedVersion: number;
      readonly text: string;
      readonly kind?: CityMemoryKind;
      readonly confirmed?: boolean;
    }
  | { readonly op: "remove"; readonly id: string; readonly expectedVersion: number }
  | { readonly op: "confirm"; readonly id: string; readonly expectedVersion: number };

export interface HotEntry {
  readonly id: string;
  readonly version: number;
  readonly kind: CityMemoryKind;
  readonly text: string;
  readonly confirmed: boolean;
}

export type MemoryMutationResult =
  | { readonly ok: true; readonly id: string; readonly version: number; readonly hotChars: number }
  | { readonly ok: false; readonly code: "conflict" | "missing" }
  | { readonly ok: false; readonly code: "denied"; readonly reason: string }
  | {
      readonly ok: false;
      readonly code: "budget_exceeded";
      readonly hotChars: number;
      readonly limit: number;
      readonly hot: readonly HotEntry[];
    };

export interface ColdHit {
  readonly id: string;
  readonly source: "memory" | "history";
  readonly snippet: string;
  readonly at: number;
  readonly score: number;
}

export interface MemorySlot {
  readonly id: "city" | "personal";
  resolveScope(ctx: TurnAuthCtx): MemoryScope | null;
  getFrozenHotBlock(scope: MemoryScope): Promise<{ readonly text: string; readonly ids: readonly string[] }>;
  mutate(scope: MemoryScope, op: MemoryMutation, actor: string): Promise<MemoryMutationResult>;
  searchCold?(scope: MemoryScope, query: string, limit: number): Promise<readonly ColdHit[]>;
}

export interface InputRef {
  readonly name: string;
  readonly mime: string;
  readonly cid?: string;
}

export interface SandboxHandle {
  readonly jobId: string;
  readonly vmName: string;
  readonly acquiredAt: number;
}

export interface CheckpointMeta {
  readonly seq: number;
  readonly bytes: number;
  readonly createdAt: number;
}

export interface LazySandboxPool {
  acquire(
    jobId: string,
    opts: { readonly egressAllowlist: readonly string[]; readonly inputs?: readonly InputRef[] },
  ): Promise<SandboxHandle>;
  checkpointAndPause(jobId: string): Promise<CheckpointMeta | null>;
  release(jobId: string): Promise<{ readonly vmUsedMs: number }>;
}
