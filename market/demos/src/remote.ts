import { normalizeStreamEvents } from "@pol/app-kit";
import type { description } from "@pol/contract/svc/agent";
import type { Args, Ret } from "@pol/zu";
import type { DemosCtx } from "./bus.ts";
import {
  type DemosEventItem,
  type DemosLiveState,
  type DemosTaskDetail,
  type DemosTurnEntry,
  extractErrorEventText,
  isPlainRecord,
  stripStandingInstructionsPrefix,
} from "./model.ts";
import { taskContent, taskFields } from "./storage.ts";
import {
  normalizeLiveState,
  normalizeQueuedItems,
  normalizeRecapProvenance,
  normalizeTurnEntry,
  type WireTurnEntryLike,
} from "./turn-store.ts";
import { isMessageTool, messageTurnStart, parseEventJson } from "./turns.ts";

type Snapshot<T> = { readonly [K in keyof T]: Snapshot<T[K]> };
export type RemoteAgentGetPayload = Snapshot<Ret<typeof description, "get">>;
export type RemoteAgentViewPayload = Snapshot<Ret<typeof description, "view">>;
type RemoteAgentListedJob = Ret<typeof description, "list">["jobs"][number];

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function legacyVisibleMessage(p: Record<string, unknown> | undefined): string | undefined {
  if (!p || !isMessageTool(p.tool) || p.isError === true || p.ok === false || p.error) return;
  const res = typeof p.result === "string" ? parseEventJson(p.result) : isPlainRecord(p.result) ? p.result : undefined;
  if (res?.ok === false || res?.error || res?.delivered === false) return;
  return str(res?.visibleMessage) || str(p.visibleMessage) || undefined;
}

