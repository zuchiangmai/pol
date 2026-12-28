import { recapSource } from "@pol/app-kit";
import {
  type DemosLiveStateWire,
  type DemosMessageBlock,
  type DemosQueuedDispatch,
  type DemosThreadSnapshot,
  type DemosThreadSubscribeSnapshot,
  type DemosWireMessage,
  type DemosWireThreadSummary,
  type description,
  normalizeDemosMessageBlocks,
} from "@pol/contract/svc/demos";
import type { Args, Ret } from "@pol/zu";
import type { DemosCtx } from "./bus.ts";
import {
  type DemosPending,
  type DemosQuestion,
  type DemosRecapProvenance,
  type DemosTaskDetail,
  type DemosTurnEntry,
  isPlainRecord,
  stripStandingInstructionsPrefix,
} from "./model.ts";
import { taskContent, taskFields } from "./storage.ts";
import { normalizeLiveState, normalizeQueuedItems, normalizeTurnEntry, type WireTurnEntryLike } from "./turn-store.ts";
import { messageTurnStart, parseEventJson } from "./turns.ts";

type Snapshot<T> = { readonly [K in keyof T]: Snapshot<T[K]> };
export type RemoteThreadSnapshot = Snapshot<DemosThreadSnapshot>;
export type RemoteThreadSubscribeSnapshot = Snapshot<DemosThreadSubscribeSnapshot>;
type RemoteListedThread = Ret<typeof description, "threads-list">["threads"][number];
export type WireMessageLike = Snapshot<DemosWireMessage> | DemosWireMessage;

export function mapThreadState(raw: string): string {
  if (raw === "idle") return "done";
  if (raw === "waiting_input") return "waiting_approval";
  return raw;
}

export function isThreadSnapshot(raw: unknown): raw is RemoteThreadSnapshot {
  return (
    isPlainRecord(raw) &&
    isPlainRecord(raw.thread) &&
    typeof raw.thread.threadId === "string" &&
    raw.thread.threadId.length > 0 &&
    typeof raw.thread.state === "string" &&
    Array.isArray(raw.messages)
  );
}

export function isThreadSubscribeSnapshot(raw: unknown): raw is RemoteThreadSubscribeSnapshot {
  return (
    isPlainRecord(raw) &&
    typeof raw.threadId === "string" &&
    raw.threadId.length > 0 &&
    typeof raw.state === "string" &&
    Array.isArray(raw.messages) &&
    Array.isArray(raw.events)
  );
}

