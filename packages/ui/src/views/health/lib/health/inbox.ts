/* 收件循环（协议 2.3、3.2；开发指导 M2「App：收件」）：
   GET /h/1/inbox/<pk>?after=<seq> → 逐份 HPKE 打开 → checkResult 验 → ingest 入库。
   游标只在一份处理完（入库、跳过或丢弃）以后才推进；验不了的（later）停住，游标留在它前面，后面的不处理。
   入库本身不在这里：ingest 由调用方给（以后接 db/write.ts），它负责查 id、整份进待审等。
   不放界面文字：只返回代码和状态，界面订阅 subscribe 画「正在收取结果（1/2）」。 */
import { unb64url } from "../v02/sign.js";
import type { HealthOs } from "./os.ts";
import { hpkeOpen } from "./proto/hpke.ts";
import { type Net, readReply } from "./proto/request.ts";
import { checkResult, type LabKey } from "./proto/result.ts";
import type { KeyStore } from "./store/keys.ts";

const INFO = new TextEncoder().encode("sibian-health-1");
/* 解码后上限 8 MiB（协议 2.2） */
const MAX_CT = 8 * 1024 * 1024;

/** saved：新入库；seen：这个 id 已入过库（含擦除留下的墓碑），跳过。 */
export type Ingest = (doc: Record<string, unknown>, plain: Uint8Array) => Promise<"saved" | "seen">;

export interface InboxDeps {
  os: HealthOs;
  keys: KeyStore;
  net: Net;
  /** App 内建的检测室公钥清单 */
  labKeys: LabKey[];
  ingest: Ingest;
}

export type Phase = "idle" | "fetching" | "opening" | "verifying" | "saving" | "done";
/** index 是正在处理第几份（从 1 数），total 是这一趟已取到的共几份 */
export interface InboxState {
  phase: Phase;
  index: number;
  total: number;
}

export interface PollResult {
  /** done：取完；stalled：停在一份验不了的前面（下次再试）；error：见 code；nokey：还没有登记过的钥匙，没发任何请求；unconfigured：检测室公钥清单是空的，没发任何请求（否则每一份都会被当成「钥匙不在清单里」丢弃，游标推过去就收不回来了） */
  status: "done" | "stalled" | "error" | "nokey" | "unconfigured";
  saved: number;
  seen: number;
  dropped: number;
  /** status 为 error 时：网络和后端的码（request.ts 的 Code），或本地的 ingest */
  code?: string;
}

export interface Inbox {
  /** 取一趟。同一时刻只跑一趟：重叠的调用拿到同一个结果 */
  pollOnce(): Promise<PollResult>;
  state(): InboxState;
  subscribe(fn: (s: InboxState) => void): () => void;
}

interface Item {
  seq: number;
  ct: string;
}

export function createInbox(deps: InboxDeps): Inbox {
  let state: InboxState = { phase: "idle", index: 0, total: 0 };
  const subs = new Set<(s: InboxState) => void>();
  const emit = (phase: Phase, index = state.index, total = state.total) => {
    state = { phase, index, total };
    for (const fn of subs) fn(state);
  };
  let running: Promise<PollResult> | null = null;

  const run = async (): Promise<PollResult> => {
    const { os, keys, net } = deps;
    const out: PollResult = { status: "done", saved: 0, seen: 0, dropped: 0 };
    const pk = await keys.registeredPk();
    const sk = pk ? await keys.secret() : null;
    if (!deps.labKeys.length) return { ...out, status: "unconfigured" };
    if (!pk || !sk) return { ...out, status: "nokey" };
    const ctx = {
      me: os.me().id,
      labKeys: deps.labKeys,
      assertOf: async (by: string, did?: string) => (await os.didOf(by, did))?.assert ?? null,
    };
    let reregistered = false;
    let total = 0;
    let index = 0;

    for (;;) {
      const after = await keys.cursor(pk);
      emit("fetching", index, total);
      let res: Response;
      try {
        res = await net.fetch(`${net.base}/h/1/inbox/${pk}${after === null ? "" : `?after=${after}`}`);
      } catch {
        return { ...out, status: "error", code: "network" };
      }
      const r = await readReply<{ items?: Item[]; more?: boolean }>(res);
      if (!r.ok) {
        if (r.code !== "unknown") return { ...out, status: "error", code: r.code };
        /* 后端不认这把公钥：重新登记，游标归零，重收到的靠 id 去重（协议 3.2）。一趟只重来一次 */
        if (reregistered) return { ...out, status: "error", code: "unknown" };
        reregistered = true;
        const again = await keys.register();
        if (!again.ok) return { ...out, status: "error", code: again.code };
        await keys.resetCursor(pk);
        continue;
      }
      const items = r.body.items;
      if (!Array.isArray(items)) return { ...out, status: "error", code: "server" };
      total += items.length;

      for (const item of items) {
        index++;
        emit("opening", index, total);
        let plain: Uint8Array | null = null;
        try {
          const bytes = unb64url(item.ct);
          if (bytes.length <= MAX_CT) plain = await hpkeOpen(sk, bytes.subarray(0, 32), bytes.subarray(32), { info: INFO });
        } catch {
          plain = null;
        }
        if (!plain) {
          await drop(item.seq);
          continue;
        }
        emit("verifying", index, total);
        let verdict: Awaited<ReturnType<typeof checkResult>>;
        try {
          verdict = await checkResult(plain, ctx);
        } catch {
          /* 查不到签名人（os.didOf 抛错）：和 later 一样，不当作处理完 */
          verdict = { ok: false, later: true };
        }
        if (!verdict.ok) {
          if ("later" in verdict) return { ...out, status: "stalled" };
          await drop(item.seq);
          continue;
        }
        emit("saving", index, total);
        let got: "saved" | "seen";
        try {
          got = await deps.ingest(verdict.doc, plain);
        } catch (e) {
          /* 签名验过、但结果文件本身不合格（设备号写法不对、at 或 obs 不对）：重试也不会好，当丢弃，不然它会把这把公钥后面的结果都卡住 */
          if ((e as { code?: string })?.code === "bad_result") {
            await drop(item.seq);
            continue;
          }
          return { ...out, status: "error", code: "ingest" };
        }
        if (got === "saved") out.saved++;
        else out.seen++;
        await keys.setCursor(pk, item.seq);
      }
      if (!r.body.more) return out;
    }

    /* 丢弃也算处理完：计数、游标推过去 */
    async function drop(seq: number) {
      out.dropped++;
      await keys.addDrop(pk as string);
      await keys.setCursor(pk as string, seq);
    }
  };

  return {
    state: () => state,
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    pollOnce() {
      running ??= run().finally(() => {
        running = null;
        if (state.phase !== "idle") emit("done");
      });
      return running;
    },
  };
}
