import { readActivity, reportActivity, type Source } from "@pol/app-kit";
import type { DemosTaskDetail } from "./model.ts";
import type { LiveTurnSnapshot } from "./turn-store.ts";
import { isMessageTool, messageTurnStart, parseEventJson, projectHomeTurns } from "./turns.ts";

type Run = { threadId: string; runId: string };
type Reply = { id: string; role: "assistant"; content: string };
type Progress = { state: string; steps: number };
type Change = { op: "replace"; path: "/state"; value: string } | { op: "replace"; path: "/steps"; value: number };
type Interrupt = { id: string; reason: "input_required" | "confirmation"; responseSchema: Record<string, unknown> };
type Outcome = { type: "success" | "cancelled" } | { type: "interrupt"; interrupts: [Interrupt] };

export type AgentEvent =
  | ({ type: "RUN_STARTED"; protocolVersion: "1.0" } & Run)
  | { type: "STATE_SNAPSHOT"; snapshot: Progress }
  | { type: "STATE_DELTA"; delta: Change[] }
  | { type: "TEXT_MESSAGE_START"; messageId: string; role: "assistant" }
  | { type: "TEXT_MESSAGE_CONTENT"; messageId: string; delta: string }
  | { type: "TEXT_MESSAGE_END"; messageId: string }
  | { type: "MESSAGES_SNAPSHOT"; messages: Reply[] }
  | ({ type: "RUN_FINISHED"; outcome: Outcome } & Run)
  | { type: "RUN_ERROR"; message: string };

export interface AgentCursor extends Run, Progress {
  readonly owner: string;
  readonly bot: string;
  readonly text: string;
  readonly interruptId?: string;
  readonly open: boolean;
  readonly closed: boolean;
  readonly turn: number;
  readonly history: readonly Reply[];
  readonly messageSeq?: number;
}

function interruptOf(task: DemosTaskDetail): Interrupt | undefined {
  if (task.state !== "waiting_approval" || task.accessError) return;
  const { pending, question } = task;
  const id = pending?.callId ?? question?.callId;
  if (!id || (pending && question && (pending.tool !== "ask_owner" || pending.callId !== question.callId))) return;
  const ask = !!question || pending?.tool === "ask_owner";
  return {
    id,
    reason: ask ? "input_required" : "confirmation",
    responseSchema: {
      type: "object",
      properties: ask ? { choice: { type: "string", minLength: 1, maxLength: 2000 } } : { allow: { type: "boolean" } },
      required: [ask ? "choice" : "allow"],
      additionalProperties: false,
    },
  };
}