export function legacyEventToEntry(ev: DemosEventItem): DemosTurnEntry | undefined {
  const entryId = Math.trunc(Number(ev.seq));
  if (!Number.isFinite(entryId) || entryId < 0) return;
  const at = Number(ev.at ?? 0);
  const req = str(ev.requestId) || undefined;
  const p = parseEventJson(ev.data);
  const base = { entryId, at, ...(req ? { requestId: req } : {}) };
  if (ev.kind === "user" || ev.kind === "steer") {
    const text = typeof p?.text === "string" ? p.text : typeof p?.ask === "string" ? p.ask : "";
    const steer = ev.kind === "steer" || p?.isSteer === true;
    const mode = steer ? "steer" : p?.replyMode === "messages" ? "messages" : undefined;
    const data: Record<string, unknown> = { ...(p ?? {}), ...(steer ? { isSteer: true } : {}) };
    return {
      ...base,
      kind: "user",
      ...(text ? { text } : {}),
      ...(mode ? { mode } : {}),
      ...(Object.keys(data).length ? { data: JSON.stringify(data) } : {}),
    };
  }
  if (ev.kind === "assistant") {
    const text = typeof p?.text === "string" ? p.text : "";
    if (typeof p?.calls === "number" && p.calls > 0)
      return {
        ...base,
        kind: "tool_call",
        tool: "",
        ...(text ? { text } : {}),
        data: JSON.stringify({ calls: p.calls, narrationOnly: true }),
      };
    const meta: Record<string, unknown> = { ...(p ?? {}), legacy: true };
    delete meta.text;
    return {
      ...base,
      kind: "assistant",
      ...(text ? { text } : {}),
      mode: p?.awaitingVerification === true ? "interim" : "final",
      data: JSON.stringify(meta),
    };
  }
  if (ev.kind === "tool_call") {
    const callId = str(p?.callId) || undefined;
    const tool = str(p?.tool) || str(p?.name);
    const rawIn = p?.input ?? p?.args ?? p?.arguments;
    const inp = isPlainRecord(rawIn) ? rawIn : typeof rawIn === "string" ? parseEventJson(rawIn) : undefined;
    const data: Record<string, unknown> = inp ? { ...inp, _rawInput: inp } : {};
    return {
      ...base,
      kind: "tool_call",
      ...(callId ? { callId } : {}),
      ...(tool ? { tool } : {}),
      ...(Object.keys(data).length ? { data: JSON.stringify(data) } : {}),
    };
  }
  if (ev.kind === "tool_result") {
    const callId = str(p?.callId) || undefined;
    const tool = str(p?.tool) || "tool";
    const err = p?.isError === true || p?.ok === false || Boolean(p?.error);
    if (isMessageTool(tool)) {
      const msg = legacyVisibleMessage(p);
      return msg
        ? { ...base, kind: "assistant", mode: "interim", ...(callId ? { callId } : {}), tool, text: msg }
        : { ...base, kind: "tool_result", ...(callId ? { callId } : {}), tool, ...(err ? { isError: true } : {}) };
    }
    const rv = p?.result ?? p?.output;
    let obj: Record<string, unknown> | undefined = Array.isArray(rv)
      ? { items: rv }
      : isPlainRecord(rv)
        ? { ...rv }
        : typeof rv === "string"
          ? (() => {
              try {
                const parsed: unknown = JSON.parse(rv);
                return Array.isArray(parsed) ? { items: parsed } : isPlainRecord(parsed) ? { ...parsed } : undefined;
              } catch {
                return undefined;
              }
            })()
          : undefined;
    if (p?.memorySynced === true) obj = { ...(obj ?? {}), memorySynced: true };
    if (typeof p?.error === "string" && p.error && !obj?.error) obj = { ...(obj ?? {}), error: p.error };
    const isError = err || obj?.ok === false || Boolean(obj?.error);
    return {
      ...base,
      kind: "tool_result",
      ...(callId ? { callId } : {}),
      tool,
      ...(isError ? { isError: true } : {}),
      ...(obj && Object.keys(obj).length ? { data: JSON.stringify(obj) } : {}),
    };
  }
  if (ev.kind === "question")
    return {
      ...base,
      kind: "question",
      ...(typeof p?.callId === "string" ? { callId: p.callId } : {}),
      tool: "ask_owner",
      data: JSON.stringify({ phase: "req", question: p ?? {} }),
    };
  if (ev.kind === "approval_req" || ev.kind === "approval_res") {
    const phase = ev.kind === "approval_req" ? "req" : "res";
    const tool = typeof p?.tool === "string" ? p.tool : undefined;
    return {
      ...base,
      kind: phase === "req" && tool === "ask_owner" ? "question" : "approval",
      ...(typeof p?.callId === "string" ? { callId: p.callId } : {}),
      ...(tool ? { tool } : {}),
      data: JSON.stringify({ ...(p ?? {}), phase }),
    };
  }
  if (ev.kind === "routine" || ev.kind === "delegation" || ev.kind === "deliverable" || ev.kind === "checkpoint")
    return { ...base, kind: ev.kind, data: ev.data };
  if (ev.kind === "plan") return { ...base, kind: "status", mode: "plan", data: ev.data };
  if (ev.kind === "done" || ev.kind === "stopped" || ev.kind === "error") {
    const state = ev.kind === "error" ? "failed" : ev.kind;
    const stopReason = typeof p?.reason === "string" ? p.reason : typeof p?.stopReason === "string" ? p.stopReason : undefined;
    const error = typeof p?.error === "string" ? p.error : typeof p?.message === "string" ? p.message : undefined;
    const errorKind = typeof p?.kind === "string" ? p.kind : typeof p?.errorKind === "string" ? p.errorKind : undefined;
    return {
      ...base,
      kind: "status",
      mode: state,
      ...(typeof p?.text === "string" && p.text ? { text: p.text } : {}),
      data: JSON.stringify({
        ...(p ?? {}),
        state,
        ...(stopReason !== undefined ? { stopReason } : {}),
        ...(error !== undefined ? { error } : {}),
        ...(errorKind !== undefined ? { errorKind } : {}),
      }),
    };
  }
  return undefined;
}

export function isAgentViewPayload(raw: unknown): raw is RemoteAgentViewPayload {
  return (
    isPlainRecord(raw) &&
    typeof raw.job === "string" &&
    raw.job.length > 0 &&
    typeof raw.revision === "number" &&
    isPlainRecord(raw.meta) &&
    typeof raw.meta.state === "string" &&
    Array.isArray(raw.entries)
  );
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
  }
  return undefined;
}

