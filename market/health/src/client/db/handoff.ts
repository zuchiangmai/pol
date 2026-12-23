import type { DbClient } from "./client.ts";

export interface Channel {
  postMessage(m: unknown): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  close(): void;
}

export type TakeState = "idle" | "asking" | "waiting" | "silent";

const SILENT_MS = 5_000;
const AFTER_GONE = [0, 300, 1_000, 2_000, 4_000];

type Msg = { t: "ask" } | { t: "wait" } | { t: "gone" };
const isMsg = (x: unknown): x is Msg =>
  !!x && typeof x === "object" && ["ask", "wait", "gone"].includes((x as { t?: unknown }).t as string);

export interface Handoff {
  take(): Promise<void>;
  state(): TakeState;
  subscribe(fn: () => void): () => void;
  stop(): void;
}

export function createHandoff({
  db,
  channel,
  silentMs = SILENT_MS,
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
}: {
  db: Pick<DbClient, "status" | "subscribe" | "open" | "working" | "yieldTo" | "shared" | "leading" | "stuck">;
  channel: Channel | null;
  silentMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Handoff {
  let state: TakeState = "idle";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let yielding = false;
  const subs = new Set<() => void>();
  const set = (s: TakeState) => {
    state = s;
    for (const fn of [...subs]) fn();
  };
  const quiet = () => clearTimeout(timer);
  const unwatch = db.subscribe((s) => {
    if ((s.state === "ready" || s.state === "away") && state !== "idle") {
      quiet();
      set("idle");
      return;
    }
    const k = db.stuck();
    if (s.state !== "fail" || s.code !== "busy" || !k) return;
    quiet();
    const want = k === "silent" ? "silent" : "waiting";
    if (state !== want) set(want);
  });

  const openAfterGone = async () => {
    quiet();
    for (const ms of AFTER_GONE) {
      await sleep(ms);
      if (stopped) return;
      const s = await db.open();
      if (s.state !== "fail" || s.code !== "busy") break;
    }
    set("idle");
  };

  if (channel)
    channel.onmessage = ({ data }) => {
      if (!isMsg(data) || stopped) return;
      if (data.t === "ask") {
        if (db.shared()) {
          if (db.leading()) channel.postMessage({ t: "wait" });
          return;
        }
        if (db.status().state !== "ready" || yielding) return;
        yielding = true;
        if (db.working()) channel.postMessage({ t: "wait" });
        void db.yieldTo().then(() => {
          yielding = false;
          channel.postMessage({ t: "gone" });
        });
      } else if (state === "idle") {
      } else if (data.t === "wait") {
        quiet();
        set("waiting");
      } else void openAfterGone();
    };

  return {
    async take() {
      const s = await db.open();
      if (s.state !== "fail" || s.code !== "busy" || !channel || stopped || db.stuck()) return;
      set("asking");
      channel.postMessage({ t: "ask" });
      quiet();
      timer = setTimeout(() => {
        if (state === "asking") set("silent");
      }, silentMs);
    },
    state: () => state,
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    stop() {
      stopped = true;
      quiet();
      unwatch();
      if (channel) channel.onmessage = null;
      channel?.close();
    },
  };
}