export function extractSubscribeMessages(snap: RemoteThreadSubscribeSnapshot): readonly WireMessageLike[] {
  const bySeq = new Map<number, WireMessageLike>();
  const record = (m: WireMessageLike) => {
    const seq = Math.trunc(Number(m.seq));
    if (!Number.isFinite(seq) || seq <= 0) return;
    const prev = bySeq.get(seq);
    if (!prev || Number(m.eventSeq ?? 0) >= Number(prev.eventSeq ?? 0)) {
      bySeq.set(seq, m);
    }
  };
  for (const m of snap.messages) record(m);
  for (const ev of snap.events) {
    if (ev.message) record(ev.message);
  }
  return [...bySeq.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
}

function wireMessageToTurnEntry(msg: WireMessageLike): DemosTurnEntry | undefined {
  const seq = Math.trunc(Number(msg.seq));
  if (!Number.isFinite(seq) || seq <= 0) return undefined;
  const at = Number(msg.createdAt ?? 0);
  const req = typeof msg.requestId === "string" && msg.requestId.trim() ? msg.requestId.trim() : undefined;
  const base = { entryId: seq, at, ...(req ? { requestId: req } : {}) };
  const blocks = normalizeDemosMessageBlocks(msg.blocksJson);

  const texts: Extract<DemosMessageBlock, { readonly kind: "text" }>[] = [];
  const attachments: Array<{
    readonly name: string;
    readonly mime: string;
    readonly artifactId?: string;
    readonly sizeBytes?: number;
    readonly path?: string;
  }> = [];
  const cardFeedbacks: Extract<DemosMessageBlock, { readonly kind: "card_feedback" }>[] = [];
  const tools: Extract<DemosMessageBlock, { readonly kind: "tool" }>[] = [];
  const artifacts: Extract<DemosMessageBlock, { readonly kind: "artifact" }>[] = [];
  const thinking: Extract<DemosMessageBlock, { readonly kind: "thinking" }>[] = [];
  let question: Extract<DemosMessageBlock, { readonly kind: "question" }> | undefined;
  let deviceWork: Extract<DemosMessageBlock, { readonly kind: "device_work" }> | undefined;
  let errorBlock: Extract<DemosMessageBlock, { readonly kind: "error" }> | undefined;

  for (const block of blocks) {
    if (block.kind === "text") texts.push(block);
    else if (block.kind === "image") {
      attachments.push({
        name: block.name ?? "image",
        mime: block.mime,
        ...(block.artifactId ? { artifactId: block.artifactId } : {}),
        ...(block.sizeBytes !== undefined ? { sizeBytes: block.sizeBytes } : {}),
      });
    } else if (block.kind === "file") {
      attachments.push({
        name: block.name,
        mime: block.mime,
        ...(block.artifactId ? { artifactId: block.artifactId } : {}),
        sizeBytes: block.sizeBytes,
        ...(block.path ? { path: block.path } : {}),
      });
    } else if (block.kind === "card_feedback") cardFeedbacks.push(block);
    else if (block.kind === "tool") tools.push(block);
    else if (block.kind === "artifact") artifacts.push(block);
    else if (block.kind === "thinking") thinking.push(block);
    else if (block.kind === "question") question = block;
    else if (block.kind === "device_work") deviceWork = block;
    else if (block.kind === "error") errorBlock = block;
  }

  if (deviceWork) {
    const phase = deviceWork.status === "pending" ? "req" : "res";
    return {
      ...base,
      kind: "approval",
      callId: deviceWork.workId,
      tool: deviceWork.action,
      ...(deviceWork.summary ? { text: deviceWork.summary } : {}),
      data: JSON.stringify({
        phase,
        callId: deviceWork.workId,
        tool: deviceWork.action,
        connector: deviceWork.connector,
        summary: deviceWork.summary,
        input: deviceWork.payloadJson,
        status: deviceWork.status,
        allow: deviceWork.status === "submitted",
        ...(deviceWork.errorReason ? { errorReason: deviceWork.errorReason } : {}),
      }),
    };
  }

  if (question) {
    const options = question.options ? [...question.options] : [];
    if (question.status === "pending") {
      return {
        ...base,
        kind: "question",
        callId: question.questionId,
        tool: "ask_owner",
        text: question.prompt,
        data: JSON.stringify({
          phase: "req",
          question: {
            callId: question.questionId,
            prompt: question.prompt,
            options,
            ...(question.multiSelect ? { multiSelect: true } : {}),
          },
        }),
      };
    }
    return {
      ...base,
      kind: "approval",
      callId: question.questionId,
      tool: "ask_owner",
      ...(question.answer !== undefined ? { text: question.answer } : {}),
      data: JSON.stringify({
        phase: "res",
        callId: question.questionId,
        tool: "ask_owner",
        allow: question.status === "answered",
        ...(question.status === "expired" ? { expired: true } : {}),
        prompt: question.prompt,
        options,
        answer: question.answer ?? "",
      }),
    };
  }

  if (artifacts.length > 0 && texts.length === 0 && !errorBlock) {
    const art = artifacts[0]!;
    return {
      ...base,
      kind: "deliverable",
      data: JSON.stringify({
        id: art.artifactId,
        ids: artifacts.map((a) => a.artifactId),
        name: art.name,
        version: art.version,
        mime: art.mime,
        artifactKind: art.artifactKind,
        description: art.description,
        sizeBytes: art.sizeBytes,
      }),
    };
  }

  if (errorBlock) {
    return {
      ...base,
      kind: "status",
      mode: "failed",
      isError: true,
      text: errorBlock.summary,
      data: JSON.stringify({
        state: "failed",
        error: errorBlock.summary,
        ...(errorBlock.details ? { details: errorBlock.details } : {}),
        ...(errorBlock.reason ? { reason: errorBlock.reason } : {}),
        ...(errorBlock.recovery ? { recovery: errorBlock.recovery } : {}),
        ...(errorBlock.errorKind ? { errorKind: errorBlock.errorKind } : {}),
        ...(tools.length > 0 ? { tools } : {}),
      }),
    };
  }

  if (msg.role === "user") {
    const text = texts.map((t) => t.text).join("\n");
    const fb = cardFeedbacks
      .map((c) => c.text ?? c.payloadJson ?? "")
      .filter(Boolean)
      .join("\n");
    const resumeMatch = /^\/resume\s+(\d+)\s*$/.exec(text.trim());
    const hasLocalContextFile = attachments.some((a) => a.name.startsWith("local-") && a.name.endsWith(".json"));
    const dataObj: Record<string, unknown> = {
      ...(text ? { text } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(hasLocalContextFile ? { localContext: true } : {}),
      ...(fb ? { cardFeedback: fb } : {}),
      ...(resumeMatch ? { resumeSeq: Number(resumeMatch[1]), resumed: true } : {}),
    };
    return {
      ...base,
      kind: "user",
      ...(text ? { text } : {}),
      ...(Object.keys(dataObj).length > 0 ? { data: JSON.stringify(dataObj) } : {}),
    };
  }

  if (msg.role === "bot") {
    const joinedText = texts
      .map((t) => t.text)
      .join("\n")
      .trim();
    if (joinedText) {
      const allInterim = texts.length > 0 && texts.every((t) => t.interim === true);
      const dataObj: Record<string, unknown> = {
        ...(tools.length > 0 ? { tools } : {}),
        ...(artifacts.length > 0 ? { artifacts: artifacts.map((a) => a.artifactId) } : {}),
        ...(thinking.length > 0 ? { thinking: thinking.map((t) => t.text).join("\n") } : {}),
        ...(cardFeedbacks.length > 0 ? { cardFeedbacks } : {}),
        verified: !allInterim,
      };
      return {
        ...base,
        kind: "assistant",
        mode: allInterim ? "interim" : "final",
        ...(allInterim ? { tool: "pol_message_user" } : {}),
        text: joinedText,
        data: JSON.stringify(dataObj),
      };
    }
    if (tools.length > 0) {
      const first = tools[0]!;
      if (tools.length === 1 && (first.status === "done" || first.status === "error")) {
        const parsedDetail = first.detail ? parseEventJson(first.detail) : undefined;
        const isError = first.failed === true || first.status === "error" || parsedDetail?.ok === false || Boolean(parsedDetail?.error);
        return {
          ...base,
          kind: "tool_result",
          callId: first.callId,
          tool: first.tool,
          ...(isError ? { isError: true } : {}),
          ...(parsedDetail && first.detail ? { data: first.detail } : {}),
        };
      }
      if (tools.length === 1 && first.detail) {
        const parsedDetail = parseEventJson(first.detail);
        if (parsedDetail) {
          return {
            ...base,
            kind: "tool_call",
            callId: first.callId,
            tool: first.tool,
            data: first.detail,
          };
        }
      }
      return {
        ...base,
        kind: "tool_call",
        callId: first.callId,
        tool: first.tool,
        data: JSON.stringify({
          calls: tools.map((t) => ({
            callId: t.callId,
            tool: t.tool,
            status: t.status,
            ...(t.summary ? { summary: t.summary } : {}),
            ...(t.detail ? { detail: t.detail } : {}),
            ...(t.failed ? { failed: true } : {}),
          })),
        }),
      };
    }
    if (cardFeedbacks.length > 0) {
      const first = cardFeedbacks[0]!;
      if (first.action === "routine" && typeof first.payloadJson === "string") {
        return { ...base, kind: "routine", data: first.payloadJson };
      }
      if (first.action === "delegation" && typeof first.payloadJson === "string") {
        return { ...base, kind: "delegation", data: first.payloadJson };
      }
      if (first.action === "plan" && typeof first.payloadJson === "string") {
        return { ...base, kind: "status", mode: "plan", data: first.payloadJson };
      }
      return {
        ...base,
        kind: "status",
        mode: "card_feedback",
        ...(first.summary || first.text ? { text: first.summary ?? first.text } : {}),
        data: first.payloadJson ?? JSON.stringify(first),
      };
    }
    return undefined;
  }

  if (cardFeedbacks.length > 0 && texts.length === 0) {
    const first = cardFeedbacks[0]!;
    if (first.action === "routine" && typeof first.payloadJson === "string") {
      return { ...base, kind: "routine", data: first.payloadJson };
    }
    if (first.action === "delegation" && typeof first.payloadJson === "string") {
      return { ...base, kind: "delegation", data: first.payloadJson };
    }
    if (first.action === "plan" && typeof first.payloadJson === "string") {
      return { ...base, kind: "status", mode: "plan", data: first.payloadJson };
    }
  }

  const sysText = texts
    .map((t) => t.text)
    .join("\n")
    .trim();
  if (!sysText) return undefined;
  if (sysText === "done") {
    return {
      ...base,
      kind: "status",
      mode: "done",
      text: sysText,
      data: JSON.stringify({ state: "done", text: sysText }),
    };
  }
  if (sysText === "stopped" || sysText.startsWith("stopped:")) {
    const stopReason = sysText.startsWith("stopped:") ? sysText.slice("stopped:".length).trim() : "";
    return {
      ...base,
      kind: "status",
      mode: "stopped",
      text: sysText,
      data: JSON.stringify({
        state: "stopped",
        ...(stopReason ? { stopReason, reason: stopReason } : {}),
        text: sysText,
      }),
    };
  }
  return {
    ...base,
    kind: "status",
    text: sysText,
    data: JSON.stringify({ text: sysText }),
  };
}

export function messagesToTurnEntries(messages: readonly WireMessageLike[]): readonly DemosTurnEntry[] {
  const out: DemosTurnEntry[] = [];
  for (const msg of messages) {
    const entry = wireMessageToTurnEntry(msg);
    if (entry) out.push(entry);
  }
  return out;
}

function extractPendingFromMessages(messages: readonly WireMessageLike[]): {
  readonly pending?: DemosPending;
  readonly question?: DemosQuestion;
  readonly resolvedCallIds: ReadonlySet<string>;
} {
  let pending: DemosPending | undefined;
  let question: DemosQuestion | undefined;
  const resolvedCallIds = new Set<string>();

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg) continue;
    const blocks = normalizeDemosMessageBlocks(msg.blocksJson);
    for (let j = blocks.length - 1; j >= 0; j--) {
      const block = blocks[j];
      if (!block) continue;
      if (block.kind === "question") {
        if (block.status === "pending" && !resolvedCallIds.has(block.questionId) && !question && !pending) {
          const options = block.options ? [...block.options] : [];
          question = { callId: block.questionId, prompt: block.prompt, options };
          pending = {
            callId: block.questionId,
            tool: "ask_owner",
            input: JSON.stringify({
              prompt: block.prompt,
              options,
              ...(block.multiSelect ? { multiSelect: true } : {}),
            }),
          };
        } else if (block.status !== "pending") {
          resolvedCallIds.add(block.questionId);
        }
      } else if (block.kind === "device_work") {
        if (block.status === "pending" && !resolvedCallIds.has(block.workId) && !pending) {
          pending = {
            callId: block.workId,
            tool: block.action,
            input: block.payloadJson,
          };
        } else if (block.status !== "pending") {
          resolvedCallIds.add(block.workId);
        }
      }
    }
  }
  return {
    ...(pending ? { pending } : {}),
    ...(question ? { question } : {}),
    resolvedCallIds,
  };
}

