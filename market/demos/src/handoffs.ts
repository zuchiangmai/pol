import { type DemosEventItem, type DemosTaskDetail, parseBodyJson } from "./model.ts";

type HandoffState = "running" | "waiting_approval" | "done" | "stopped" | "failed";

export type DemosHandoffTurn = {
  readonly kind: "handoff";
  readonly id: string;
  readonly seq: number;
  readonly at: number;
  readonly fromBot: string;
  readonly fromJob?: string;
  readonly toBot: string;
  readonly summary: string;
  readonly ask: string;
  readonly includeWorkspace: boolean;
} & (
  | { readonly direction: "incoming" }
  | {
      readonly direction: "outgoing";
      readonly toJob: string;
      readonly handoffSeq: number;
      readonly state?: HandoffState;
      readonly deliverableIds: readonly string[];
    }
);

function handoffState(value: unknown): HandoffState | undefined {
  switch (value) {
    case "running":
    case "waiting_approval":
    case "done":
    case "stopped":
    case "failed":
      return value;
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function handoffEntries(events: readonly DemosEventItem[], source?: Pick<DemosTaskDetail, "job" | "bot">) {
  const entries = new Map<number, DemosHandoffTurn>();
  const firstSeq = events.find((event) => event.seq > 0)?.seq ?? 0;
  for (const ev of events) {
    if (ev.kind !== "handoff") continue;
    const data = parseBodyJson(ev.data);
    if (!data) continue;
    const fromBot = text(data.fromBot);
    const toBot = text(data.toBot);
    const fromJob = text(data.fromJob);
    const toJob = text(data.toJob);
    if (!fromBot || !toBot || fromBot === toBot) continue;
    const incoming = !toJob && data.phase === undefined;
    if (source && (incoming ? toBot !== source.bot : fromBot !== source.bot || (fromJob && fromJob !== source.job))) continue;
    const common = {
      seq: ev.seq,
      at: ev.at,
      fromBot,
      toBot,
      ...(fromJob ? { fromJob } : {}),
      summary: text(data.summary),
      ask: !incoming && data.delegated === true ? "" : text(data.ask),
      includeWorkspace: data.includeWorkspace === true,
    };
    if (incoming) {
      entries.set(ev.seq, { ...common, kind: "handoff", id: `handoff-${ev.seq}`, direction: "incoming" });
      continue;
    }
    if (!toJob) continue;
    if (data.phase === "result") {
      const key = data.handoffSeq;
      const state = handoffState(data.state);
      if (!state || !fromJob || typeof key !== "number" || !Number.isSafeInteger(key) || key < 1 || key >= ev.seq) continue;
      const request = entries.get(key);
      if (!request && key >= firstSeq) continue;
      if (
        request &&
        (request.direction !== "outgoing" ||
          request.fromBot !== fromBot ||
          request.toBot !== toBot ||
          request.toJob !== toJob ||
          (request.fromJob && request.fromJob !== fromJob) ||
          request.seq >= ev.seq)
      )
        continue;
      const deliverableIds =
        state === "done" && Array.isArray(data.deliverableIds) ? [...new Set(data.deliverableIds.map(text).filter(Boolean))] : [];
      entries.set(key, {
        ...common,
        id: `handoff-${key}`,
        kind: "handoff",
        direction: "outgoing",
        handoffSeq: key,
        toJob,
        ask: request?.ask ?? common.ask,
        includeWorkspace: request?.includeWorkspace ?? common.includeWorkspace,
        state,
        deliverableIds,
      });
    } else if (data.phase === "sent" || data.phase === undefined) {
      entries.set(ev.seq, {
        ...common,
        id: `handoff-${ev.seq}`,
        kind: "handoff",
        direction: "outgoing",
        handoffSeq: ev.seq,
        toJob,
        ...(data.phase === "sent" ? { state: "running" } : {}),
        deliverableIds: [],
      });
    }
  }
  return entries.values();
}

export function hasPendingHandoff(events: readonly DemosEventItem[]): boolean {
  for (const turn of handoffEntries(events)) {
    if (turn.direction === "outgoing" && (turn.state === "running" || turn.state === "waiting_approval")) return true;
  }
  return false;
}

export function waitingForDraft(task: DemosTaskDetail): boolean {
  return task.state === "stopped" && task.stopReason === "Waiting for a delegated draft." && hasPendingHandoff(task.events);
}

export function handoffTurns(detail: DemosTaskDetail): ReadonlyMap<number, DemosHandoffTurn> {
  const turns = new Map<number, DemosHandoffTurn>();
  for (const turn of handoffEntries(detail.events, detail)) turns.set(turn.seq, turn);
  return turns;
}

export function isHandoffPrompt(turn: DemosHandoffTurn | undefined, prompt: string): boolean {
  return turn?.direction === "incoming" && prompt === `[Handoff from ${turn.fromBot}]\nSummary: ${turn.summary}\n\nTask: ${turn.ask}`;
}
