import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Cursor, Harness, JsonObject, Storage as PiStorage } from "@earendil-works/pi-durable";
import type { AgentDeliverableKind, AgentJobState, AgentRoleId } from "@pol/contract/svc/agent";
import { AI_SUB_CAPABILITIES, type AiSubCapability, asArray, asObject, isAiCapabilityProfileId } from "@pol/svc-kit";
import type { CheckpointRecord } from "./checkpoints.ts";
import { cityPublications } from "./city-publication.ts";
import { PolSessionMetaDoc } from "./pi-extensions.ts";
import { AGENT_ROLE_IDS } from "./roles.ts";
import {
  type ActiveDelegationRecord,
  type AgentJobRow,
  type ApprovalDecisionRecord,
  type ApprovalWakeRecord,
  approvalDetails,
  type CheckpointStateSnapshot,
  type DelegationOriginRecord,
  type DeliverableBlobItem,
  type DeliverableItem,
  type DraftAttemptRecord,
  isTextRef,
  type LastTerminalRecord,
  type LinkedChildRecord,
  type LoadedThread,
  type OwnerQuestion,
  type PendingApproval,
  type PendingInputRecord,
  type PlanStepItem,
  type PlanStepStatus,
  type PriorApprovalResolution,
  parsePending,
  type ThreadMeta,
  type ThreadRowExtras,
  type TurnPublicationRecord,
} from "./store.ts";

export const PI_THREADS_MIGRATION_V1 = "pi_threads_v1";

interface MigratedClientAlias {
  readonly city: string;
  readonly asker: string;
  readonly holder: string;
  readonly cap: string;
  readonly clientId: string;
  readonly jobId: string;
  readonly digest: string;
  readonly createdAt: number;
}

interface MigratedDurableThread {
  readonly loaded: LoadedThread;
  readonly clients: readonly MigratedClientAlias[];
  readonly envelopes?: Readonly<Record<string, string>>;
  readonly markHistoryResetCity?: string;
}

interface DurableThreadsMigrationBatch {
  readonly threads: readonly MigratedDurableThread[];
  readonly hasLegacyJobDocs: boolean;
}

interface DecodedEventRow {
  readonly seq: number;
  readonly kind: string;
  readonly at: number;
  readonly data: string;
  readonly payload: Record<string, unknown>;
  readonly requestId?: string;
}

interface RawDurableThreadDoc {
  readonly key: string;
  readonly timeline: ConversationId;
  readonly archive?: ConversationId;
  readonly previous: readonly ConversationId[];
  readonly state: Record<string, unknown>;
  readonly fromLegacyJobDoc: boolean;
}

const VALID_JOB_STATES: ReadonlySet<string> = new Set(["queued", "running", "waiting_approval", "done", "stopped", "failed"]);
const VALID_PLAN_STATUSES: ReadonlySet<string> = new Set(["pending", "in_progress", "done", "skipped"]);
const VALID_DELIVERABLE_KINDS: ReadonlySet<string> = new Set([
  "post_article",
  "archive_batch",
  "bulletin_notice",
  "report",
  "plugin_actions",
]);

function isJsonValue(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === "object") {
    return Object.values(value).every((v) => v === undefined || isJsonValue(v));
  }
  return false;
}

function asJsonObject(value: unknown): JsonObject | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (!isJsonValue(value)) return undefined;
  const copy: JsonObject = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) copy[k] = structuredClone(v) as JsonObject[string];
  }
  return copy;
}

function parseRole(raw: unknown): AgentRoleId {
  if (typeof raw === "string" && (AGENT_ROLE_IDS as readonly string[]).includes(raw)) {
    return raw as AgentRoleId;
  }
  return "general";
}

function parseJobState(raw: unknown): AgentJobState {
  if (typeof raw === "string" && VALID_JOB_STATES.has(raw)) {
    return raw as AgentJobState;
  }
  return "stopped";
}

function parsePlanSteps(raw: unknown): PlanStepItem[] {
  const arr = asArray(raw);
  if (!arr) return [];
  const out: PlanStepItem[] = [];
  for (const item of arr) {
    const obj = asObject(item);
    if (!obj || typeof obj.title !== "string") continue;
    const status: PlanStepStatus =
      typeof obj.status === "string" && VALID_PLAN_STATUSES.has(obj.status) ? (obj.status as PlanStepStatus) : "pending";
    out.push({ title: obj.title, status });
  }
  return out;
}

function parseDeliverables(raw: unknown): DeliverableItem[] {
  const arr = asArray(raw);
  if (!arr) return [];
  const out: DeliverableItem[] = [];
  for (const item of arr) {
    const obj = asObject(item);
    if (
      !obj ||
      typeof obj.id !== "string" ||
      typeof obj.kind !== "string" ||
      !VALID_DELIVERABLE_KINDS.has(obj.kind) ||
      typeof obj.title !== "string" ||
      typeof obj.summary !== "string" ||
      typeof obj.body !== "string"
    ) {
      continue;
    }
    const rawBlobs = asArray(obj.blobs);
    const blobs: DeliverableBlobItem[] = [];
    if (rawBlobs) {
      for (const b of rawBlobs) {
        const bo = asObject(b);
        if (!bo || typeof bo.path !== "string" || typeof bo.cid !== "string" || typeof bo.mime !== "string") continue;
        blobs.push({
          path: bo.path,
          cid: bo.cid,
          mime: bo.mime,
          size: Math.max(0, Math.trunc(Number(bo.size ?? 0))),
          ...(typeof bo.alt === "string" ? { alt: bo.alt } : {}),
        });
      }
    }
    out.push({
      id: obj.id,
      kind: obj.kind as AgentDeliverableKind,
      title: obj.title,
      summary: obj.summary,
      body: obj.body,
      createdAt: Number.isFinite(Number(obj.createdAt)) ? Math.trunc(Number(obj.createdAt)) : 0,
      ...(blobs.length > 0 ? { blobs } : {}),
    });
  }
  return out;
}

function parseCheckpoints(raw: unknown): CheckpointRecord[] {
  const arr = asArray(raw);
  if (!arr) return [];
  const out: CheckpointRecord[] = [];
  for (const item of arr) {
    const obj = asObject(item);
    if (!obj || typeof obj.seq !== "number" || obj.seq < 1 || typeof obj.label !== "string") continue;
    out.push({
      seq: Math.trunc(obj.seq),
      label: obj.label,
      createdAt: Number.isFinite(Number(obj.createdAt)) ? Math.trunc(Number(obj.createdAt)) : 0,
      bytes: Math.max(0, Math.trunc(Number(obj.bytes ?? 0))),
      sha256: typeof obj.sha256 === "string" ? obj.sha256 : "",
    });
  }
  return out;
}

