import type { ValueMap } from "@pol/zu";
import {
  type DemosEventItem,
  type DemosTaskDetail,
  type DemosTurnEntry,
  isPlainRecord,
  stripStandingInstructionsPrefix,
} from "../src/model.ts";
import { isAgentViewPayload, mergeRemoteViewSnapshot, type RemoteAgentViewPayload } from "../src/remote.ts";
import { isMessageTool, parseEventJson } from "../src/turns.ts";

export interface TestAgentSnapshot {
  readonly job?: string;
  readonly projectId?: string;
  readonly bot?: string;
  readonly owner?: string;
  readonly holder?: string;
  readonly cap?: string;
  readonly role?: string;
  readonly profile?: string;
  readonly state: string;
  readonly steps: number | bigint;
  readonly tokens: number | bigint;
  readonly model?: string;
  readonly text?: string;
  readonly draftText?: string;
  readonly pollMs?: number | bigint;
  readonly stopReason?: string;
  readonly unread?: number | bigint;
  readonly error?: string;
  readonly pending?: RemoteAgentViewPayload["pending"];
  readonly question?: RemoteAgentViewPayload["question"];
  readonly plan?: RemoteAgentViewPayload["plan"];
  readonly checkpoints?: RemoteAgentViewPayload["checkpoints"];
  readonly deliverables?: RemoteAgentViewPayload["deliverables"];
  readonly events: readonly {
    readonly seq: number | bigint;
    readonly kind: string;
    readonly at: number | bigint;
    readonly data: string;
    readonly requestId?: string;
  }[];
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function testVisibleMessage(p: Record<string, unknown> | undefined): string | undefined {
  if (!p || !isMessageTool(p.tool) || p.isError === true || p.ok === false || p.error) return;
  const res = typeof p.result === "string" ? parseEventJson(p.result) : isPlainRecord(p.result) ? p.result : undefined;
  if (res?.ok === false || res?.error || res?.delivered === false) return;
  return str(res?.visibleMessage) || str(p.visibleMessage) || undefined;
}

export function testEventToEntry(ev: DemosEventItem): DemosTurnEntry | undefined {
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
      const msg = testVisibleMessage(p);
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

export function eventsToEntries(events: readonly DemosEventItem[]): readonly DemosTurnEntry[] {
  const byId = new Map<number, DemosTurnEntry>();
  for (const ev of events) {
    const entry = testEventToEntry(ev);
    if (entry) byId.set(entry.entryId, entry);
  }
  return [...byId.values()].sort((a, b) => a.entryId - b.entryId);
}

export function withEntries<T extends Omit<DemosTaskDetail, "entries"> & { readonly entries?: readonly DemosTurnEntry[] | undefined }>(
  task: T,
): Omit<T, "entries"> & { readonly entries?: readonly DemosTurnEntry[] } {
  if (task.entries && task.entries.length > 0) return { ...task, entries: task.entries };
  const { entries: _entries, ...rest } = task;
  if (task.events.length === 0) return rest;
  return { ...rest, entries: eventsToEntries(task.events) };
}

export function viewFromGet(jobId: string, remote: TestAgentSnapshot, existing?: DemosTaskDetail): RemoteAgentViewPayload {
  const entries: DemosTurnEntry[] = [];
  for (const rawEv of remote.events) {
    const req = str(rawEv.requestId) || undefined;
    const converted = testEventToEntry({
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

export function mergeTestSnapshot(params: {
  readonly timing?: DemosTaskDetail["timing"];
  readonly jobId: string;
  readonly remote: TestAgentSnapshot;
  readonly existing?: DemosTaskDetail | undefined;
  readonly cityDid: string;
  readonly now: number;
  readonly appendEvents: boolean;
}): DemosTaskDetail {
  const { timing, jobId, remote, existing, cityDid, now, appendEvents } = params;
  return mergeRemoteViewSnapshot({
    ...(timing ? { timing } : {}),
    jobId,
    view: viewFromGet(jobId, remote, existing),
    existing,
    cityDid,
    now,
    replaceEntries: !appendEvents,
  });
}

export function adaptAgentView<I extends Record<string, unknown> = ValueMap>(
  handler: (call: string, input: I) => unknown,
): (call: string, input: I) => Promise<ValueMap> {
  return async (call, input) => {
    if (call === "view") {
      const direct = await handler("view", input);
      if (isAgentViewPayload(direct)) return direct as unknown as ValueMap;
      const after = input.fromEntryId !== undefined ? Number(input.fromEntryId) : 0;
      const legacy = await handler("get", { ...input, after } as I);
      if (
        legacy &&
        typeof legacy === "object" &&
        "state" in legacy &&
        "events" in legacy &&
        Array.isArray((legacy as { events?: unknown }).events)
      ) {
        const rec = legacy as Record<string, unknown>;
        const job = typeof rec.job === "string" ? rec.job : String(input.job ?? "");
        const typed = legacy as TestAgentSnapshot;
        const events = after > 0 ? typed.events.filter((ev) => Number(ev.seq) > after) : typed.events;
        return viewFromGet(job, { ...typed, events }) as unknown as ValueMap;
      }
      return (legacy ?? {}) as ValueMap;
    }
    return (await handler(call, input)) as ValueMap;
  };
}
