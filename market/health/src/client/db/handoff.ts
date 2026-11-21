/* 让库：健康的库同一时间只在一个标签页开着（db.worker.ts 的锁）。被占着的那一页点「在这里使用」，经同一网址各标签页
   共用的 BroadcastChannel 请占着的那一页让出；它跑完手上的长事务（导入、导出、合并）再收掉 worker、回一声，这一页就开库。
   让出的那一页记成 away，不自动重开（不然会和这一页抢锁），也有「在这里使用」，能再要回来。
   手机浏览器会冻住后台的标签页，冻住的收不到：等 SILENT_MS 没有回音就说一声，请人手动关掉它。 */
import type { DbClient } from "./client.ts";

/** BroadcastChannel 用到的部分；测试给一对假的 */
export interface Channel {
  postMessage(m: unknown): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  close(): void;
}

/** asking：问了，在等；waiting：对方在跑长事务，跑完会让；silent：没有回音 */
export type TakeState = "idle" | "asking" | "waiting" | "silent";

/** 等对方回音多久 */
export const SILENT_MS = 5_000;
/** 对方说让了以后，开库的几次尝试（毫秒后）：它的 worker 收掉、锁放开要一小会儿 */
const AFTER_GONE = [0, 300, 1_000, 2_000, 4_000];

type Msg = { t: "ask" } | { t: "wait" } | { t: "gone" };
const isMsg = (x: unknown): x is Msg =>
  !!x && typeof x === "object" && ["ask", "wait", "gone"].includes((x as { t?: unknown }).t as string);

export interface Handoff {
  /** 在这里使用：库没人占就直接开；占着就请对方让 */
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
  db: Pick<DbClient, "status" | "subscribe" | "open" | "working" | "yieldTo">;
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
  /* 这一页的库开好了（自己重试开到的也算），或者让给了别人：不再在问 */
  const unwatch = db.subscribe((s) => {
    if ((s.state === "ready" || s.state === "away") && state !== "idle") {
      quiet();
      set("idle");
    }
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
        /* 只有开着库的那一页回答 */
        if (db.status().state !== "ready" || yielding) return;
        yielding = true;
        if (db.working()) channel.postMessage({ t: "wait" });
        void db.yieldTo().then(() => {
          yielding = false;
          channel.postMessage({ t: "gone" });
        });
      } else if (state === "idle") {
        /* 不是这一页问的 */
      } else if (data.t === "wait") {
        quiet();
        set("waiting");
      } else void openAfterGone();
    };

  return {
    async take() {
      const s = await db.open();
      if (s.state !== "fail" || s.code !== "busy" || !channel || stopped) return;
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