function parseQuestion(raw: unknown): OwnerQuestion | undefined {
  const obj = asObject(raw);
  if (!obj || typeof obj.callId !== "string" || typeof obj.prompt !== "string") return undefined;
  const options = (asArray(obj.options) ?? []).filter((item): item is string => typeof item === "string");
  return { callId: obj.callId, prompt: obj.prompt, options };
}

function parseDispatch(raw: unknown): AgentJobRow["dispatch"] {
  const obj = asObject(raw);
  if (!obj) return undefined;
  if (obj.kind === "editorial" && typeof obj.initiator === "string") {
    return { kind: "editorial", initiator: obj.initiator };
  }
  if (obj.kind === "evidence" && typeof obj.agentId === "string" && typeof obj.room === "boolean") {
    const rawPractice = asObject(obj.practice);
    const practiceFormat: "record" | "report" | undefined =
      rawPractice?.format === "record" ? "record" : rawPractice?.format === "report" ? "report" : undefined;
    const practice =
      rawPractice && practiceFormat !== undefined && typeof rawPractice.revision === "number" && typeof rawPractice.version === "string"
        ? {
            ...(typeof rawPractice.standalone === "boolean" ? { standalone: rawPractice.standalone } : {}),
            format: practiceFormat,
            revision: Math.trunc(rawPractice.revision),
            version: rawPractice.version,
          }
        : undefined;
    return {
      kind: "evidence",
      ...(typeof obj.local === "boolean" ? { local: obj.local } : {}),
      ...(typeof obj.review === "boolean" ? { review: obj.review } : {}),
      ...(typeof obj.feed === "boolean" ? { feed: obj.feed } : {}),
      ...(practice ? { practice } : {}),
      agentId: obj.agentId,
      room: obj.room,
      ...(typeof obj.replyBot === "string" && obj.replyBot ? { replyBot: obj.replyBot } : {}),
      ...(typeof obj.budgetMicros === "number" && Number.isFinite(obj.budgetMicros) ? { budgetMicros: Math.trunc(obj.budgetMicros) } : {}),
    };
  }
  return undefined;
}