export function legacyGetToView(
  jobId: string,
  remote: Omit<RemoteAgentGetPayload, "job"> & { readonly job?: string },
  existing?: DemosTaskDetail,
): RemoteAgentViewPayload {
  const entries: DemosTurnEntry[] = [];
  for (const rawEv of remote.events) {
    const req = str(rawEv.requestId) || undefined;
    const converted = legacyEventToEntry({
      seq: Number(rawEv.seq),
      kind: rawEv.kind,
      at: Number(rawEv.at ?? 0),
      data: typeof rawEv.data === "string" ? rawEv.data : "{}",
      ...(req ? { requestId: req } : {}),
    });
    if (converted) entries.push(converted);
  }
  const firstUser = entries.find((e) => e.kind === "user");
  const ask = (firstUser?.text ? stripStandingInstructionsPrefix(firstUser.text) : "") || existing?.ask || jobId;
  const draft = remote.draftText?.trim();
  const live: RemoteAgentViewPayload["live"] =
    remote.state === "running"
      ? { phase: draft ? "streaming" : "thinking", ...(draft ? { text: remote.draftText } : {}) }
      : remote.state === "queued"
        ? { phase: "queued" }
        : undefined;
  const unread = remote.unread !== undefined ? Number(remote.unread) : undefined;
  const pollMs = remote.pollMs !== undefined ? Number(remote.pollMs) : undefined;
  const createdAt = existing?.createdAt ?? Number(entries[0]?.at ?? 0);
  const updatedAt = Number(entries.at(-1)?.at ?? existing?.updatedAt ?? createdAt);

  return {
    job: remote.job ?? jobId,
    revision: Number(entries.at(-1)?.entryId ?? existing?.revision ?? 0),
    meta: {
      state: remote.state,
      owner: remote.owner ?? existing?.owner ?? "",
      role: remote.role ?? existing?.role ?? "general",
      steps: Number(remote.steps ?? 0),
      tokens: Number(remote.tokens ?? 0),
      createdAt,
      updatedAt,
      ...(remote.bot !== undefined ? { bot: remote.bot } : existing?.bot ? { bot: existing.bot } : {}),
      ...(remote.projectId !== undefined ? { projectId: remote.projectId } : {}),
      ...(remote.holder !== undefined ? { holder: remote.holder } : {}),
      ...(remote.cap !== undefined ? { cap: remote.cap } : {}),
      ...(remote.profile !== undefined ? { profile: remote.profile } : {}),
      ...(remote.model !== undefined ? { model: remote.model } : {}),
      ask,
      ...(remote.text !== undefined ? { text: remote.text } : {}),
      ...(remote.stopReason !== undefined ? { stopReason: remote.stopReason } : {}),
      ...(remote.error !== undefined ? { error: remote.error } : {}),
      ...(unread !== undefined && Number.isFinite(unread) ? { unread } : {}),
      ...(pollMs !== undefined && Number.isFinite(pollMs) ? { pollMs } : {}),
    },
    entries,
    hasMoreBefore: false,
    ...(live ? { live } : {}),
    ...(remote.pending ? { pending: remote.pending } : {}),
    ...(remote.question ? { question: remote.question } : {}),
    ...(remote.plan ? { plan: remote.plan } : {}),
    ...(remote.checkpoints ? { checkpoints: remote.checkpoints } : {}),
    ...(remote.deliverables ? { deliverables: remote.deliverables } : {}),
  };
}

function isAgentGetPayload(raw: unknown): raw is RemoteAgentGetPayload {
  return isPlainRecord(raw) && typeof raw.state === "string" && Array.isArray(raw.events);
}

