import type { Cell } from "@pol/app-kit";
import type { Block, Live } from "./chat-flow.ts";
import type { Step } from "./lib/ai/protocol.ts";

/** A step of a verified call as shown: a check run per model node keeps each node's worst status. */
export interface StepRow extends Step {
  byNode?: Record<string, Step["status"]>;
}

const RANK: readonly Step["status"][] = ["info", "pass", "skip", "run", "fail"];
const worst = (list: readonly Step["status"][]): Step["status"] =>
  list.reduce<Step["status"]>((a, b) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a), "info");

const merge = (old: Step["status"] | undefined, next: Step["status"]): Step["status"] =>
  old === undefined || old === "run" || next === "run" ? next : worst([old, next]);

/** Adds a reported step: a check reported again keeps its worst result and what that report said, and a step that runs again starts over. */
export function addStep(list: readonly StepRow[], s: Step): StepRow[] {
  const i = list.findIndex((r) => r.id === s.id);
  const old = i >= 0 ? list[i] : undefined;
  const said = (status: Step["status"]) => {
    const detail = status === s.status || !old ? s.detail : old.detail;
    return detail ? { detail } : {};
  };
  let row: StepRow;
  if (s.node) {
    const byNode = { ...old?.byNode, [s.node]: merge(old?.byNode?.[s.node], s.status) };
    const status = worst(Object.values(byNode));
    row = { id: s.id, status, byNode, ...said(status) };
  } else {
    const status = merge(old?.status, s.status);
    row = { id: s.id, status, ...said(status) };
  }
  if (i < 0) return [...list, row];
  const next = list.slice();
  next[i] = row;
  return next;
}

/** The assistant's turn that runs or has just ended, kept with the wiring so it goes on while the person is on another page. */
export interface ChatRun {
  readonly session: string;
  /** What the running turn has so far; null once it ended */
  readonly live: Live | null;
  readonly steps: readonly StepRow[];
  readonly started: number;
  /** The stored answer once the turn ended, for a page that opened its conversation while it ran */
  readonly answer: { readonly uid: string; readonly blocks: Block[] } | null;
}

/** Starts, feeds and ends the one turn that runs; the chat page draws what the cell holds. */
export interface ChatRuns {
  /** Null while another turn runs: a turn is only ever stopped by stop, drop or close */
  start(session: string, first?: Block[]): AbortController | null;
  live(ctl: AbortController, l: Live): void;
  step(ctl: AbortController, s: Step): void;
  /** Starts the steps again with new first blocks, as when a report has been read and is now explained */
  again(ctl: AbortController, first: Block[]): void;
  end(ctl: AbortController, answer: { uid: string; blocks: Block[] }): void;
  /** Stops the turn that runs, if one does */
  stop(): void;
  /** Stops and forgets the turn of a conversation that was erased */
  drop(session: string): void;
  /** Stops the turn for good when the wiring goes away: nothing written after this reaches the cell */
  close(): void;
}

export function createChatRuns(cell: Pick<Cell<ChatRun | null>, "getSnapshot" | "set">, now: () => number): ChatRuns {
  let running: AbortController | null = null;
  let closed = false;
  const put = (ctl: AbortController, patch: Partial<ChatRun>) => {
    const r = cell.getSnapshot();
    if (r && !closed && ctl === running) cell.set({ ...r, ...patch });
  };
  const halt = () => {
    running?.abort();
    running = null;
  };
  return {
    start(session, first = []) {
      if (running || closed) return null;
      running = new AbortController();
      cell.set({ session, live: { blocks: first, streaming: "", thinking: "" }, steps: [], started: now(), answer: null });
      return running;
    },
    live: (ctl, l) => put(ctl, { live: l }),
    step: (ctl, s) => put(ctl, { steps: addStep(cell.getSnapshot()?.steps ?? [], s) }),
    again: (ctl, first) => put(ctl, { live: { blocks: first, streaming: "", thinking: "" }, steps: [], started: now() }),
    end(ctl, answer) {
      put(ctl, { live: null, answer });
      if (ctl === running) running = null;
    },
    stop: () => running?.abort(),
    drop(session) {
      if (cell.getSnapshot()?.session !== session) return;
      halt();
      cell.set(null);
    },
    close() {
      closed = true;
      halt();
    },
  };
}
