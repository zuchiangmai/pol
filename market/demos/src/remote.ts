import type { description } from "@pol/contract/svc/demos";
import type { Args, Ret } from "@pol/zu";
import type { DemosCtx } from "./bus.ts";
import { type DemosTaskDetail, type DemosTurnEntry, isPlainRecord, stripStandingInstructionsPrefix } from "./model.ts";
import { taskContent, taskFields } from "./storage.ts";
import {
  normalizeLiveState,
  normalizeQueuedItems,
  normalizeRecapProvenance,
  normalizeTurnEntry,
  type WireTurnEntryLike,
} from "./turn-store.ts";
import { messageTurnStart, parseEventJson } from "./turns.ts";

type Snapshot<T> = { readonly [K in keyof T]: Snapshot<T[K]> };
export type RemoteAgentViewPayload = Snapshot<Ret<typeof description, "view">>;
type RemoteAgentListedJob = Ret<typeof description, "list">["jobs"][number];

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

export async function callAgentView(
  agent: NonNullable<DemosCtx["svc.demos"]>,
  args: Args<typeof description, "view">,
): Promise<{ readonly view: RemoteAgentViewPayload; readonly gapped?: boolean }> {
  const fromEntryId = args.fromEntryId !== undefined ? Number(args.fromEntryId) : 0;
  const raw: unknown = await agent.call("view", args);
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

  const preserveExistingWindow = !replace && Boolean(existing && (existing.entries?.length ?? 0) > 0);
  const hasMoreBefore =
    params.hasMoreBefore !== undefined
      ? params.hasMoreBefore
      : preserveExistingWindow
        ? Boolean(existing?.hasMoreBefore)
        : Boolean(view.hasMoreBefore);
  const rawBeforeEntryId =
    params.beforeEntryId ??
    (preserveExistingWindow ? (existing?.beforeEntryId ?? entries[0]?.entryId) : (view.beforeEntryId ?? entries[0]?.entryId));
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