function extractPendingDeviceWorkFromEntries(
  entries: readonly DemosTurnEntry[],
  resolvedCallIds: ReadonlySet<string>,
): DemosPending | undefined {
  const resolved = new Set(resolvedCallIds);
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry) continue;
    if (entry.kind === "user") break;
    if (entry.kind !== "approval" || !entry.data) continue;
    const data = parseEventJson(entry.data);
    if (!data) continue;
    const tool = typeof data.tool === "string" ? data.tool : (entry.tool ?? "");
    if (!tool || tool === "ask_owner") continue;
    const callId = typeof data.callId === "string" ? data.callId : (entry.callId ?? "");
    if (!callId) continue;
    if (typeof data.status === "string" && data.status !== "pending") {
      resolved.add(callId);
      continue;
    }
    if (data.phase === "req" && data.status === "pending" && !resolved.has(callId)) {
      return {
        callId,
        tool,
        input: typeof data.input === "string" ? data.input : "",
      };
    }
  }
  return undefined;
}

function extractLastBotText(messages: readonly WireMessageLike[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || msg.role !== "bot") continue;
    const blocks = normalizeDemosMessageBlocks(msg.blocksJson);
    const joined = blocks
      .filter((b): b is Extract<DemosMessageBlock, { readonly kind: "text" }> => b.kind === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    if (joined) return joined;
  }
  return undefined;
}