export function projectAgentEvents(
  task: DemosTaskDetail,
  previous?: AgentCursor,
  live?: LiveTurnSnapshot,
): { cursor: AgentCursor; events: AgentEvent[] } {
  const { job: threadId, state, steps, owner, bot } = task;
  const last = previous?.threadId === threadId && previous.owner === owner && previous.bot === bot ? previous : undefined;
  const active = !task.accessError && (state === "running" || state === "queued");
  const cancelled = state === "stopped" && (!task.stopReason || task.stopReason === "stopped by user");
  const interrupt = interruptOf(task);
  const start = task.accessError ? undefined : messageTurnStart(task.entries);
  const entries = task.accessError ? [] : (task.entries ?? []);
  const messageSeq = start === undefined ? undefined : entries.at(-1)?.entryId;
  const liveRawText = live ? live.rawText : (task.live?.text ?? task.draftText ?? "");
  const text = task.accessError || start !== undefined ? "" : state === "running" ? liveRawText : state === "done" ? (task.text ?? "") : "";
  if (
    !task.accessError &&
    last?.closed &&
    last.state === state &&
    last.text === text &&
    last.interruptId === interrupt?.id &&
    last.messageSeq === messageSeq
  )
    return { cursor: last, events: [] };
  const continuing = last && !last.closed ? last : undefined;
  const turn = continuing?.turn ?? (last?.turn ?? 0) + 1;
  const runId = continuing?.runId ?? `${threadId}:${task.updatedAt}:${turn}`;
  const messageId = `${runId}:reply`;
  let history = task.accessError ? [] : (last?.history ?? []);
  const events: AgentEvent[] = [];
  if (!continuing) events.push({ type: "RUN_STARTED", protocolVersion: "1.0", threadId, runId });
  if (!continuing || interrupt) {
    events.push({ type: "STATE_SNAPSHOT", snapshot: { state, steps } });
  } else {
    const delta: Change[] = [];
    if (continuing.state !== state) delta.push({ op: "replace", path: "/state", value: state });
    if (continuing.steps !== steps) delta.push({ op: "replace", path: "/steps", value: steps });
    if (delta.length) events.push({ type: "STATE_DELTA", delta });
  }

  if (start !== undefined && messageSeq !== last?.messageSeq) {
    const after = Math.max(start, last?.messageSeq ?? 0);
    const added: Reply[] = [];
    for (const bubble of projectHomeTurns(task)) {
      if (bubble.kind !== "assistant" || !bubble.replyPhase || bubble.seq <= after) continue;
      const id = `${threadId}:${bubble.id}`;
      added.push({ id, role: "assistant", content: bubble.text });
      events.push(
        { type: "TEXT_MESSAGE_START", messageId: id, role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: id, delta: bubble.text },
        { type: "TEXT_MESSAGE_END", messageId: id },
      );
    }
    if (added.length) history = [...history, ...added].slice(-120);
  }
  let open = continuing?.open ?? false;
  const prior = continuing?.text ?? "";
  const replace = !text.startsWith(prior);
  if (!replace && text.length > prior.length) {
    if (!open) events.push({ type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
    events.push({ type: "TEXT_MESSAGE_CONTENT", messageId, delta: text.slice(prior.length) });
    open = true;
  }
  if (open && (replace || !active)) {
    events.push({ type: "TEXT_MESSAGE_END", messageId });
    open = false;
  }
  const messages = (): Reply[] => (text ? [...history, { id: messageId, role: "assistant", content: text }] : [...history]);
  if (replace || interrupt || task.accessError) events.push({ type: "MESSAGES_SNAPSHOT", messages: messages() });
  if (!active) {
    if (interrupt) events.push({ type: "RUN_FINISHED", threadId, runId, outcome: { type: "interrupt", interrupts: [interrupt] } });
    else if (!task.accessError && (state === "done" || cancelled)) {
      events.push({ type: "RUN_FINISHED", threadId, runId, outcome: { type: state === "done" ? "success" : "cancelled" } });
    } else events.push({ type: "RUN_ERROR", message: "Unable to complete this request." });
  }
  return {
    events,
    cursor: {
      threadId,
      runId,
      bot,
      owner,
      state,
      steps,
      text,
      open,
      turn,
      closed: !active,
      history: !active && text ? messages().slice(-120) : history,
      ...(messageSeq === undefined ? {} : { messageSeq }),
      ...(interrupt ? { interruptId: interrupt.id } : {}),
    },
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

export function resumeAgentInput(task: DemosTaskDetail, input: unknown) {
  const interrupt = interruptOf(task);
  if (!interrupt || !record(input) || input.threadId !== task.job || !Array.isArray(input.resume) || input.resume.length !== 1) return;
  const entry: unknown = input.resume[0];
  if (!record(entry) || entry.interruptId !== interrupt.id) return;
  const { status, payload } = entry;
  const target = { job: task.job, callId: interrupt.id };
  const question = interrupt.reason === "input_required";
  if (status === "cancelled" && payload === undefined) {
    return { ...target, allow: false, choice: "", ...(question ? { skip: true } : {}) };
  }
  if (status !== "resolved" || !record(payload) || Object.keys(payload).length !== 1) return;
  if (question) {
    if (!Object.hasOwn(payload, "choice") || typeof payload.choice !== "string" || !payload.choice.trim() || payload.choice.length > 2000)
      return;
    return { ...target, allow: true, choice: payload.choice.trim() };
  }
  if (Object.hasOwn(payload, "allow") && typeof payload.allow === "boolean") return { ...target, allow: payload.allow, choice: "" };
}

type DemosSource = {
  getSnapshot(): {
    readonly me?: string | null;
    readonly city?: string | null;
    readonly activeBot: { readonly id: string };
    readonly active?: DemosTaskDetail;
  };
  subscribe(cb: () => void): () => void;
};
type ReportActivity = NonNullable<ReturnType<typeof reportActivity>>;
export type ClientEvent =
  | { type: "CUSTOM"; name: "pol.card"; value: import("@pol/app-kit").CardFeedback }
  | AgentEvent
  | ReportActivity
  | { type: "TOOL_CALL_START"; toolCallId: string; toolCallName: string }
  | { type: "TOOL_CALL_ARGS"; toolCallId: string; delta: string }
  | { type: "TOOL_CALL_END"; toolCallId: string }
  | { type: "TOOL_CALL_RESULT"; toolCallId: string; messageId: string; role: "tool"; content: string };

export function watchAgentEvents(
  source: DemosSource,
  job: string,
  emit: (event: ClientEvent) => void,
  watch?: (job: string, cb: (event: import("@pol/app-kit").CardFeedback) => void) => () => void,
  liveSource?: Source<ReadonlyMap<string, LiveTurnSnapshot>>,
) {
  const initial = source.getSnapshot();
  const owner = initial.me,
    bot = initial.activeBot.id,
    city = initial.city;
  let previous: AgentCursor | undefined;
  let seq = -1;
  let stopped = false;
  const activities = new Map<string, string>();
  const calls = new Set<string>();
  function sync() {
    const snap = source.getSnapshot();
    const task = snap.active;
    if (stopped) return;
    if (
      !owner ||
      !city ||
      snap.me !== owner ||
      snap.city !== city ||
      snap.activeBot.id !== bot ||
      !task ||
      task.job !== job ||
      task.bot !== bot ||
      task.owner !== owner ||
      task.scope !== "self"
    ) {
      stop();
      if (previous && !previous.closed) emit({ type: "RUN_ERROR", message: "Session ended." });
      return;
    }
    const live = liveSource?.getSnapshot().get(job);
    const { cursor, events } = projectAgentEvents(task, previous, live);
    if (!events.length && previous?.closed) return;
    previous = cursor;
    const end = events.at(-1);
    if (end?.type === "RUN_FINISHED" || end?.type === "RUN_ERROR") events.pop();
    const batch: ClientEvent[] = [...events];
    if (!task.accessError) {
      const entries = task.entries ?? [];
      for (const entry of entries) {
        if (entry.entryId <= seq) continue;
        seq = entry.entryId;
        if (cursor.messageSeq !== undefined || (entry.kind !== "tool_call" && entry.kind !== "tool_result")) continue;
        const data = entry.data ? parseEventJson(entry.data) : undefined;
        if (entry.kind === "tool_call" && data?.narrationOnly === true) continue;
        const toolCallId = entry.callId?.trim() ?? "";
        const toolName = entry.tool?.trim() ?? "";
        if (!toolCallId || toolCallId.length > 256 || isMessageTool(toolName)) continue;
        if (entry.kind === "tool_call" && /^[a-z0-9_.-]{1,96}$/i.test(toolName) && !calls.has(toolCallId)) {
          calls.add(toolCallId);
          batch.push(
            { type: "TOOL_CALL_START", toolCallId, toolCallName: toolName },
            { type: "TOOL_CALL_ARGS", toolCallId, delta: '{"redacted":true}' },
            { type: "TOOL_CALL_END", toolCallId },
          );
        } else if (entry.kind === "tool_result" && calls.delete(toolCallId)) {
          batch.push({
            type: "TOOL_CALL_RESULT",
            toolCallId,
            messageId: job + ":tool:" + entry.entryId,
            role: "tool",
            content: '{"redacted":true}',
          });
        }
      }
      for (const d of task.deliverables) {
        if (d.kind !== "report" || activities.get(d.id) === d.body) continue;
        const raw = parseEventJson(d.body)?.activity;
        const card = readActivity(raw, d.id);
        const view = card?.components.get("view");
        if (!card || !view || !("rows" in view)) continue;
        const validated = reportActivity(d.id, {
          kind: view.component === "Comparison" ? "comparison" : "chart",
          rows: card.data.get(view.rows["@path"].slice(1)),
          unit: view.unit,
        });
        if (validated) {
          activities.set(d.id, d.body);
          batch.push(validated);
        }
      }
    }
    if (end?.type === "RUN_FINISHED" || end?.type === "RUN_ERROR") batch.push(end);
    for (const event of batch) if (!stopped) emit(event);
  }
  const unsubscribe = watch?.(job, (value) => {
    if (!stopped) emit({ type: "CUSTOM", name: "pol.card", value });
  });
  const off = source.subscribe(sync);
  const offLive = liveSource?.subscribe(sync);
  function stop() {
    if (stopped) return;
    stopped = true;
    unsubscribe?.();
    off();
    offLive?.();
  }
  sync();
  return stop;
}
