import type { DemosMessageBlock, DemosThreadState } from "@pol/contract/svc/demos";
import {
  type DemosCheckpoint,
  type DemosDeliverable,
  type DemosEventItem,
  type DemosPending,
  type DemosPlanStep,
  type DemosQuestion,
  type DemosTaskDetail,
  type DemosTurnEntry,
  isPlainRecord,
  stripStandingInstructionsPrefix,
} from "../src/model.ts";
import type { RemoteThreadSnapshot, WireMessageLike } from "../src/remote.ts";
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
  readonly steps?: number | bigint;
  readonly tokens?: number | bigint;
  readonly model?: string;
  readonly text?: string;
  readonly draftText?: string;
  readonly pollMs?: number | bigint;
  readonly stopReason?: string;
  readonly unread?: number | bigint;
  readonly error?: string;
  readonly errorKind?: string;
  readonly pending?: DemosPending;
  readonly question?: DemosQuestion;
  readonly plan?: readonly DemosPlanStep[];
  readonly checkpoints?: readonly DemosCheckpoint[];
  readonly deliverables?: readonly DemosDeliverable[];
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

export function wireStateFromTest(state: string): DemosThreadState {
  if (state === "done" || state === "idle") return "idle";
  if (state === "waiting_approval" || state === "waiting_input") return "waiting_input";
  if (state === "failed") return "failed";
  if (state === "stopped") return "stopped";
  return "running";
}