function resolveOriginProvenance(origin: Snapshot<DemosWireThreadSummary>["origin"] | DemosWireThreadSummary["origin"] | undefined): {
  readonly recapProvenance?: DemosRecapProvenance;
  readonly profile?: string;
  readonly hasBackgroundOrigin?: boolean;
} {
  if (!origin) return {};
  const hasBackgroundOrigin = origin.kind === "routine" || origin.kind === "event";
  const triggerJson = origin.triggerJson;
  if (!triggerJson) {
    return { ...(hasBackgroundOrigin ? { hasBackgroundOrigin: true } : {}) };
  }
  const parsed = parseEventJson(triggerJson);
  const isRecap = parsed?.cityEditorial === true || Boolean(recapSource(triggerJson));
  const recapProvenance: DemosRecapProvenance = {
    triggerJson,
    verified: origin.verified,
    ...(typeof parsed?.cityEditorial === "boolean" ? { cityEditorial: parsed.cityEditorial } : {}),
    ...(typeof parsed?.manual === "boolean" ? { manual: parsed.manual } : {}),
    ...(typeof parsed?.eventPath === "string" ? { eventPath: parsed.eventPath } : {}),
    ...(typeof parsed?.eventTitle === "string" ? { eventTitle: parsed.eventTitle } : {}),
  };
  return {
    recapProvenance,
    profile: isRecap ? "writing" : "assistant",
    ...(hasBackgroundOrigin ? { hasBackgroundOrigin: true } : {}),
  };
}

