import { unb64url } from "../sig.ts";
import type { HealthOs } from "./os.ts";
import { hpkeOpen } from "./proto/hpke.ts";
import { type Net, readReply } from "./proto/request.ts";
import { checkResult, type LabKey, type ResultContext } from "./proto/result.ts";
import type { KeyStore } from "./store/keys.ts";

const INFO = new TextEncoder().encode("sibian-health-1");
const MAX_CT = 8 * 1024 * 1024;

const LATER_MS = 24 * 3_600_000;

/** saved：新入库；seen：这个 id 已入过库（含擦除留下的墓碑），跳过。 */
export type Ingest = (doc: Record<string, unknown>, plain: Uint8Array) => Promise<"saved" | "seen">;

interface InboxDeps {
  os: HealthOs;
  keys: KeyStore;
  net: Net;
  labKeys: LabKey[];
  ingest: Ingest;
  uids?: () => Promise<string[]>;
  now?: () => number;
  att: ResultContext["att"];
}

function uidIn(plain: Uint8Array): string | null {
  try {
    const d = JSON.parse(new TextDecoder().decode(plain)) as { uid?: unknown } | null;
    return typeof d?.uid === "string" ? d.uid : null;
  } catch {
    return null;
  }
}

type Phase = "idle" | "fetching" | "opening" | "verifying" | "saving" | "done";
/** index 是正在处理第几份（从 1 数），total 是这一趟已取到的共几份 */
export interface InboxState {
  phase: Phase;
  index: number;
  total: number;
}

interface PollResult {
  status: "done" | "stalled" | "error" | "nokey" | "unconfigured";
  saved: number;
  seen: number;
  dropped: number;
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
    const ctx: ResultContext = { me: os.me().id, labKeys: deps.labKeys, att: deps.att };
    const mine = new Set((deps.uids ? await deps.uids() : [ctx.me]).filter(Boolean).map((u) => u.toLowerCase()));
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
          const named = uidIn(plain);
          verdict = await checkResult(plain, {
            ...ctx,
            me: named && mine.has(named.toLowerCase()) ? named : deps.uids ? "\u0000none" : ctx.me,
          });
        } catch {
          verdict = { ok: false, later: true };
        }
        if (!verdict.ok) {
          if ("later" in verdict && (deps.now ?? Date.now)() - item.seq / 1000 < LATER_MS) return { ...out, status: "stalled" };
          await drop(item.seq);
          continue;
        }
        emit("saving", index, total);
        let got: "saved" | "seen";
        try {
          got = await deps.ingest(verdict.doc, plain);
        } catch (e) {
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