function parseAttachments(raw: unknown): PendingInputRecord["attachments"] {
  const arr = asArray(raw);
  if (!arr || arr.length === 0) return undefined;
  const out: Array<{ readonly name: string; readonly mime: string; readonly size?: number; readonly cid?: string }> = [];
  for (const item of arr) {
    if (typeof item === "string" && item.trim()) {
      const trimmed = item.trim();
      const base = trimmed.split("/").at(-1) || trimmed;
      out.push({ name: base, mime: "application/octet-stream" });
      continue;
    }
    const obj = asObject(item);
    if (!obj || typeof obj.name !== "string" || !obj.name.trim()) continue;
    out.push({
      name: obj.name.trim(),
      mime: typeof obj.mime === "string" && obj.mime.trim() ? obj.mime.trim() : "application/octet-stream",
      ...(typeof obj.size === "number" && Number.isFinite(obj.size) ? { size: Math.trunc(obj.size) } : {}),
      ...(typeof obj.cid === "string" && obj.cid.trim() ? { cid: obj.cid.trim() } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function readEnvelopesMap(raw: unknown): Record<string, string> | undefined {
  const obj = asObject(raw);
  if (!obj) return undefined;
  let out: Record<string, string> | undefined;
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") {
      out ??= {};
      out[k] = v;
    }
  }
  return out;
}

async function decodeAndReconstruct(storage: PiStorage, docSpec: RawDurableThreadDoc): Promise<MigratedDurableThread | undefined> {
  const { key, timeline, archive, previous, fromLegacyJobDoc } = docSpec;
  const stateObj = structuredClone(docSpec.state);
  const rawJobCheck = asObject(stateObj.job);
  if (!rawJobCheck) return undefined;

  const entriesById = new Map<number, DecodedEventRow>();
  const rows: DecodedEventRow[] = [];
  const sources = new Set<ConversationId>([timeline, ...previous]);
  const ordered = [...sources].reverse();
  if (archive !== undefined && !sources.has(archive)) ordered.unshift(archive);

  let timelineHasNativeEntries = false;
  const latestStatusEntryByState = new Map<"done" | "stopped" | "failed", number>();
  const checkpointEntryIdBySeq = new Map<number, number>();

  for (const conversationId of ordered) {
    let cursor: Cursor | undefined;
    do {
      const page = await storage.scanEntries({ conversationId, order: "ascending" }, 128, cursor, BACKGROUND_CONTEXT);
      for (const entry of page.items) {
        if (entry.conversationId !== conversationId) continue;
        const entryNum = Number(entry.id);
        const dataObj = asObject(entry.data);
        const isDisplay = sources.has(conversationId) && entry.kind === "pol.display" && dataObj?.key === key;
        const isLegacyEv = conversationId === archive && entry.kind === "pol.job.event";
        if (isDisplay || isLegacyEv) {
          if (!dataObj || typeof dataObj.seq !== "number" || typeof dataObj.kind !== "string") continue;
          const payload = asObject(dataObj.payload) ?? {};
          const requestId = typeof dataObj.requestId === "string" && dataObj.requestId ? dataObj.requestId : undefined;
          const row: DecodedEventRow = {
            seq: Math.trunc(dataObj.seq),
            kind: dataObj.kind,
            at: Number.isFinite(Number(dataObj.at)) ? Math.trunc(Number(dataObj.at)) : 0,
            data: JSON.stringify(payload),
            payload,
            ...(requestId !== undefined ? { requestId } : {}),
          };
          rows.push(row);
          entriesById.set(entryNum, row);
          continue;
        }
        if (conversationId === timeline) {
          timelineHasNativeEntries = true;
          if (entry.kind === "pol.status" && dataObj) {
            const st = dataObj.state;
            if (st === "done" || st === "stopped" || st === "failed") {
              latestStatusEntryByState.set(st, entryNum);
            }
          } else if (entry.kind === "pol.checkpoint" && dataObj && typeof dataObj.seq === "number") {
            checkpointEntryIdBySeq.set(Math.trunc(dataObj.seq), entryNum);
          }
        }
      }
      cursor = page.next;
    } while (cursor !== undefined);
  }

  rows.sort((a, b) => a.seq - b.seq);

  const readRef = (id: number, expectedKind: string, field?: string): unknown => {
    const row = entriesById.get(id);
    if (!row || row.kind !== expectedKind) return undefined;
    return field ? row.payload[field] : row.payload;
  };

  const unpack = (target: Record<string, unknown>): void => {
    if (typeof target.ask === "number") {
      const val = readRef(target.ask, "user", "text");
      if (val !== undefined) target.ask = val;
    }
    if (typeof target.pending === "number") {
      const val = readRef(target.pending, "approval_req");
      if (val !== undefined) target.pending = val;
    }
    if (typeof target.plan === "number") {
      const val = readRef(target.plan, "plan", "steps");
      if (val !== undefined) target.plan = val;
    }
    if (typeof target.error === "number") {
      const val = readRef(target.error, "error", "error");
      if (val !== undefined) target.error = val;
    }
    if (typeof target.stopReason === "number") {
      const refKind = target.state === "failed" ? "error" : "stopped";
      const refField = target.state === "failed" ? "error" : "reason";
      const val = readRef(target.stopReason, refKind, refField);
      if (val !== undefined) target.stopReason = val;
    }
    if (Array.isArray(target.deliverables)) {
      target.deliverables = target.deliverables.map((item) => {
        if (typeof item !== "number") return item;
        return readRef(item, "deliverable") ?? item;
      });
    }
  };

  const rawJob = asObject(stateObj.job);
  if (!rawJob) return undefined;
  if (typeof rawJob.id === "string" && rawJob.id !== key) return undefined;
  unpack(rawJob);

  const rawCheckpoints = Array.isArray(stateObj.checkpoints) ? stateObj.checkpoints : [];
  for (const cp of rawCheckpoints) {
    const cpObj = asObject(cp);
    const cpState = asObject(cpObj?.state);
    if (cpState) unpack(cpState);
  }

  const city = typeof rawJob.city === "string" ? rawJob.city.trim() : "";
  const asker = typeof rawJob.asker === "string" ? rawJob.asker.trim() : "";
  const owner = typeof rawJob.owner === "string" && rawJob.owner.trim() ? rawJob.owner.trim() : asker;
  const payer = typeof rawJob.payer === "string" && rawJob.payer.trim() ? rawJob.payer.trim() : owner || asker;
  if (!city || !asker || !owner) return undefined;

  let timelineMetaMatchesJob = false;
  if (typeof rawJob.conversationId !== "number") {
    const metaRec = await storage.findDocument(
      { kind: PolSessionMetaDoc.definition.kind, scope: { kind: "conversation", conversationId: timeline } },
      "current",
      BACKGROUND_CONTEXT,
    );
    const metaDoc = metaRec ? await storage.document(metaRec.id, "current", BACKGROUND_CONTEXT) : undefined;
    if (metaDoc?.value?.jobId === key) timelineMetaMatchesJob = true;
  }

  const resolvedConvId =
    typeof rawJob.conversationId === "number" && Number.isSafeInteger(rawJob.conversationId) && rawJob.conversationId > 0
      ? rawJob.conversationId
      : timelineHasNativeEntries || timelineMetaMatchesJob
        ? Number(timeline)
        : undefined;

  const askText = typeof rawJob.ask === "string" ? rawJob.ask : "";
  let turnEpoch = 0;
  let turnInputs: PendingInputRecord[] = [];
  let turnStartSeq: number | undefined;
  let firstNonUserAction: string | undefined;
  let hasBackgroundOrigin = false;
  let hasCompletedTurn = false;
  let hasUserAttachments = false;
  let hasUserInput = false;
  let ownerRequestParts: string[] = askText.trim() ? [askText.trim()] : [];
  let ownerRequestEnded = false;
  let turnAsk: string | undefined = askText || undefined;
  let turnDeliverableIds: string[] = [];
  let latestReply: string | undefined;
  let turnPublications: TurnPublicationRecord[] = [];
  let resolvedApprovals: PriorApprovalResolution[] = [];
  let turnHistory: Array<{ minSeq: number; maxSeq: number; state: "done" | "stopped" | "failed" }> = [];
  let lastTerminal: LastTerminalRecord | undefined;
  let stoppedByUserAt: number | undefined;
  let stoppedAtEpoch: number | undefined;
  let errorKind: string | undefined;
  let parentJobId: string | undefined;
  let lastRoutineJson: string | undefined;
  let lastRoutineAt: number | undefined;
  let recapTrigger: string | undefined;
  let recapTriggerAt: number | undefined;
  let recapRevision = 0;
  let recapVerified = false;
  const recapHistory: Array<{ id: string; from: readonly string[]; at: number }> = [];
  let recapEdits: string[] = [];
  const ckptRecapRev = new Map<number, number>();
  let draftAttempts: DraftAttemptRecord[] = [];
  let draftAttemptSeq = 0;
  let delegationOrigin: DelegationOriginRecord | undefined;
  let activeDelegation: ActiveDelegationRecord | undefined;
  const linkedChildren: LinkedChildRecord[] = [];
  const reportedDelegations: Array<{ job: string; seq: number; at: number }> = [];
  const peerAnswers: JsonObject[] = [];
  let lastToolCall: { seq: number; tool: string; callId: string } | undefined;
  const pendingMatWait = new Map<string, { callId: string; received: boolean; answered: boolean }>();
  let lastApprovalReqAt: number | undefined;
  let lastApprovalPending: PendingApproval | undefined;

  for (const ev of rows) {
    const { payload } = ev;
    if (firstNonUserAction === undefined && ev.kind !== "user" && ev.kind !== "steer" && ev.kind !== "checkpoint") {
      firstNonUserAction = ev.kind;
      if (ev.kind === "routine") hasBackgroundOrigin = true;
    }

    switch (ev.kind) {
      case "user":
      case "steer": {
        turnEpoch += 1;
        const text = typeof payload.text === "string" ? payload.text : "";
        const whenBusy = payload.whenBusy === "followUp" || payload.whenBusy === "steer" ? payload.whenBusy : undefined;
        const uiLang = typeof payload.uiLang === "string" && payload.uiLang ? payload.uiLang : undefined;
        const resumeSeq = typeof payload.resumeSeq === "number" ? Math.trunc(payload.resumeSeq) : undefined;
        const restoredSeq = typeof payload.restoredSeq === "number" ? Math.trunc(payload.restoredSeq) : undefined;
        const evBot = typeof payload.bot === "string" && payload.bot ? payload.bot : undefined;
        const delegated = payload.delegated === true ? true : undefined;
        const inChat = typeof payload.inChat === "boolean" ? payload.inChat : undefined;
        const localContext = asJsonObject(payload.localContext);
        const attachments = parseAttachments(payload.attachments);
        const rec: PendingInputRecord = {
          seq: ev.seq,
          kind: ev.kind,
          text,
          ...(whenBusy !== undefined ? { whenBusy } : {}),
          ...(uiLang !== undefined ? { uiLang } : {}),
          ...(ev.requestId !== undefined ? { requestId: ev.requestId } : {}),
          ...(resumeSeq !== undefined ? { resumeSeq } : {}),
          ...(restoredSeq !== undefined ? { restoredSeq } : {}),
          ...(evBot !== undefined ? { bot: evBot } : {}),
          ...(delegated ? { delegated: true } : {}),
          ...(attachments ? { attachments } : {}),
          ...(localContext ? { localContext } : {}),
          ...(inChat !== undefined ? { inChat } : {}),
          at: ev.at,
        };
        const resetTurn = ev.kind === "user" && resumeSeq === undefined && (turnInputs.length === 0 || ownerRequestEnded);
        if (resetTurn) {
          turnInputs = [rec];
          turnStartSeq = ev.seq;
          turnPublications = [];
          activeDelegation = undefined;
          if (text.trim()) {
            turnAsk = text;
            turnDeliverableIds = [];
          }
        } else {
          turnInputs = [...turnInputs.slice(-63), rec];
          turnStartSeq ??= ev.seq;
        }
        latestReply = undefined;
        if (resumeSeq !== undefined) {
          ownerRequestEnded = false;
        } else if (text.trim()) {
          const trimmed = text.trim();
          ownerRequestParts = (ownerRequestEnded ? [trimmed] : [...ownerRequestParts, trimmed]).slice(-32);
          ownerRequestEnded = false;
        }
        if (ev.kind === "user") {
          hasUserInput = true;
          pendingMatWait.clear();
        }
        if (attachments?.length) hasUserAttachments = true;
        if (ev.seq > 1 && resumeSeq === undefined && text.trim()) {
          recapEdits = [...recapEdits, text].slice(-16);
        }
        break;
      }
      case "routine": {
        turnEpoch += 1;
        latestReply = undefined;
        lastRoutineJson = ev.data;
        lastRoutineAt = ev.at;
        const recapObj = asObject(payload.recap);
        const hasRecap = recapObj?.id != null;
        const waitingObj = asObject(payload.waitingFor);
        const hasWait = Boolean(waitingObj);
        if (hasRecap || hasWait) {
          recapTrigger = ev.data;
          recapTriggerAt = ev.at;
          recapVerified = false;
          draftAttempts = [];
          if (hasRecap && payload.waitingFor === undefined && recapObj) {
            recapRevision += 1;
            const from = (asArray(recapObj.from) ?? []).filter((x): x is string => typeof x === "string");
            recapHistory.push({ id: String(recapObj.id), from, at: ev.at });
          }
        }
        if (typeof payload.parentJob === "string" && payload.parentJob) {
          parentJobId = payload.parentJob;
        }
        if (payload.manual === true && payload.followUp === true && typeof payload.parentJob === "string") {
          const waitingStatus = typeof waitingObj?.status === "string" ? waitingObj.status : undefined;
          const sameWaiting =
            waitingStatus !== undefined &&
            delegationOrigin?.parentJob === payload.parentJob &&
            delegationOrigin.waitingStatus === waitingStatus;
          const originSeq = sameWaiting && delegationOrigin ? delegationOrigin.seq : ev.seq;
          const firstRoutineSeq = delegationOrigin?.firstRoutineSeq ?? ev.seq;
          const peerWork = asJsonObject(payload.peerWork);
          delegationOrigin = {
            parentJob: payload.parentJob,
            manual: true,
            followUp: true,
            ...(payload.article ? { article: true } : {}),
            ...(waitingStatus !== undefined ? { waitingStatus } : {}),
            seq: originSeq,
            firstRoutineSeq,
            ...(peerWork ? { peerWork } : {}),
            at: ev.at,
          };
        }
        break;
      }
      case "delegation": {
        if (typeof payload.child === "string" && payload.child.trim()) {
          turnEpoch += 1;
          const childId = payload.child.trim();
          linkedChildren.push({ child: childId, at: ev.at, turnSeq: turnEpoch });
          if (
            lastToolCall &&
            lastToolCall.seq === ev.seq - 1 &&
            (lastToolCall.tool === "event_materials" || lastToolCall.tool === "pol_event_materials")
          ) {
            pendingMatWait.set(childId, { callId: lastToolCall.callId, received: false, answered: false });
          }
        }
        const peerAns = asJsonObject(payload.peerAnswer);
        if (peerAns) {
          peerAnswers.push(peerAns);
        }
        const delObj = asObject(payload.delegation);
        if (delObj && typeof delObj.job === "string" && typeof delObj.seq === "number") {
          turnEpoch += 1;
          const delJob = delObj.job;
          const delSeq = Math.trunc(delObj.seq);
          const text =
            typeof payload.text === "string"
              ? payload.text
              : "A delegated task has an update. Follow the owner's latest instructions in this conversation.";
          turnInputs = [{ seq: ev.seq, kind: "delegation", text, at: ev.at }];
          turnStartSeq = ev.seq;
          turnPublications = [];
          const peers = asJsonObject(payload.peers);
          activeDelegation = {
            job: delJob,
            seq: delSeq,
            ...(peers ? { peers } : {}),
            at: ev.at,
          };
          reportedDelegations.push({ job: delJob, seq: delSeq, at: ev.at });
          pendingMatWait.clear();
        }
        break;
      }
      case "tool_call": {
        const tool = typeof payload.tool === "string" ? payload.tool : "";
        const callId = typeof payload.callId === "string" ? payload.callId : "";
        if (tool && callId) {
          lastToolCall = { seq: ev.seq, tool, callId };
          if (tool === "deliver_draft" || tool === "pol_deliver_draft") {
            draftAttemptSeq += 1;
            const args = asObject(payload.input) ?? asObject(payload.args);
            const conv = typeof payload.durableConversation === "number" ? Math.trunc(payload.durableConversation) : undefined;
            const rec: DraftAttemptRecord = {
              seq: draftAttemptSeq,
              callId,
              ...(conv !== undefined ? { durableConversation: conv } : {}),
              ...(typeof payload.entryId === "number" ? { callEntryId: Math.trunc(payload.entryId) } : {}),
              ...(typeof args?.kind === "string" ? { inputKind: args.kind } : {}),
              ...(typeof args?.title === "string" ? { title: args.title } : {}),
              ...(args?.body !== undefined ? { body: args.body } : {}),
              at: ev.at,
            };
            draftAttempts = [...draftAttempts.filter((item) => item.callId !== callId).slice(-31), rec];
          }
        }
        break;
      }
      case "tool_result": {
        const tool = typeof payload.tool === "string" ? payload.tool : "";
        const callId = typeof payload.callId === "string" ? payload.callId : "";
        if (callId) {
          for (const wait of pendingMatWait.values()) {
            if (wait.callId === callId && (tool === "event_materials" || tool === "pol_event_materials") && !payload.isError) {
              wait.received = true;
            }
          }
          if (tool === "deliver_draft" || tool === "pol_deliver_draft") {
            const idx = draftAttempts.findLastIndex((item) => item.callId === callId);
            if (idx >= 0) {
              const prev = draftAttempts[idx];
              if (prev) {
                const resObj = asObject(payload.result);
                const conv = typeof payload.durableConversation === "number" ? Math.trunc(payload.durableConversation) : undefined;
                draftAttempts[idx] = {
                  ...prev,
                  ...(conv !== undefined ? { durableConversation: conv } : {}),
                  ...(typeof payload.entryId === "number" ? { resultEntryId: Math.trunc(payload.entryId) } : {}),
                  ...(typeof payload.isError === "boolean" ? { isError: payload.isError } : {}),
                  ...(typeof resObj?.error === "string" ? { resultError: resObj.error } : {}),
                };
              }
            }
          }
          if (cityPublications.has(tool)) {
            const resObj = asObject(payload.result);
            turnPublications = [
              ...turnPublications.slice(-31),
              {
                kind: "tool_result",
                callId,
                tool,
                published: !payload.isError && (payload.published === true || resObj?.published === true),
              },
            ];
          }
        }
        break;
      }
      case "assistant": {
        if (payload.verified === true) {
          for (const wait of pendingMatWait.values()) {
            if (wait.received) wait.answered = true;
          }
          if (typeof payload.text === "string" && payload.text.trim()) {
            latestReply = payload.text.trim().slice(0, 4000);
          }
        }
        break;
      }
      case "approval_req": {
        turnEpoch += 1;
        lastApprovalReqAt = ev.at;
        lastApprovalPending = parsePending(ev.data);
        break;
      }
      case "approval_res": {
        const callId = typeof payload.callId === "string" ? payload.callId : "";
        let tool = typeof payload.tool === "string" ? payload.tool : undefined;
        if (tool === undefined && lastApprovalPending?.callId === callId) {
          tool = lastApprovalPending.tool;
        }
        if (callId) {
          const allow = payload.allow === true;
          const skipped = payload.skipped === true;
          const answer = typeof payload.answer === "string" ? payload.answer : undefined;
          const decisionDigest = typeof payload.decisionDigest === "string" ? payload.decisionDigest : undefined;
          resolvedApprovals = [
            ...resolvedApprovals.slice(-15),
            {
              callId,
              ...(tool !== undefined ? { tool } : {}),
              allow,
              ...(skipped ? { skipped: true } : {}),
              ...(answer !== undefined ? { answer } : {}),
              ...(decisionDigest !== undefined ? { decisionDigest } : {}),
              ...(lastApprovalReqAt !== undefined ? { requestedAt: lastApprovalReqAt } : {}),
              seq: ev.seq,
              at: ev.at,
            },
          ];
          if (tool === "ask_owner" && answer?.trim()) {
            const trimmed = answer.trim();
            ownerRequestParts = (ownerRequestEnded ? [trimmed] : [...ownerRequestParts, trimmed]).slice(-32);
            ownerRequestEnded = false;
          }
          if (tool && cityPublications.has(tool)) {
            turnPublications = [...turnPublications.slice(-31), { kind: "approval_res", callId, tool, allow }];
          }
        }
        break;
      }
      case "deliverable": {
        if (typeof payload.id === "string" && !turnDeliverableIds.includes(payload.id)) {
          turnDeliverableIds.push(payload.id);
        }
        if (lastTerminal?.state === "stopped" && lastTerminal.reason === "wall time limit reached") {
          lastTerminal = { ...lastTerminal, deliveredAfterStop: true, lateDraft: false };
        }
        break;
      }
      case "checkpoint": {
        if (typeof payload.seq === "number") {
          const cpSeq = Math.trunc(payload.seq);
          ckptRecapRev.set(cpSeq, recapRevision);
          if (
            lastTerminal?.state === "stopped" &&
            lastTerminal.reason === "wall time limit reached" &&
            lastTerminal.deliveredAfterStop === true
          ) {
            lastTerminal = { ...lastTerminal, lateDraft: true, lateCheckpointSeq: cpSeq };
          }
        }
        if (typeof payload.restoredSeq === "number") {
          turnEpoch += 1;
        }
        break;
      }
      case "done":
      case "stopped":
      case "error": {
        turnEpoch += 1;
        const termState: "done" | "stopped" | "failed" = ev.kind === "error" ? "failed" : ev.kind;
        if (termState === "done") {
          hasCompletedTurn = true;
          if (payload.verified === true) {
            recapVerified = true;
            for (const [childId, wait] of pendingMatWait) {
              if (!wait.answered) continue;
              for (let i = 0; i < linkedChildren.length; i++) {
                const item = linkedChildren[i];
                if (item && item.child === childId) {
                  linkedChildren[i] = { ...item, answeredDraftWait: true };
                }
              }
            }
          }
        }
        pendingMatWait.clear();
        if (termState === "stopped" && payload.reason === "stopped by user") {
          stoppedByUserAt = ev.at;
          stoppedAtEpoch = turnEpoch;
        }
        if (termState === "failed") {
          errorKind = typeof payload.kind === "string" && payload.kind.trim() ? payload.kind.trim() : undefined;
        } else {
          errorKind = undefined;
        }
        const prevUnresolvedApproval =
          lastApprovalPending !== undefined && !resolvedApprovals.some((r) => r.callId === lastApprovalPending?.callId);
        const prevSkipped = termState === "stopped" && resolvedApprovals.at(-1)?.skipped === true;
        const resumable = termState !== "done" && !prevUnresolvedApproval && !prevSkipped;
        const reason =
          termState === "stopped"
            ? typeof payload.reason === "string"
              ? payload.reason
              : undefined
            : termState === "failed"
              ? typeof payload.error === "string"
                ? payload.error
                : undefined
              : undefined;
        lastTerminal = {
          state: termState,
          seq: ev.seq,
          ...(reason !== undefined ? { reason } : {}),
          ...(termState === "done" && payload.verified === true ? { verified: true } : {}),
          resumable,
          at: ev.at,
        };
        const minSeq = turnStartSeq ?? ev.seq;
        turnHistory = [...turnHistory.slice(-31), { minSeq, maxSeq: Math.max(minSeq, ev.seq - 1), state: termState }];
        ownerRequestEnded = true;
        lastApprovalPending = undefined;
        break;
      }
    }
  }

  if (lastTerminal) {
    const statusEntryId = latestStatusEntryByState.get(lastTerminal.state);
    const lateEntryId =
      lastTerminal.lateDraft && lastTerminal.lateCheckpointSeq !== undefined
        ? checkpointEntryIdBySeq.get(lastTerminal.lateCheckpointSeq)
        : undefined;
    lastTerminal = {
      ...lastTerminal,
      ...(statusEntryId !== undefined ? { entryId: statusEntryId } : {}),
      ...(lateEntryId !== undefined ? { lateEntryId } : {}),
    };
  }

  let approvalWake: ApprovalWakeRecord | undefined;
  const approvalSeq = Math.max(0, Math.trunc(Number(stateObj.approvalSeq ?? 0)));
  if (approvalSeq > 0) {
    const reqEv = rows.find((r) => r.seq === approvalSeq);
    const savedPending = reqEv?.kind === "approval_req" ? parsePending(reqEv.data) : undefined;
    if (savedPending && reqEv) {
      let active = true;
      let decision: ApprovalDecisionRecord | undefined;
      let stale = false;
      let delegated = false;
      for (const tailEv of rows) {
        if (tailEv.seq <= approvalSeq) continue;
        if (tailEv.kind === "done" || tailEv.kind === "stopped" || tailEv.kind === "error") {
          active = false;
          break;
        }
        if (tailEv.kind === "approval_res") {
          const cand = tailEv.payload;
          if (
            cand.callId !== savedPending.callId ||
            (cand.tool !== undefined && cand.tool !== savedPending.tool) ||
            cand.skipped === true ||
            typeof cand.allow !== "boolean"
          ) {
            active = false;
            break;
          }
          const ready = asJsonObject(cand.ready);
          decision = {
            callId: savedPending.callId,
            ...(typeof cand.tool === "string" ? { tool: cand.tool } : {}),
            allow: cand.allow,
            ...(typeof cand.approver === "string" ? { approver: cand.approver } : {}),
            ...(typeof cand.decisionDigest === "string" ? { decisionDigest: cand.decisionDigest } : {}),
            ...(typeof cand.answer === "string" ? { answer: cand.answer } : {}),
            ...(ready ? { ready } : {}),
            ...(cand.revised === true ? { revised: true } : {}),
            ...(cand.delegated === true ? { delegated: true } : {}),
            ...(tailEv.requestId !== undefined ? { requestId: tailEv.requestId } : {}),
            seq: tailEv.seq,
            at: tailEv.at,
          };
        } else if (!decision && (tailEv.kind === "user" || tailEv.kind === "steer")) {
          stale = true;
          delegated = delegated || tailEv.payload.delegated === true;
        } else if (decision && tailEv.kind === "tool_result") {
          const call = tailEv.payload.callId;
          if (typeof call === "string" && (call === savedPending.callId || call === savedPending.signalCallId)) {
            active = false;
            break;
          }
        }
      }
      if (active) {
        const overrideInput = typeof stateObj.approvalInput === "string" ? stateObj.approvalInput : undefined;
        approvalWake = {
          pending: savedPending,
          approvalSeq,
          requestedAt: reqEv.at,
          ...(decision ? { decision } : {}),
          ...(overrideInput !== undefined ? { overrideInput } : {}),
          ...(stale ? { stale: true } : {}),
          ...(delegated ? { delegated: true } : {}),
        };
      }
    }
  }

  const checkpointStates: Array<{ seq: number; recapRevision?: number; state: CheckpointStateSnapshot }> = [];
  for (const cp of rawCheckpoints) {
    const cpObj = asObject(cp);
    const cpState = asObject(cpObj?.state);
    if (!cpObj || typeof cpObj.seq !== "number" || cpObj.seq < 1 || !cpState) continue;
    const seq = Math.trunc(cpObj.seq);
    const snap: CheckpointStateSnapshot = {
      ...(typeof cpState.conversationId === "number" ? { conversationId: Math.trunc(cpState.conversationId) } : {}),
      ...(typeof cpState.entryId === "number" ? { entryId: Math.trunc(cpState.entryId) } : {}),
      plan: parsePlanSteps(cpState.plan),
      deliverables: parseDeliverables(cpState.deliverables),
      ...(typeof cpState.text === "string" ? { text: cpState.text } : {}),
      ...(isTextRef(cpState.textRef)
        ? { textRef: { conversationId: Number(cpState.textRef.conversationId), entryId: Number(cpState.textRef.entryId) } }
        : {}),
      workspaceArchive: Boolean(cpState.workspaceArchive),
      ...(cpState.workspaceSeq === null
        ? { workspaceSeq: null }
        : typeof cpState.workspaceSeq === "number"
          ? { workspaceSeq: Math.trunc(cpState.workspaceSeq) }
          : {}),
      ...(cpState.workspaceUnavailable === true ? { workspaceUnavailable: true } : {}),
    };
    checkpointStates.push({ seq, recapRevision: ckptRecapRev.get(seq) ?? 0, state: snap });
  }

  const rawPendingRestore = asObject(stateObj.pendingRestore);
  const pendingRestore =
    rawPendingRestore && typeof rawPendingRestore.seq === "number" && rawPendingRestore.seq > 0
      ? {
          seq: Math.trunc(rawPendingRestore.seq),
          ...(typeof rawPendingRestore.sourceBot === "string" && rawPendingRestore.sourceBot.trim()
            ? { sourceBot: rawPendingRestore.sourceBot.trim().toLowerCase() }
            : {}),
        }
      : undefined;

  let rawBot = typeof rawJob.bot === "string" && rawJob.bot.trim() ? rawJob.bot.trim() : undefined;
  let dispatch = parseDispatch(rawJob.dispatch);
  if (owner !== city && rawBot === "pol") {
    rawBot = "demos";
    if (dispatch?.kind === "evidence" && dispatch.agentId === "pol") {
      dispatch = { ...dispatch, agentId: "demos" };
    }
  } else if (owner === city && dispatch?.kind === "evidence" && dispatch.replyBot === "pol") {
    dispatch = { ...dispatch, replyBot: "demos" };
  }

  const state = parseJobState(rawJob.state);
  const maxRowSeq = rows.reduce((m, r) => Math.max(m, r.seq), 0);
  const stateSeq = Math.max(maxRowSeq, Math.trunc(Number(stateObj.seq ?? maxRowSeq)));
  const rawSubmitted = Math.max(0, Math.trunc(Number(rawJob.submittedEventSeq ?? rawJob.admittedInputSeq ?? 0)));
  const maxTurnInputSeq = turnInputs.reduce((m, r) => Math.max(m, r.seq), 0);
  const admittedInputSeq =
    state === "done" || state === "stopped" || state === "failed" ? Math.max(rawSubmitted, maxTurnInputSeq) : rawSubmitted;

  const pending = rawJob.pending ? parsePending(JSON.stringify(rawJob.pending)) : undefined;
  const question = parseQuestion(rawJob.question) ?? approvalDetails(pending).question;
  const rawUses = asArray(rawJob.uses);
  const uses = rawUses
    ? [
        ...new Set(
          rawUses.filter((u): u is AiSubCapability => typeof u === "string" && (AI_SUB_CAPABILITIES as readonly string[]).includes(u)),
        ),
      ]
    : undefined;
  const rawPlugins = asArray(rawJob.plugins);
  const plugins = rawPlugins
    ? [
        ...new Set(
          rawPlugins
            .filter((p): p is string => typeof p === "string")
            .map((p) => p.trim().toLowerCase())
            .filter(Boolean),
        ),
      ]
    : undefined;
  const holder = typeof rawJob.holder === "string" && rawJob.holder.trim() ? rawJob.holder.trim() : undefined;
  const cap = typeof rawJob.cap === "string" && rawJob.cap.trim() ? rawJob.cap.trim() : undefined;
  const clientId = typeof rawJob.clientId === "string" && rawJob.clientId !== "" ? rawJob.clientId : undefined;
  const clientDigest = typeof rawJob.clientDigest === "string" && rawJob.clientDigest !== "" ? rawJob.clientDigest : undefined;
  const createdAt = Number.isFinite(Number(rawJob.createdAt)) ? Math.trunc(Number(rawJob.createdAt)) : 0;
  const updatedAt = Number.isFinite(Number(rawJob.updatedAt)) ? Math.trunc(Number(rawJob.updatedAt)) : createdAt;
  const maxSteps = typeof rawJob.maxSteps === "number" && rawJob.maxSteps > 0 ? Math.trunc(rawJob.maxSteps) : undefined;

  const pendingTaskId =
    typeof rawJob.pendingTaskId === "number" && Number.isSafeInteger(rawJob.pendingTaskId) ? rawJob.pendingTaskId : undefined;
  const job: AgentJobRow = {
    ...(dispatch ? { dispatch } : {}),
    ...(rawJob.replyMode === "chat" || rawJob.replyMode === "messages" ? { replyMode: rawJob.replyMode } : {}),
    id: key,
    city,
    asker,
    owner,
    payer,
    ...(typeof rawJob.taskId === "string" && rawJob.taskId !== "" ? { taskId: rawJob.taskId } : {}),
    ...(resolvedConvId !== undefined ? { conversationId: resolvedConvId } : {}),
    ...(pendingTaskId !== undefined ? { pendingTaskId } : {}),
    ...(typeof rawJob.uiLang === "string" && rawJob.uiLang.trim() ? { uiLang: rawJob.uiLang.trim() } : {}),
    ...(holder !== undefined ? { holder } : {}),
    ...(cap !== undefined ? { cap } : {}),
    role: parseRole(rawJob.role),
    ...(isAiCapabilityProfileId(rawJob.profile) ? { profile: rawJob.profile } : {}),
    ...(uses !== undefined ? { uses } : {}),
    ...(rawBot !== undefined ? { bot: rawBot } : {}),
    ...(typeof rawJob.soul === "string" && rawJob.soul.trim() ? { soul: rawJob.soul.trim() } : {}),
    ...(plugins !== undefined ? { plugins } : {}),
    ...(typeof rawJob.pluginSchemas === "string" && rawJob.pluginSchemas.trim() ? { pluginSchemas: rawJob.pluginSchemas.trim() } : {}),
    ...(clientId !== undefined ? { clientId } : {}),
    ...(clientDigest !== undefined ? { clientDigest } : {}),
    ask: askText,
    state,
    slot: typeof rawJob.slot === "string" && rawJob.slot ? rawJob.slot : "main",
    think: Boolean(rawJob.think),
    ...(maxSteps !== undefined ? { maxSteps } : {}),
    ...(maxSteps !== undefined && rawJob.explicitMaxSteps === true ? { explicitMaxSteps: true } : {}),
    ...(typeof rawJob.model === "string" && rawJob.model !== "" ? { model: rawJob.model } : {}),
    stepsUsed: Math.max(0, Math.trunc(Number(rawJob.stepsUsed ?? 0))),
    tokensUsed: Math.max(0, Math.trunc(Number(rawJob.tokensUsed ?? 0))),
    turnStartSteps: Math.max(0, Math.trunc(Number(rawJob.turnStartSteps ?? 0))),
    turnStartTokens: Math.max(0, Math.trunc(Number(rawJob.turnStartTokens ?? 0))),
    capacityAttempts: Math.max(0, Math.trunc(Number(rawJob.capacityAttempts ?? 0))),
    retryAt: Math.max(0, Math.trunc(Number(rawJob.retryAt ?? 0))),
    queuedRoutine: Boolean(rawJob.queuedRoutine),
    inputSeq: stateSeq,
    admittedInputSeq,
    ...(typeof rawJob.text === "string" ? { text: rawJob.text } : {}),
    ...(isTextRef(rawJob.textRef)
      ? { textRef: { conversationId: Number(rawJob.textRef.conversationId), entryId: Number(rawJob.textRef.entryId) } }
      : {}),
    ...(typeof rawJob.stopReason === "string" ? { stopReason: rawJob.stopReason } : {}),
    ...(typeof rawJob.error === "string" ? { error: rawJob.error } : {}),
    ...(pending !== undefined ? { pending } : {}),
    ...(question !== undefined ? { question } : {}),
    plan: parsePlanSteps(rawJob.plan),
    deliverables: parseDeliverables(rawJob.deliverables),
    checkpoints: parseCheckpoints(rawJob.checkpoints),
    createdAt,
    updatedAt,
  };

  const extras: ThreadRowExtras = {
    ...(parentJobId !== undefined ? { parentJobId } : {}),
    ...(state === "failed" && errorKind !== undefined ? { errorKind } : {}),
    hasBackgroundOrigin,
    restoreSeq: Math.max(0, Math.trunc(Number(stateObj.restoreSeq ?? 0))),
    recapRevision,
    recapVerified,
    ...(stoppedByUserAt !== undefined ? { stoppedByUserAt } : {}),
  };

  const meta: ThreadMeta = {
    ...(checkpointStates.length > 0 ? { checkpointStates } : {}),
    ...(pendingRestore ? { pendingRestore } : {}),
    ...(turnInputs.length > 0 ? { turnInputs } : {}),
    ...(turnStartSeq !== undefined ? { turnStartSeq } : {}),
    ...(turnEpoch > 0 ? { turnEpoch } : {}),
    ...(firstNonUserAction !== undefined ? { firstNonUserAction } : {}),
    ...(hasCompletedTurn ? { hasCompletedTurn: true } : {}),
    ...(hasUserAttachments ? { hasUserAttachments: true } : {}),
    ...(hasUserInput ? { hasUserInput: true } : {}),
    ...(approvalWake ? { approvalWake } : {}),
    ...(resolvedApprovals.length > 0 ? { resolvedApprovals } : {}),
    ...(lastTerminal ? { lastTerminal } : {}),
    ...(stoppedAtEpoch !== undefined ? { stoppedAtEpoch } : {}),
    ...(turnHistory.length > 0 ? { turnHistory } : {}),
    ...(recapTrigger !== undefined ? { recapTrigger } : {}),
    ...(recapTriggerAt !== undefined ? { recapTriggerAt } : {}),
    ...(recapHistory.length > 0 ? { recapHistory } : {}),
    ...(recapEdits.length > 0 ? { recapEdits } : {}),
    ...(draftAttempts.length > 0 ? { draftAttempts } : {}),
    ...(draftAttemptSeq > 0 ? { draftAttemptSeq } : {}),
    ...(turnPublications.length > 0 ? { turnPublications } : {}),
    ...(delegationOrigin ? { delegationOrigin } : {}),
    ...(activeDelegation ? { activeDelegation } : {}),
    ...(linkedChildren.length > 0 ? { linkedChildren } : {}),
    ...(reportedDelegations.length > 0 ? { reportedDelegations } : {}),
    ...(peerAnswers.length > 0 ? { peerAnswers } : {}),
    ...(lastRoutineJson !== undefined ? { lastRoutineJson } : {}),
    ...(lastRoutineAt !== undefined ? { lastRoutineAt } : {}),
    ...(latestReply !== undefined ? { latestReply } : {}),
    ...(ownerRequestParts.length > 0 ? { ownerRequestParts } : {}),
    ownerRequestEnded,
    ...(turnAsk !== undefined ? { turnAsk } : {}),
    turnDeliverableIds,
  };

  const clients: MigratedClientAlias[] = [];
  if (job.clientId !== undefined) {
    clients.push({
      city: job.city,
      asker: job.asker,
      holder: job.holder ?? "",
      cap: job.cap ?? "",
      clientId: job.clientId,
      jobId: job.id,
      digest: job.clientDigest ?? "",
      createdAt: Math.trunc(job.createdAt),
    });
  }
  const rawClients = asArray(stateObj.clients);
  if (rawClients) {
    for (const c of rawClients) {
      const co = asObject(c);
      if (!co || typeof co.asker !== "string" || typeof co.clientId !== "string" || !co.clientId) continue;
      clients.push({
        city: typeof co.city === "string" && co.city ? co.city : job.city,
        asker: co.asker,
        holder: typeof co.holder === "string" ? co.holder.trim() : "",
        cap: typeof co.cap === "string" ? co.cap.trim() : "",
        clientId: co.clientId,
        jobId: job.id,
        digest: typeof co.digest === "string" ? co.digest : "",
        createdAt: Number.isFinite(Number(co.createdAt)) ? Math.trunc(Number(co.createdAt)) : Math.trunc(job.createdAt),
      });
    }
  }

  const envelopes = readEnvelopesMap(stateObj.envelopes);

  return {
    loaded: { job, extras, meta },
    clients,
    ...(envelopes ? { envelopes } : {}),
    ...(fromLegacyJobDoc ? { markHistoryResetCity: job.city } : {}),
  };
}

export async function collectDurableThreadsMigration(
  storage: PiStorage,
  existingThreadIds: ReadonlySet<string>,
): Promise<DurableThreadsMigrationBatch> {
  const specs = new Map<string, RawDurableThreadDoc>();
  const claimedArchives = new Set<ConversationId>();

  let convCursor: Cursor | undefined;
  do {
    const page = await storage.scanConversations({}, 128, convCursor, BACKGROUND_CONTEXT);
    for (const { id } of page.items) {
      const record = await storage.findDocument(
        { scope: { kind: "conversation", conversationId: id }, kind: "pol.thread" },
        "current",
        BACKGROUND_CONTEXT,
      );
      if (!record) continue;
      const doc = await storage.document(record.id, "current", BACKGROUND_CONTEXT);
      if (!doc || doc.version !== 1) continue;
      const key = doc.value.key;
      if (typeof key !== "string" || !key) continue;
      const archive = typeof doc.value.archive === "number" ? (doc.value.archive as ConversationId) : undefined;
      if (archive !== undefined) claimedArchives.add(archive);
      if (existingThreadIds.has(key) || specs.has(key)) continue;
      const state = asObject(doc.value.state);
      if (!state) continue;
      const previous = (asArray(doc.value.previous) ?? []).filter((item): item is ConversationId => typeof item === "number");
      specs.set(key, {
        key,
        timeline: id,
        ...(archive !== undefined ? { archive } : {}),
        previous,
        state,
        fromLegacyJobDoc: false,
      });
    }
    convCursor = page.next;
  } while (convCursor !== undefined);

  let hasLegacyJobDocs = false;
  let docCursor: Cursor | undefined;
  do {
    const page = await storage.scanDocuments(
      { scope: { kind: "session" }, kind: "pol.job", at: "current" },
      128,
      docCursor,
      BACKGROUND_CONTEXT,
    );
    for (const record of page.items) {
      hasLegacyJobDocs = true;
      const key = record.key;
      if (!key) continue;
      const doc = await storage.document(record.id, "current", BACKGROUND_CONTEXT);
      if (!doc || doc.version !== 1) continue;
      const archive = typeof doc.value.timeline === "number" ? (doc.value.timeline as ConversationId) : undefined;
      const state = asObject(doc.value.state);
      if (archive === undefined || !state || claimedArchives.has(archive)) continue;
      claimedArchives.add(archive);
      if (existingThreadIds.has(key) || specs.has(key)) continue;
      specs.set(key, {
        key,
        timeline: archive,
        archive,
        previous: [],
        state,
        fromLegacyJobDoc: true,
      });
    }
    docCursor = page.next;
  } while (docCursor !== undefined);

  const threads: MigratedDurableThread[] = [];
  for (const spec of specs.values()) {
    const reconstructed = await decodeAndReconstruct(storage, spec);
    if (reconstructed) threads.push(reconstructed);
  }
  return { threads, hasLegacyJobDocs };
}

export async function syncMigratedSessionEnvelopes(harness: Harness, threads: readonly MigratedDurableThread[]): Promise<void> {
  const withEnvelopes = threads.filter((item) => item.envelopes && item.loaded.job.conversationId !== undefined);
  if (withEnvelopes.length === 0) return;

  await harness.commit(async (tx) => {
    for (const item of withEnvelopes) {
      const convId = item.loaded.job.conversationId as ConversationId | undefined;
      if (convId === undefined || !item.envelopes) continue;
      const meta = await tx.doc(PolSessionMetaDoc, convId);
      const { job } = item.loaded;
      if (!meta.jobId) {
        meta.jobId = job.id;
        meta.city = job.city;
        meta.asker = job.asker;
        meta.owner = job.owner;
      }
      meta.envelopes = { ...item.envelopes, ...(meta.envelopes ?? {}) };
    }
  }, BACKGROUND_CONTEXT);

  for (const { record } of (await harness.inspect(BACKGROUND_CONTEXT)).tasks) {
    if (record.kind === "pol.city-work") {
      await harness.abortTask(record.id, BACKGROUND_CONTEXT).catch(() => undefined);
    }
  }
}