function mergeSortedEntries(
  existing: readonly DemosTurnEntry[] | undefined,
  incoming: readonly WireTurnEntryLike[],
  replace: boolean,
): readonly DemosTurnEntry[] {
  const normalizedIncoming = incoming.map(normalizeTurnEntry);
  if (replace || !existing?.length) {
    if (!normalizedIncoming.length) return [];
    const seen = new Map<number, DemosTurnEntry>();
    for (const e of normalizedIncoming) seen.set(e.entryId, e);
    return [...seen.values()].sort((a, b) => a.entryId - b.entryId);
  }
  if (!normalizedIncoming.length) return existing;
  const lastExisting = existing[existing.length - 1]!.entryId;
  const added: DemosTurnEntry[] = [];
  let maxSeen = lastExisting;
  for (const e of normalizedIncoming) {
    if (e.entryId <= lastExisting || e.entryId <= maxSeen) {
      const byId = new Map<number, DemosTurnEntry>();
      for (const x of existing) byId.set(x.entryId, x);
      for (const x of normalizedIncoming) byId.set(x.entryId, x);
      return [...byId.values()].sort((a, b) => a.entryId - b.entryId);
    }
    maxSeen = e.entryId;
    added.push(e);
  }
  return added.length > 0 ? existing.concat(added) : existing;
}

function extractEntryErrorText(entries: readonly DemosTurnEntry[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (!e || e.kind !== "status" || e.mode !== "failed") continue;
    const data = e.data ? parseEventJson(e.data) : undefined;
    if (typeof data?.error === "string" && data.error.trim()) return data.error.trim();
    if (typeof data?.message === "string" && data.message.trim()) return data.message.trim();
    if (e.text?.trim()) return e.text.trim();
  }
  return undefined;
}

function extractEntryStopReason(entries: readonly DemosTurnEntry[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (!e || e.kind !== "status" || e.mode !== "stopped") continue;
    const data = e.data ? parseEventJson(e.data) : undefined;
    if (typeof data?.stopReason === "string" && data.stopReason.trim()) return data.stopReason.trim();
    if (typeof data?.reason === "string" && data.reason.trim()) return data.reason.trim();
  }
  return undefined;
}

function extractEntryPlan(entries: readonly DemosTurnEntry[]): unknown {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (!e || e.kind !== "status" || e.mode !== "plan" || !e.data) continue;
    const data = parseEventJson(e.data);
    if (Array.isArray(data?.steps)) return data.steps;
  }
  return undefined;
}

export async function callThreadGet(
  agent: NonNullable<DemosCtx["svc.demos"]>,
  args: Args<typeof description, "threads-get">,
): Promise<{ readonly snapshot: RemoteThreadSnapshot; readonly gapped?: boolean }> {
  const afterSeq = args.afterSeq !== undefined ? Number(args.afterSeq) : 0;
  const raw: unknown = await agent.call("threads-get", args);
  if (!isThreadSnapshot(raw)) {
    throw Object.assign(new Error("This conversation is unavailable."), { word: "none", status: 404 });
  }
  let gapped = false;
  if (afterSeq > 0 && raw.messages.length > 0) {
    let minNewSeq = Number.MAX_SAFE_INTEGER;
    for (const msg of raw.messages) {
      const seq = Number(msg.seq);
      if (Number.isFinite(seq) && seq > afterSeq && seq < minNewSeq) minNewSeq = seq;
    }
    if (minNewSeq < Number.MAX_SAFE_INTEGER && minNewSeq > afterSeq + 1) gapped = true;
  }
  return { snapshot: raw, ...(gapped ? { gapped: true } : {}) };
}