export async function callAgentView(
  agent: NonNullable<DemosCtx["svc.agent"]>,
  args: Args<typeof description, "view">,
): Promise<{ readonly view: RemoteAgentViewPayload; readonly gapped?: boolean }> {
  const fromEntryId = args.fromEntryId !== undefined ? Number(args.fromEntryId) : 0;
  let raw: unknown = await agent.call("view", args);
  if (!isAgentViewPayload(raw)) {
    const legacy = await agent.call("get", {
      job: args.job,
      ...(fromEntryId > 0 ? { after: fromEntryId } : {}),
    });
    if (isAgentGetPayload(legacy)) {
      const events = fromEntryId > 0 ? legacy.events.filter((ev) => Number(ev.seq) > fromEntryId) : legacy.events;
      raw = legacyGetToView(args.job, { ...legacy, events });
    }
  }
  if (!isAgentViewPayload(raw)) {
    throw Object.assign(new Error("This conversation is unavailable."), { word: "none", status: 404 });
  }
  let gapped = false;
  if (fromEntryId > 0 && raw.entries.length > 0) {
    let minNewId = Number.MAX_SAFE_INTEGER;
    for (const entry of raw.entries) {
      const id = Number(entry.entryId);
      if (Number.isFinite(id) && id > fromEntryId && id < minNewId) minNewId = id;
    }
    if (minNewId < Number.MAX_SAFE_INTEGER && minNewId > fromEntryId + 1) gapped = true;
  }
  return { view: raw, ...(gapped ? { gapped: true } : {}) };
}

export function mergeRemoteViewSnapshot(params: {
  readonly timing?: DemosTaskDetail["timing"];
  readonly jobId: string;
  readonly view: RemoteAgentViewPayload;
  readonly existing?: DemosTaskDetail | undefined;
  readonly committedEntries?: readonly DemosTurnEntry[] | undefined;
  readonly hasMoreBefore?: boolean | undefined;
  readonly beforeEntryId?: number | undefined;
  readonly cityDid: string;
  readonly now: number;
  readonly replaceEntries?: boolean | undefined;
}): DemosTaskDetail {
  const { jobId, view, existing, cityDid, now } = params;
  const meta = view.meta;
  const convChanged =
    view.conversationId !== undefined && existing?.conversationId !== undefined && view.conversationId !== existing.conversationId;
  const replace = Boolean(params.replaceEntries || convChanged);
  const entries = params.committedEntries ?? mergeSortedEntries(existing?.entries, view.entries, replace);

  const firstUser = entries.find((e) => e.kind === "user");
  const userAsk = firstUser?.text ? stripStandingInstructionsPrefix(firstUser.text) : "";
  const metaAsk = typeof meta.ask === "string" ? stripStandingInstructionsPrefix(meta.ask) : "";
  const resolvedAsk = userAsk || metaAsk || existing?.ask || jobId;

  const resolvedError =
    meta.state === "failed" ? (meta.error ?? extractEntryErrorText(entries)) : meta.state === "queued" ? meta.error : undefined;

  const isMessages = meta.replyMode === "messages" || messageTurnStart(entries) !== undefined;
  const settling = !replace && existing?.state === "running" && view.entries.length === 0 && view.live?.text === undefined;
  const rawLiveText = view.live?.text?.trim() ? view.live.text : settling ? existing?.draftText : undefined;
  const liveDraft = meta.state === "running" && !isMessages ? rawLiveText : undefined;
  const unread = meta.unread !== undefined ? Number(meta.unread) : undefined;

  const fieldInput: Record<string, unknown> = {
    owner: meta.owner,
    role: meta.role,
    state: meta.state,
    steps: meta.steps,
    tokens: meta.tokens,
    ...(meta.bot !== undefined ? { bot: meta.bot } : {}),
    ...(meta.profile !== undefined ? { profile: meta.profile } : {}),
    ...(meta.roomId !== undefined ? { roomId: meta.roomId } : {}),
    ...(view.pending ? { pending: view.pending } : {}),
    ...(view.question ? { question: view.question } : {}),
  };
  const contentInput: Record<string, unknown> = {
    ...(meta.text !== undefined ? { text: meta.text } : {}),
    ...(meta.stopReason !== undefined ? { stopReason: meta.stopReason } : {}),
    ...(view.plan ? { plan: view.plan } : {}),
    ...(view.checkpoints ? { checkpoints: view.checkpoints } : {}),
    ...(view.deliverables ? { deliverables: view.deliverables } : {}),
  };

  const hasMoreBefore = params.hasMoreBefore !== undefined ? params.hasMoreBefore : Boolean(view.hasMoreBefore);
  const rawBeforeEntryId = params.beforeEntryId ?? view.beforeEntryId ?? entries[0]?.entryId;
  const beforeEntryId = hasMoreBefore && rawBeforeEntryId !== undefined ? Number(rawBeforeEntryId) : undefined;
  const normalizedLive =
    view.live !== undefined && meta.state !== "done" && meta.state !== "stopped" && meta.state !== "failed"
      ? normalizeLiveState(view.live)
      : undefined;
  const normalizedQueued = view.queued && view.queued.length > 0 ? normalizeQueuedItems(view.queued) : undefined;
  const normalizedRecap = normalizeRecapProvenance(view.recapProvenance);

  return {
    job: jobId,
    ...(view.conversationId !== undefined ? { conversationId: Number(view.conversationId) } : {}),
    revision: Number(view.revision ?? 0),
    ...(params.timing ? { timing: params.timing } : {}),
    ...taskFields(fieldInput, cityDid, existing),
    ...(meta.replyMode === "messages" || meta.replyMode === "chat" ? { replyMode: meta.replyMode } : {}),
    ask: resolvedAsk,
    ...taskContent(contentInput, entries),
    ...(liveDraft !== undefined ? { draftText: liveDraft } : {}),
    ...(normalizedLive !== undefined ? { live: normalizedLive } : {}),
    ...(normalizedQueued && normalizedQueued.length > 0 ? { queued: normalizedQueued } : {}),
    ...(normalizedRecap ? { recapProvenance: normalizedRecap } : {}),
    ...(meta.errorKind ? { errorKind: meta.errorKind } : {}),
    ...(meta.inChat !== undefined ? { inChat: meta.inChat } : {}),
    ...(meta.hasBackgroundOrigin !== undefined ? { hasBackgroundOrigin: meta.hasBackgroundOrigin } : {}),
    ...(meta.delegatedChildren && meta.delegatedChildren.length > 0 ? { delegatedChildren: [...meta.delegatedChildren] } : {}),
    ...(unread !== undefined && Number.isFinite(unread) ? { unread } : {}),
    ...(resolvedError !== undefined ? { error: resolvedError } : {}),
    ...(hasMoreBefore ? { hasMoreBefore: true } : {}),
    ...(beforeEntryId !== undefined ? { beforeEntryId } : {}),
    entries,
    events: [],
    createdAt: existing?.createdAt ?? (Number(meta.createdAt) || now),
    updatedAt: now,
  };
}