export function makeWireMessage(opts: {
  readonly threadId: string;
  readonly seq: number;
  readonly eventSeq?: number;
  readonly role: "user" | "bot" | "system";
  readonly blocks: readonly DemosMessageBlock[];
  readonly at?: number;
  readonly requestId?: string;
  readonly authorDid?: string;
  readonly authorBotId?: string;
}): WireMessageLike {
  return {
    seq: opts.seq,
    eventSeq: opts.eventSeq ?? opts.seq,
    messageId: `msg_${opts.threadId}_${opts.seq}`,
    threadId: opts.threadId,
    role: opts.role,
    ...(opts.authorDid !== undefined ? { authorDid: opts.authorDid } : {}),
    ...(opts.authorBotId !== undefined ? { authorBotId: opts.authorBotId } : {}),
    ...(opts.requestId !== undefined ? { requestId: opts.requestId } : {}),
    createdAt: opts.at ?? 0,
    blocksJson: JSON.stringify(opts.blocks),
  };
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

export function eventsToWireMessages(
  threadId: string,
  events: TestAgentSnapshot["events"],
  pending?: DemosPending,
  question?: DemosQuestion,
): WireMessageLike[] {
  const messages: WireMessageLike[] = [];
  let maxSeq = 0;
  for (const rawEv of events) {
    const seq = Math.trunc(Number(rawEv.seq));
    if (seq > maxSeq) maxSeq = seq;
    const at = Number(rawEv.at ?? 0);
    const req = str(rawEv.requestId) || undefined;
    const p = parseEventJson(rawEv.data);
    if (rawEv.kind === "user" || rawEv.kind === "steer") {
      const text = typeof p?.text === "string" ? p.text : typeof p?.ask === "string" ? p.ask : "";
      const blocks: DemosMessageBlock[] = [];
      if (text) blocks.push({ kind: "text", text });
      if (Array.isArray(p?.attachments)) {
        for (const a of p.attachments) {
          const name = typeof a === "string" ? a : isPlainRecord(a) && typeof a.name === "string" ? a.name : "";
          const mime = isPlainRecord(a) && typeof a.mime === "string" ? a.mime : "application/octet-stream";
          if (name) blocks.push({ kind: "file", name, mime, sizeBytes: 0 });
        }
      }
      messages.push(makeWireMessage({ threadId, seq, role: "user", blocks, at, ...(req ? { requestId: req } : {}) }));
    } else if (rawEv.kind === "assistant") {
      const text = typeof p?.text === "string" ? p.text : "";
      const interim = p?.awaitingVerification === true;
      if (text) {
        messages.push(
          makeWireMessage({ threadId, seq, role: "bot", blocks: [{ kind: "text", text, ...(interim ? { interim: true } : {}) }], at }),
        );
      }
    } else if (rawEv.kind === "question") {
      const qId = str(p?.callId) || `q_${seq}`;
      const prompt = str(p?.prompt);
      const options = Array.isArray(p?.options) ? p.options.map(String) : [];
      messages.push(
        makeWireMessage({
          threadId,
          seq,
          role: "bot",
          blocks: [{ kind: "question", questionId: qId, prompt, options, status: "pending" }],
          at,
        }),
      );
    } else if (rawEv.kind === "approval_req" || rawEv.kind === "approval_res") {
      const isReq = rawEv.kind === "approval_req";
      const tool = str(p?.tool) || "action";
      const workId = str(p?.callId) || `w_${seq}`;
      if (tool === "ask_owner") {
        const prompt = str(p?.prompt) || (isPlainRecord(p?.question) ? str(p.question.prompt) : "");
        const options = Array.isArray(p?.options) ? p.options.map(String) : [];
        const answer = typeof p?.answer === "string" ? p.answer : undefined;
        messages.push(
          makeWireMessage({
            threadId,
            seq,
            role: "bot",
            blocks: [
              {
                kind: "question",
                questionId: workId,
                prompt,
                options,
                status: isReq ? "pending" : p?.expired === true ? "expired" : "answered",
                ...(answer !== undefined ? { answer } : {}),
              },
            ],
            at,
          }),
        );
      } else {
        const status = isReq
          ? "pending"
          : p?.status === "sign_failed"
            ? "sign_failed"
            : p?.status === "expired"
              ? "expired"
              : p?.allow === true
                ? "submitted"
                : "declined";
        messages.push(
          makeWireMessage({
            threadId,
            seq,
            role: "bot",
            blocks: [
              {
                kind: "device_work",
                workId,
                connector: str(p?.connector) || "device",
                action: tool,
                summary: str(p?.summary) || tool,
                payloadJson: typeof p?.input === "string" ? p.input : JSON.stringify(p?.input ?? {}),
                status,
                ...(typeof p?.errorReason === "string" ? { errorReason: p.errorReason } : {}),
              },
            ],
            at,
          }),
        );
      }
    } else if (rawEv.kind === "deliverable") {
      const id = str(p?.id) || `art_${seq}`;
      messages.push(
        makeWireMessage({
          threadId,
          seq,
          role: "bot",
          blocks: [
            {
              kind: "artifact",
              artifactId: id,
              name: str(p?.title) || id,
              version: 1,
              mime: "application/json",
              artifactKind: str(p?.kind) || "output",
              description: str(p?.summary),
              sizeBytes: 0,
            },
          ],
          at,
        }),
      );
    } else if (rawEv.kind === "tool_call") {
      const rawIn = p?.input ?? p?.args ?? p?.arguments;
      const detail = isPlainRecord(rawIn) ? JSON.stringify(rawIn) : typeof rawIn === "string" ? rawIn : undefined;
      messages.push(
        makeWireMessage({
          threadId,
          seq,
          role: "bot",
          blocks: [
            {
              kind: "tool",
              callId: str(p?.callId) || `call_${seq}`,
              tool: str(p?.tool) || str(p?.name) || "tool",
              status: "running",
              ...(detail ? { detail } : {}),
            },
          ],
          at,
        }),
      );
    } else if (rawEv.kind === "tool_result") {
      const tool = str(p?.tool) || "tool";
      const isError = p?.isError === true || p?.ok === false || Boolean(p?.error);
      const rv = p?.result ?? p?.output;
      const obj = Array.isArray(rv) ? { items: rv } : isPlainRecord(rv) ? rv : typeof rv === "string" ? parseEventJson(rv) : undefined;
      const payload = obj ?? (p?.error ? { error: p.error } : {});
      messages.push(
        makeWireMessage({
          threadId,
          seq,
          role: "bot",
          blocks: [
            {
              kind: "tool",
              callId: str(p?.callId) || `call_${seq}`,
              tool,
              status: isError ? "error" : "done",
              ...(isError ? { failed: true } : {}),
              detail: JSON.stringify(payload),
            },
          ],
          at,
        }),
      );
    } else if (rawEv.kind === "routine" || rawEv.kind === "delegation") {
      messages.push(
        makeWireMessage({
          threadId,
          seq,
          role: "system",
          blocks: [{ kind: "card_feedback", action: rawEv.kind, payloadJson: rawEv.data }],
          at,
        }),
      );
    } else if (rawEv.kind === "done" || rawEv.kind === "stopped") {
      const text = typeof p?.text === "string" ? p.text : "";
      if (text) {
        messages.push(makeWireMessage({ threadId, seq, role: "bot", blocks: [{ kind: "text", text }], at }));
      } else {
        messages.push(makeWireMessage({ threadId, seq, role: "system", blocks: [{ kind: "text", text: rawEv.kind }], at }));
      }
    } else if (rawEv.kind === "error") {
      const summary = str(p?.error) || str(p?.message) || "Task failed.";
      messages.push(
        makeWireMessage({
          threadId,
          seq,
          role: "bot",
          blocks: [{ kind: "error", summary, ...(typeof p?.kind === "string" ? { errorKind: p.kind } : {}) }],
          at,
        }),
      );
    }
  }
  const hasQuestionBlock = question && messages.some((m) => m.blocksJson.includes(question.callId));
  if (question && !hasQuestionBlock) {
    maxSeq += 1;
    messages.push(
      makeWireMessage({
        threadId,
        seq: maxSeq,
        role: "bot",
        blocks: [
          {
            kind: "question",
            questionId: question.callId,
            prompt: question.prompt,
            options: [...question.options],
            status: "pending",
          },
        ],
      }),
    );
  }
  const hasPendingBlock = pending && messages.some((m) => m.blocksJson.includes(pending.callId));
  if (pending && pending.tool !== "ask_owner" && !hasPendingBlock) {
    maxSeq += 1;
    messages.push(
      makeWireMessage({
        threadId,
        seq: maxSeq,
        role: "bot",
        blocks: [
          {
            kind: "device_work",
            workId: pending.callId,
            connector: "device",
            action: pending.tool,
            summary: pending.tool,
            payloadJson: pending.input,
            status: "pending",
          },
        ],
      }),
    );
  }
  return messages;
}

export function threadSnapshotFromTest(jobId: string, remote: TestAgentSnapshot, existing?: DemosTaskDetail): RemoteThreadSnapshot {
  const threadId = remote.job ?? jobId;
  const messages = eventsToWireMessages(threadId, remote.events, remote.pending, remote.question);
  const firstUserMsg = messages.find((m) => m.role === "user");
  let firstUserText = "";
  if (firstUserMsg) {
    try {
      const parsed = JSON.parse(firstUserMsg.blocksJson) as Array<{ kind?: string; text?: string }>;
      firstUserText = parsed.find((b) => b.kind === "text")?.text ?? "";
    } catch {}
  }
  const title = (firstUserText ? stripStandingInstructionsPrefix(firstUserText) : "") || existing?.ask || threadId;
  const wireState = wireStateFromTest(remote.state);
  const draft = remote.draftText?.trim();
  const live: RemoteThreadSnapshot["live"] =
    wireState === "running" ? { phase: draft ? "streaming" : "thinking", ...(draft ? { text: remote.draftText } : {}) } : undefined;
  const unread = remote.unread !== undefined ? Number(remote.unread) : undefined;
  const createdAt = existing?.createdAt ?? Number(messages[0]?.createdAt ?? 0);
  const updatedAt = Number(messages.at(-1)?.createdAt ?? existing?.updatedAt ?? createdAt);
  const cursor = Number(messages.at(-1)?.eventSeq ?? existing?.eventCursor ?? 0);

  return {
    thread: {
      threadId,
      botId: remote.bot ?? existing?.bot ?? "demos",
      ownerDid: remote.holder ?? remote.owner ?? existing?.owner ?? "",
      title,
      state: wireState,
      tokens: Number(remote.tokens ?? 0),
      artifactCount: remote.deliverables?.length ?? 0,
      ...(unread !== undefined && Number.isFinite(unread) ? { unread } : {}),
      ...(remote.error !== undefined ? { error: remote.error } : {}),
      ...(remote.errorKind !== undefined ? { errorKind: remote.errorKind } : {}),
      createdAt,
      updatedAt,
    },
    messages,
    cursor,
    hasMoreBefore: false,
    queued: [],
    ...(live ? { live } : {}),
    ...(remote.deliverables && remote.deliverables.length > 0
      ? {
          deliverables: remote.deliverables.map((d) => ({
            id: d.id,
            kind: d.kind,
            title: d.title,
            summary: d.summary,
            body: d.body,
            createdAt: d.createdAt,
            ...(d.blobs.length > 0
              ? {
                  blobs: d.blobs.map((b) => ({
                    path: b.path,
                    cid: b.cid,
                    mime: b.mime,
                    size: b.size,
                    ...(b.alt ? { alt: b.alt } : {}),
                  })),
                }
              : {}),
          })),
        }
      : {}),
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
  const incomingEntries = eventsToEntries(
    remote.events.map((ev) => ({
      seq: Number(ev.seq),
      kind: ev.kind,
      at: Number(ev.at ?? 0),
      data: typeof ev.data === "string" ? ev.data : "{}",
      ...(ev.requestId ? { requestId: ev.requestId } : {}),
    })),
  );
  const byId = new Map<number, DemosTurnEntry>();
  if (appendEvents && existing?.entries) {
    for (const e of existing.entries) byId.set(e.entryId, e);
  }
  for (const e of incomingEntries) byId.set(e.entryId, e);
  const entries = [...byId.values()].sort((a, b) => a.entryId - b.entryId);
  const firstUser = entries.find((e) => e.kind === "user");
  const ask = (firstUser?.text ? stripStandingInstructionsPrefix(firstUser.text) : "") || existing?.ask || jobId;
  const draftText = remote.draftText?.trim() ? remote.draftText : undefined;
  const owner = remote.owner ?? existing?.owner ?? "";
  return {
    job: remote.job ?? jobId,
    revision: Number(entries.at(-1)?.entryId ?? existing?.revision ?? 0),
    ...(timing ? { timing } : {}),
    bot: remote.bot ?? existing?.bot ?? "demos",
    owner,
    scope: owner === cityDid ? "city" : "self",
    role: (remote.role as DemosTaskDetail["role"]) ?? existing?.role ?? "general",
    ...(remote.profile ? { profile: remote.profile } : existing?.profile ? { profile: existing.profile } : {}),
    state: remote.state,
    ask,
    steps: Number(remote.steps ?? existing?.steps ?? 0),
    tokens: Number(remote.tokens ?? existing?.tokens ?? 0),
    ...(remote.text !== undefined ? { text: remote.text } : {}),
    ...(draftText !== undefined ? { draftText } : {}),
    ...(remote.stopReason !== undefined ? { stopReason: remote.stopReason } : {}),
    ...(remote.error !== undefined ? { error: remote.error } : {}),
    ...(remote.errorKind !== undefined ? { errorKind: remote.errorKind } : {}),
    ...(remote.unread !== undefined ? { unread: Number(remote.unread) } : {}),
    ...(remote.pending ? { pending: remote.pending } : {}),
    ...(remote.question ? { question: remote.question } : {}),
    plan: remote.plan ? [...remote.plan] : [],
    checkpoints: remote.checkpoints ? [...remote.checkpoints] : [],
    deliverables: remote.deliverables ? [...remote.deliverables] : [],
    entries,
    events: [],
    createdAt: existing?.createdAt ?? Number(entries[0]?.at ?? now),
    updatedAt: Number(entries.at(-1)?.at ?? now),
  };
}