export function mergeRemoteThreadSnapshot(params: {
  readonly timing?: DemosTaskDetail["timing"];
  readonly jobId: string;
  readonly snapshot: RemoteThreadSnapshot;
  readonly existing?: DemosTaskDetail | undefined;
  readonly committedEntries?: readonly DemosTurnEntry[] | undefined;
  readonly hasMoreBefore?: boolean | undefined;
  readonly beforeEntryId?: number | undefined;
  readonly cityDid: string;
  readonly now: number;
  readonly replaceEntries?: boolean | undefined;
}): DemosTaskDetail {
  const { jobId, snapshot, existing, cityDid, now } = params;
  const thread = snapshot.thread;
  const mappedState = mapThreadState(thread.state);
  const replace = Boolean(params.replaceEntries);
  const incomingEntries = messagesToTurnEntries(snapshot.messages);
  const entries = params.committedEntries ?? mergeSortedEntries(existing?.entries, incomingEntries, replace);

  const firstUser = entries.find((e) => e.kind === "user");
  const userAsk = firstUser?.text ? stripStandingInstructionsPrefix(firstUser.text) : "";
  const titleAsk = typeof thread.title === "string" ? stripStandingInstructionsPrefix(thread.title) : "";
  const resolvedAsk = userAsk || titleAsk || existing?.ask || jobId;

  const isMessages = existing?.replyMode === "messages" || messageTurnStart(entries) !== undefined;
  const settling = !replace && existing?.state === "running" && snapshot.messages.length === 0 && snapshot.live?.text === undefined;
  const rawLiveText = snapshot.live?.text?.trim() ? snapshot.live.text : settling ? existing?.draftText : undefined;
  const liveDraft = mappedState === "running" && !isMessages ? rawLiveText : undefined;
  const unread = thread.unread !== undefined ? Number(thread.unread) : undefined;

  const extractedPending = extractPendingFromMessages(snapshot.messages);
  const terminalStoppedOrFailed = mappedState === "stopped" || mappedState === "failed";
  const hasTerminalDoneEntry = incomingEntries.some(
    (entry) => (entry.kind === "status" && entry.mode === "done") || (entry.kind === "assistant" && entry.mode === "final"),
  );
  const hasIncomingUserEntry = incomingEntries.some((entry) => entry.kind === "user");
  const existingDevicePending =
    existing?.pending && !existing.question && existing.pending.tool !== "ask_owner" ? existing.pending : undefined;
  const keepExistingPending =
    !replace && !extractedPending.pending && !extractedPending.question && (mappedState === "waiting_approval" || mappedState === "done")
      ? existingDevicePending && !hasIncomingUserEntry && !extractedPending.resolvedCallIds.has(existingDevicePending.callId)
        ? existingDevicePending
        : !hasTerminalDoneEntry && existing?.pending && !extractedPending.resolvedCallIds.has(existing.pending.callId)
          ? existing.pending
          : extractPendingDeviceWorkFromEntries(entries, extractedPending.resolvedCallIds)
      : undefined;
  const keepExistingQuestion =
    !replace &&
    !hasTerminalDoneEntry &&
    mappedState === "waiting_approval" &&
    !extractedPending.question &&
    existing?.question &&
    !extractedPending.resolvedCallIds.has(existing.question.callId)
      ? existing.question
      : undefined;
  const pending = terminalStoppedOrFailed ? undefined : (extractedPending.pending ?? keepExistingPending);
  const question = terminalStoppedOrFailed ? undefined : (extractedPending.question ?? keepExistingQuestion);
  const effectiveState =
    (pending || question) && mappedState === "done"
      ? "waiting_approval"
      : mappedState === "running" && snapshot.live?.phase === "queued"
        ? "queued"
        : mappedState;
  const resolvedError =
    mappedState === "failed" ? (thread.error ?? extractEntryErrorText(entries)) : effectiveState === "queued" ? thread.error : undefined;
  const resolvedStopReason =
    mappedState === "stopped" ? thread.error?.trim() || extractEntryStopReason(entries) || existing?.stopReason : undefined;
  const extractedPlan = extractEntryPlan(entries);

  const lastBotText = extractLastBotText(snapshot.messages) ?? (!replace ? existing?.text : undefined);
  const originInfo = resolveOriginProvenance(thread.origin);
  const effectiveDeliverables = snapshot.deliverables ?? (!replace ? existing?.deliverables : undefined);

  const fieldInput: Record<string, unknown> = {
    owner: thread.ownerDid,
    role: existing?.role ?? "general",
    state: effectiveState,
    steps: existing?.steps ?? 0,
    tokens: Number(thread.tokens ?? 0),
    bot: thread.botId,
    ...(originInfo.profile !== undefined ? { profile: originInfo.profile } : existing?.profile ? { profile: existing.profile } : {}),
    ...(existing?.roomId !== undefined ? { roomId: existing.roomId } : {}),
    ...(pending ? { pending } : {}),
    ...(question ? { question } : {}),
  };
  const contentInput: Record<string, unknown> = {
    ...(lastBotText !== undefined ? { text: lastBotText } : {}),
    ...(resolvedStopReason ? { stopReason: resolvedStopReason } : {}),
    ...(extractedPlan !== undefined ? { plan: extractedPlan } : existing?.plan?.length ? { plan: existing.plan } : {}),
    ...(effectiveDeliverables ? { deliverables: effectiveDeliverables } : {}),
  };

  const preserveExistingWindow = !replace && Boolean(existing && (existing.entries?.length ?? 0) > 0);
  const hasMoreBefore =
    params.hasMoreBefore !== undefined
      ? params.hasMoreBefore
      : preserveExistingWindow
        ? Boolean(existing?.hasMoreBefore)
        : Boolean(snapshot.hasMoreBefore);
  const rawBeforeEntryId =
    params.beforeEntryId ??
    (preserveExistingWindow ? (existing?.beforeEntryId ?? entries[0]?.entryId) : (snapshot.beforeSeq ?? entries[0]?.entryId));
  const beforeEntryId = hasMoreBefore && rawBeforeEntryId !== undefined ? Number(rawBeforeEntryId) : undefined;
  const normalizedLive =
    snapshot.live !== undefined && mappedState !== "done" && mappedState !== "stopped" && mappedState !== "failed"
      ? normalizeLiveState(snapshot.live as DemosLiveStateWire)
      : undefined;
  const normalizedQueued =
    snapshot.queued && snapshot.queued.length > 0 ? normalizeQueuedItems(snapshot.queued as readonly DemosQueuedDispatch[]) : undefined;
  const eventCursor = Math.max(Number(snapshot.cursor ?? 0), replace ? 0 : (existing?.eventCursor ?? 0));

  return {
    job: jobId,
    revision: eventCursor,
    eventCursor,
    ...(params.timing ? { timing: params.timing } : {}),
    ...taskFields(fieldInput, cityDid, existing),
    ...(isMessages ? { replyMode: "messages" as const } : existing?.replyMode ? { replyMode: existing.replyMode } : {}),
    ask: resolvedAsk,
    ...taskContent(contentInput, entries),
    ...(liveDraft !== undefined ? { draftText: liveDraft } : {}),
    ...(normalizedLive !== undefined ? { live: normalizedLive } : {}),
    ...(normalizedQueued && normalizedQueued.length > 0 ? { queued: normalizedQueued } : {}),
    ...(originInfo.recapProvenance
      ? { recapProvenance: originInfo.recapProvenance }
      : !replace && existing?.recapProvenance
        ? { recapProvenance: existing.recapProvenance }
        : {}),
    ...(thread.errorKind ? { errorKind: thread.errorKind } : {}),
    ...(originInfo.hasBackgroundOrigin
      ? existing?.inChat !== undefined
        ? { inChat: existing.inChat }
        : {}
      : { inChat: existing?.inChat ?? true }),
    ...(originInfo.hasBackgroundOrigin !== undefined
      ? { hasBackgroundOrigin: originInfo.hasBackgroundOrigin }
      : existing?.hasBackgroundOrigin !== undefined
        ? { hasBackgroundOrigin: existing.hasBackgroundOrigin }
        : {}),
    ...(existing?.delegatedChildren && existing.delegatedChildren.length > 0 ? { delegatedChildren: [...existing.delegatedChildren] } : {}),
    ...(unread !== undefined && Number.isFinite(unread) ? { unread } : {}),
    ...(resolvedError !== undefined ? { error: resolvedError } : {}),
    ...(hasMoreBefore ? { hasMoreBefore: true } : {}),
    ...(snapshot.hasMoreAfter !== undefined ? { hasMoreAfter: snapshot.hasMoreAfter } : {}),
    ...(beforeEntryId !== undefined ? { beforeEntryId } : {}),
    entries,
    events: [],
    createdAt: existing?.createdAt ?? (Number(thread.createdAt) || now),
    updatedAt: Math.max(Number(thread.updatedAt) || 0, now),
  };
}