export function mergeRemoteTaskSnapshot(params: {
  readonly timing?: DemosTaskDetail["timing"];
  readonly jobId: string;
  readonly remote: Omit<RemoteAgentGetPayload, "job"> & { readonly job?: string };
  readonly existing?: DemosTaskDetail | undefined;
  readonly cityDid: string;
  readonly now: number;
  readonly appendEvents: boolean;
}): DemosTaskDetail {
  const { jobId, remote, existing, cityDid, now, appendEvents } = params;
  const prevEvents = appendEvents ? (existing?.events ?? []) : [];
  const addedRaw = normalizeStreamEvents(
    remote.events.map((ev) => ({
      seq: Number(ev.seq),
      kind: ev.kind,
      at: Number(ev.at ?? 0),
      data: typeof ev.data === "string" ? ev.data : "{}",
      ...(str(ev.requestId) ? { requestId: str(ev.requestId) } : {}),
    })),
    Number(prevEvents.at(-1)?.seq ?? 0),
  ).events;
  const events: readonly DemosEventItem[] = addedRaw.length ? prevEvents.concat(addedRaw) : prevEvents;
  const incomingView = legacyGetToView(jobId, remote, existing);
  const existingEntries =
    appendEvents && existing
      ? (existing.entries ?? existing.events.map(legacyEventToEntry).filter((e): e is DemosTurnEntry => e !== undefined))
      : undefined;
  const entries = mergeSortedEntries(existingEntries, incomingView.entries, !appendEvents);

  const firstUser = entries.find((e) => e.kind === "user");
  const userAsk = firstUser?.text ? stripStandingInstructionsPrefix(firstUser.text) : "";
  const resolvedError =
    remote.state === "failed"
      ? (remote.error ?? extractEntryErrorText(entries) ?? extractErrorEventText(events))
      : remote.state === "queued"
        ? remote.error
        : undefined;
  const settling = appendEvents && existing?.state === "running" && !remote.events.length;
  const draftText = remote.draftText?.trim() ? remote.draftText : settling ? existing.draftText : undefined;
  const liveDraft = remote.state === "running" && messageTurnStart(entries) === undefined ? draftText : undefined;
  const unread = remote.unread !== undefined ? Number(remote.unread) : undefined;
  const live: DemosLiveState | undefined =
    remote.state === "running"
      ? { phase: liveDraft ? "streaming" : "thinking", ...(liveDraft ? { text: liveDraft } : {}) }
      : remote.state === "queued"
        ? { phase: "queued" }
        : undefined;

  return {
    job: jobId,
    ...(params.timing ? { timing: params.timing } : {}),
    ...taskFields(remote, cityDid, existing),
    ask: userAsk || existing?.ask || jobId,
    ...taskContent(remote, entries),
    ...(liveDraft !== undefined ? { draftText: liveDraft } : {}),
    ...(live ? { live } : {}),
    ...(unread !== undefined && Number.isFinite(unread) ? { unread } : {}),
    ...(resolvedError !== undefined ? { error: resolvedError } : {}),
    ...(appendEvents && existing?.eventsTruncated ? { eventsTruncated: true as const } : {}),
    entries,
    events,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

export function mergeListedJobSummary(params: {
  readonly summary: RemoteAgentListedJob;
  readonly existing?: DemosTaskDetail | undefined;
  readonly cityDid: string;
}): DemosTaskDetail {
  const { summary: j, existing, cityDid } = params;
  const cleanAsk = existing?.ask || (typeof j.ask === "string" ? stripStandingInstructionsPrefix(j.ask) : "") || j.job;

  return {
    job: j.job,
    ...(existing?.conversationId !== undefined ? { conversationId: existing.conversationId } : {}),
    ...(existing?.revision !== undefined ? { revision: existing.revision } : {}),
    ...(j.state === "done" && existing?.postDraftId ? { postDraftId: existing.postDraftId } : {}),
    ...taskFields({ ...j, pending: existing?.pending, question: existing?.question }, cityDid, existing),
    ask: cleanAsk,
    ...(!existing || existing.summaryOnly ? { summaryOnly: true as const } : {}),
    ...(existing?.eventsTruncated ? { eventsTruncated: true as const } : {}),
    ...(existing?.text !== undefined ? { text: existing.text } : {}),
    ...(j.state === "stopped" && existing?.stopReason !== undefined ? { stopReason: existing.stopReason } : {}),
    ...(existing?.state === j.state && existing.error !== undefined ? { error: existing.error } : {}),
    ...(existing?.errorKind !== undefined ? { errorKind: existing.errorKind } : {}),
    ...(existing?.inChat !== undefined ? { inChat: existing.inChat } : {}),
    ...(existing?.hasBackgroundOrigin !== undefined ? { hasBackgroundOrigin: existing.hasBackgroundOrigin } : {}),
    ...(existing?.delegatedChildren ? { delegatedChildren: existing.delegatedChildren } : {}),
    ...(existing?.recapProvenance ? { recapProvenance: existing.recapProvenance } : {}),
    ...(existing?.hasMoreBefore ? { hasMoreBefore: existing.hasMoreBefore } : {}),
    ...(existing?.beforeEntryId !== undefined ? { beforeEntryId: existing.beforeEntryId } : {}),
    ...(existing?.entries ? { entries: existing.entries } : {}),
    plan: existing?.plan ?? [],
    checkpoints: existing?.checkpoints ?? [],
    deliverables: existing?.deliverables ?? [],
    events: existing?.events ?? [],
    createdAt: Number(j.createdAt ?? existing?.createdAt ?? 0),
    updatedAt: Number(j.updatedAt ?? existing?.updatedAt ?? 0),
  };
}