export function subscribeSnapshotToThreadSnapshot(
  sub: RemoteThreadSubscribeSnapshot,
  existing?: DemosTaskDetail | undefined,
  now?: number,
): RemoteThreadSnapshot {
  const messages = extractSubscribeMessages(sub);
  const thread: Snapshot<DemosWireThreadSummary> = sub.thread ?? {
    threadId: sub.threadId,
    botId: existing?.bot ?? "demos",
    ownerDid: existing?.owner ?? "",
    title: existing?.ask ?? sub.threadId,
    state: sub.state,
    tokens: existing?.tokens ?? 0,
    artifactCount: existing?.deliverables.length ?? 0,
    createdAt: existing?.createdAt ?? 0,
    updatedAt: now ?? existing?.updatedAt ?? 0,
  };
  return {
    thread: { ...thread, state: sub.state },
    messages,
    cursor: sub.cursor,
    hasMoreBefore: Boolean(existing?.hasMoreBefore),
    ...(existing?.beforeEntryId !== undefined ? { beforeSeq: existing.beforeEntryId } : {}),
    ...(sub.live !== undefined ? { live: sub.live } : {}),
    queued: [],
    ...(existing?.deliverables.length ? { deliverables: existing.deliverables } : {}),
  };
}

export function mergeListedThreadSummary(params: {
  readonly summary: RemoteListedThread;
  readonly existing?: DemosTaskDetail | undefined;
  readonly cityDid: string;
}): DemosTaskDetail {
  const { summary: t, existing, cityDid } = params;
  const mappedState = mapThreadState(t.state);
  const preserveDevicePending =
    mappedState === "done" && existing?.state === "waiting_approval" && Boolean(existing.pending) && !existing.question;
  const effectiveState = preserveDevicePending ? "waiting_approval" : mappedState;
  const cleanAsk = existing?.ask || (typeof t.title === "string" ? stripStandingInstructionsPrefix(t.title) : "") || t.threadId;
  const originInfo = resolveOriginProvenance(t.origin);

  return {
    job: t.threadId,
    ...(existing?.conversationId !== undefined ? { conversationId: existing.conversationId } : {}),
    ...(existing?.revision !== undefined ? { revision: existing.revision } : {}),
    ...(existing?.eventCursor !== undefined ? { eventCursor: existing.eventCursor } : {}),
    ...(effectiveState === "done" && existing?.postDraftId ? { postDraftId: existing.postDraftId } : {}),
    ...taskFields(
      {
        owner: t.ownerDid,
        bot: t.botId,
        state: effectiveState,
        tokens: Number(t.tokens ?? 0),
        ...(originInfo.profile ? { profile: originInfo.profile } : {}),
        pending: effectiveState === "waiting_approval" ? existing?.pending : undefined,
        question: mappedState === "waiting_approval" ? existing?.question : undefined,
      },
      cityDid,
      existing,
    ),
    ask: cleanAsk,
    ...(!existing || existing.summaryOnly ? { summaryOnly: true as const } : {}),
    ...(existing?.eventsTruncated ? { eventsTruncated: true as const } : {}),
    ...(existing?.text !== undefined ? { text: existing.text } : {}),
    ...(mappedState === "stopped" && existing?.stopReason !== undefined ? { stopReason: existing.stopReason } : {}),
    ...(t.error !== undefined
      ? { error: t.error }
      : existing?.state === mappedState && existing.error !== undefined
        ? { error: existing.error }
        : {}),
    ...(t.errorKind !== undefined
      ? { errorKind: t.errorKind }
      : existing?.errorKind !== undefined
        ? { errorKind: existing.errorKind }
        : {}),
    ...(t.unread !== undefined ? { unread: Number(t.unread) } : existing?.unread !== undefined ? { unread: existing.unread } : {}),
    ...(originInfo.hasBackgroundOrigin
      ? existing?.inChat !== undefined
        ? { inChat: existing.inChat }
        : {}
      : { inChat: existing?.inChat ?? true }),
    ...(originInfo.hasBackgroundOrigin !== undefined
      ? { hasBackgroundOrigin: originInfo.hasBackgroundOrigin }
      : existing?.hasBackgroundOrigin !== undefined
        ? { hasBackgroundOrigin: existing.hasBackgroundOrigin }
        : {}),
    ...(existing?.delegatedChildren ? { delegatedChildren: existing.delegatedChildren } : {}),
    ...(originInfo.recapProvenance
      ? { recapProvenance: originInfo.recapProvenance }
      : existing?.recapProvenance
        ? { recapProvenance: existing.recapProvenance }
        : {}),
    ...(existing?.hasMoreBefore ? { hasMoreBefore: existing.hasMoreBefore } : {}),
    ...(existing?.beforeEntryId !== undefined ? { beforeEntryId: existing.beforeEntryId } : {}),
    ...(existing?.entries ? { entries: existing.entries } : {}),
    plan: existing?.plan ?? [],
    checkpoints: existing?.checkpoints ?? [],
    deliverables: existing?.deliverables ?? [],
    events: existing?.events ?? [],
    createdAt: Number(t.createdAt ?? existing?.createdAt ?? 0),
    updatedAt: Number(t.updatedAt ?? existing?.updatedAt ?? 0),
  };
}
