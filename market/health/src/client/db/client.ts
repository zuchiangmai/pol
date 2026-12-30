import { hold } from "@pol/ui/fresh";
import type { HealthOs } from "../lib/health/os.ts";
import type { Handlers } from "./handlers.ts";
import { dirOf, getDbKey, opfsHasDb } from "./key.ts";
import { dumps, opSpec, type Topic, topicsOf, writes } from "./ops.ts";
import { type Client, clientOf, createCaller, type FailCode, isEvent, isReply, type Reply, RpcError, type Wire } from "./rpc.ts";
import { type Peer, type TabEnv, type TabMsg, tabBus } from "./tabs.ts";

export interface WorkerLike {
  postMessage(m: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

type DbFail = FailCode | "crash" | "key";
export type DbStatus =
  | { state: "idle" }
  | { state: "opening" }
  | { state: "ready"; first: boolean }
  | { state: "fail"; code: DbFail; detail?: string }
  | { state: "away" };

interface DbDeps {
  os: Pick<HealthOs, "me" | "scratch" | "box">;
  spawn?: () => WorkerLike;
  storage?: { persist?: () => Promise<boolean> };
  hold?: () => () => void;
  closeMs?: number;
  hasDb?: () => Promise<boolean>;
  tabs?: TabEnv | null;
  version?: string;
}

export interface DbClient {
  rpc: Client<Handlers>;
  status(): DbStatus;
  subscribe(fn: (s: DbStatus) => void): () => void;
  open(): Promise<DbStatus>;
  close(o?: { now?: boolean }): Promise<void>;
  longOp<T>(fn: () => Promise<T>): Promise<T>;
  pin(): () => void;
  working(): boolean;
  yieldTo(): Promise<void>;
  onProgress(fn: (p: { op: string; done: number; total: number }) => void): () => void;
  onChanged(fn: (topics: ReadonlySet<Topic>) => void): () => void;
  revision(): number;
  onWritten(fn: () => void): () => void;
  keptOutside(): void;
  shared(): boolean;
  leading(): boolean;
  stuck(): "waiting" | "silent" | null;
}

const K_OPENED = "opened";
const K_CHECKED = "checked";
const CHECK_EVERY_MS = 86_400_000;
const CLOSE_MS = 1_000;
const LADDER = [0, 300, 1_000, 2_000, 4_000, 8_000];
const HELLO_MS = 1_500;
const START_MS = 20_000;
const QUIET_MS = 5_000;
const GATHER_MS = 200;
const LEASE_MS = 8_000;
const CLAIM_EVERY_MS = 2_000;
const CHANGED_MS = 300;
const CHANGED_GAP_MS = 2_000;
const CLAIM_WAIT_MS = 30_000;
const TICK_MS = 1_000;
const STUCK_WAIT = 20;
const STUCK_SILENT = 90;
const START_TICKS = 45;
const RESTART_TICKS = 12;
const PREPARE_TICKS = 120;
const READ_TICKS = 20;
const WORK_TICKS = 60;
const LONG_TICKS = 120;
const HEAVY_TICKS = 900;
const KEY_TICKS = 25;
const READ_AGE = 90;
const WRITE_AGE = 180;
const SILENT_OPENS = 2;
const NO_ANSWER = "the database worker did not answer";

const parts = (v: string): number[] | null => (/^\d+(\.\d+)*$/.test(v) ? v.split(".").map(Number) : null);
const olderThan = (mine: string | undefined, theirs: string | undefined): boolean => {
  if (mine === undefined) return false;
  const a = parts(mine);
  if (!a) return false;
  if (theirs === undefined) return true;
  const b = parts(theirs);
  if (!b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return y < x;
  }
  return false;
};

const realWorker = (): WorkerLike => {
  const w = new Worker(new URL("../db.worker.ts", import.meta.url), { type: "module" });
  let onmsg: ((e: { data: unknown }) => void) | null = null;
  let onerr: ((e: unknown) => void) | null = null;
  w.onmessage = (ev) => onmsg?.({ data: ev.data });
  w.onerror = (ev) => onerr?.(ev);
  return {
    postMessage: (m, transfer) => (transfer ? w.postMessage(m, transfer) : w.postMessage(m)),
    terminate: () => w.terminate(),
    get onmessage() {
      return onmsg;
    },
    set onmessage(fn) {
      onmsg = fn;
    },
    get onerror() {
      return onerr;
    },
    set onerror(fn) {
      onerr = fn;
    },
  };
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Sent = { m: Wire; transfer: Transferable[]; heavy: boolean; age: number };

export function createDbClient(deps: DbDeps): DbClient {
  const { os } = deps;
  const tabs = deps.tabs === undefined ? null : deps.tabs;
  const ver = deps.version ? { v: deps.version } : {};
  let status: DbStatus = { state: "idle" };
  let worker: WorkerLike | null = null;
  let opening: Promise<DbStatus> | null = null;
  let gen = 0;
  let keyP: { uid: string; p: Promise<string> } | null = null;
  const dbKey = (uid: string) => {
    if (keyP?.uid !== uid) {
      const p = getDbKey(os, undefined, deps.hasDb ?? (() => opfsHasDb(dirOf(uid)))).catch((e) => {
        if (keyP?.p === p) keyP = null;
        throw e;
      });
      keyP = { uid, p };
    }
    return keyP.p;
  };
  const subs = new Set<(s: DbStatus) => void>();
  const progressSubs = new Set<(p: { op: string; done: number; total: number }) => void>();
  const changedSubs = new Set<(topics: ReadonlySet<Topic>) => void>();
  const writtenSubs = new Set<() => void>();
  let revision = 0;
  const set = (s: DbStatus) => {
    if (s.state === "ready" && status.state !== "ready") revision++;
    status = s;
    for (const fn of [...subs]) fn(s);
  };
  let running = 0;
  const idle: (() => void)[] = [];
  let closing: Promise<void> | null = null;

  const own = new Map<number, Sent>();
  const alone = new Map<number, Wire>();
  const forwarded = new Map<number, { tab: string; id: number; op: string }>();
  let nextForward = -1;
  let role: "none" | "leader" | "follower" = "none";
  let held: (() => void) | null = null;
  let queued: AbortController | null = null;
  let joined = false;
  let stopped = false;
  let serving = false;
  let leaderSeen = false;
  let startingSeen = false;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let helloTimer: ReturnType<typeof setTimeout> | undefined;
  let changedTimer: ReturnType<typeof setTimeout> | undefined;
  let claimTimer: ReturnType<typeof setInterval> | undefined;
  let claimDeadline: ReturnType<typeof setTimeout> | undefined;
  let claiming: { id: string; at: number } | null = null;
  const claims = new Map<string, { tab: string; at: number; seen: number; soft?: true }>();
  let servedAt = 0;
  const passed = new Set<string>();
  let bus: Peer | null = null;
  let stuck: "waiting" | "silent" | null = null;
  let stuckOn: string | null = null;
  let ticks = 0;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let leaderTab: string | null = null;
  let leaderOld = false;
  let taking: { id: string; at: number; why: "version" | "stuck" } | null = null;
  let takeTimer: ReturnType<typeof setInterval> | undefined;
  let offVisible: (() => void) | null = null;
  let quiet = 0;
  const late = new Map<number, string>();
  let long = false;
  let hungAt: number | null = null;
  let begun: { limit: number; give(): void } | null = null;
  let stalls = 0;
  let checkLater = false;
  let parked = false;
  let resting: WorkerLike | null = null;
  const rest = (w: WorkerLike) => {
    w.onmessage = null;
    w.onerror = () => {
      w.terminate();
      if (resting === w) resting = null;
    };
    resting = w;
  };

  const shut = (now = false, keep = false): Promise<void> => {
    gen++;
    opening = null;
    if (now || !keep) {
      resting?.terminate();
      resting = null;
    }
    const w = worker;
    worker = null;
    const fail = () => {
      if (keep) {
        for (const [id] of forwarded) forwarded.delete(id);
        for (const [id, s] of [...own]) if (s.heavy) reply({ id, ok: false, code: "closed" });
      } else {
        forwarded.clear();
        own.clear();
        caller.failAll("closed");
      }
    };
    if (!w) {
      fail();
      return closing ?? Promise.resolve();
    }
    if (now) {
      w.terminate();
      fail();
      return Promise.resolve();
    }
    const done = new Promise<void>((resolve) => {
      let over = false;
      const finish = (kept = false) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        if (kept && keep && !stopped) rest(w);
        else w.terminate();
        fail();
        resolve();
      };
      const timer = setTimeout(() => finish(), deps.closeMs ?? CLOSE_MS);
      w.onmessage = ({ data }) => {
        if (isReply(data)) return fromWorker(data);
        if (isEvent(data) && data.evt === "closed") finish(data.kept);
      };
      w.onerror = () => finish();
      try {
        w.postMessage({ close: true });
      } catch {
        finish();
      }
    });
    const mine = done.then(() => {
      if (closing === mine) closing = null;
    });
    closing = mine;
    return mine;
  };

  const reply = (r: Reply) => {
    own.delete(r.id);
    caller.onReply(r);
  };

  const toWorker = (s: Sent) => {
    if (!worker) throw new RpcError("closed");
    worker.postMessage(s.heavy ? { id: s.m.id, op: s.m.op, args: s.m.args } : s.m, s.transfer);
  };

  const caller = createCaller((m: Wire, transfer) => {
    if (!tabs) {
      if (!worker) throw new RpcError("closed");
      worker.postMessage(m, transfer);
      if (writes(m.op)) alone.set(m.id, { ...m, args: m.op === "setSettings" ? m.args : undefined });
      return;
    }
    if (stopped && !joined) throw new RpcError("closed");
    const heavy = opSpec(m.op)?.kind === "heavy";
    if (stuck && role !== "leader" && opSpec(m.op)?.kind === "read") throw new RpcError("busy");
    const s: Sent = {
      m: heavy ? m : { ...m, from: { tab: tabs.id, seq: m.id, at: tabs.now() } },
      transfer: heavy ? (transfer ?? []) : [],
      heavy,
      age: 0,
    };
    own.set(m.id, s);
    try {
      if (role === "leader") {
        if (serving) toWorker(s);
        return;
      }
      if (heavy) return claim();
      send(s);
      ensureQueue();
    } catch (e) {
      own.delete(m.id);
      throw e;
    }
  });

  let news = new Set<Topic>();
  let toldAt = Number.NEGATIVE_INFINITY;
  const changedHere = (topics: readonly Topic[]) => {
    if (!topics.length) return;
    if (topics.includes("data")) revision++;
    for (const x of topics) news.add(x);
    if (changedTimer) return;
    changedTimer = setTimeout(
      () => {
        changedTimer = undefined;
        toldAt = Date.now();
        const told = news;
        news = new Set();
        for (const fn of [...changedSubs]) fn(told);
      },
      Math.max(CHANGED_MS, Math.min(CHANGED_GAP_MS, toldAt + CHANGED_GAP_MS - Date.now())),
    );
  };

  const written = () => {
    for (const fn of [...writtenSubs]) fn();
  };

  const changedBy = (op: string, by: string, value?: unknown, args?: unknown) => {
    if (!writes(op)) return;
    if (op !== "syncMerge") written();
    changedHere(topicsOf(op, { mine: by === (tabs?.id ?? ""), value, args }));
    if (tabs && topicsOf(op, { value }).length) bus?.post({ t: "changed", by, op });
  };

  const lateReply = (id: number, ok: boolean) => {
    const op = late.get(id);
    if (op === undefined) return;
    late.delete(id);
    if (!ok) return;
    if (role === "leader") changedBy(op, tabs?.id ?? "");
    changedHere(topicsOf(op));
  };

  const fromWorker = (r: Reply) => {
    if (r.id < 0) {
      if (r.ok) stalls = 0;
      const f = forwarded.get(r.id);
      forwarded.delete(r.id);
      if (!f) return;
      if (!r.ok && (r.code === "not_ready" || r.code === "closed")) return;
      bus?.to(
        f.tab,
        r.ok
          ? { t: "res", id: f.id, ok: true, value: r.value }
          : { t: "res", id: f.id, ok: false, code: r.code, ...(r.detail ? { detail: r.detail } : {}) },
      );
      if (r.ok) changedBy(f.op, f.tab, r.value);
      return settled();
    }
    if (r.ok) stalls = 0;
    if (!tabs) {
      if (r.ok) changedHere(topicsOf(alone.get(r.id)?.op ?? "", { mine: true, value: r.value, args: alone.get(r.id)?.args }));
      alone.delete(r.id);
      caller.onReply(r);
      return settled();
    }
    const s = own.get(r.id);
    if (s && r.ok) changedBy(s.m.op, tabs.id, r.value, s.m.args);
    else if (!s) lateReply(r.id, r.ok);
    reply(r);
    settled();
  };

  const busy = () => running > 0 || own.size > 0 || forwarded.size > 0;

  const settled = () => {
    if (!busy()) for (const done of idle.splice(0)) done();
    maybeYield();
  };

  const first = async (): Promise<boolean> => {
    try {
      if (await os.scratch.get(K_OPENED)) return false;
      await os.scratch.set(K_OPENED, Date.now());
      const storage = deps.storage ?? (typeof navigator !== "undefined" ? navigator.storage : undefined);
      void storage?.persist?.().catch(() => false);
      return true;
    } catch {
      return false;
    }
  };

  const doOpen = async (o: { quiet?: boolean; fresh?: boolean } = {}): Promise<DbStatus> => {
    const mine = gen;
    const uid = os.me().id;
    if (!o.quiet) set({ state: "opening" });
    let hexkey: string;
    const keyAt = performance.now();
    let keyMs = 0;
    let last = 0;
    let tooLong = false;
    let waits: typeof begun = null;
    const late = new Promise<never>((_, no) => {
      waits = {
        limit: KEY_TICKS,
        give() {
          tooLong = true;
          keyP = null;
          no(new Error(NO_ANSWER));
        },
      };
    });
    quiet = 0;
    long = false;
    begun = waits;
    try {
      hexkey = await Promise.race([dbKey(uid), late]);
      keyMs = Math.round(performance.now() - keyAt);
      last = Number(await Promise.race([os.scratch.get(K_CHECKED).catch(() => 0), late])) || 0;
    } catch (e) {
      if (mine !== gen) return { state: "idle" };
      const s: DbStatus = { state: "fail", code: tooLong ? "open" : "key", detail: e instanceof Error ? e.message : String(e) };
      if (!o.quiet) set(s);
      return s;
    } finally {
      if (begun === waits) begun = null;
    }
    if (mine !== gen) return { state: "idle" };
    let w: WorkerLike;
    try {
      w = resting ?? (deps.spawn ?? realWorker)();
      resting = null;
    } catch {
      const s: DbStatus = { state: "fail", code: "crash" };
      if (!o.quiet) set(s);
      return s;
    }
    worker = w;
    const fresh = checkLater || Date.now() - last < CHECK_EVERY_MS;
    quiet = 0;
    long = false;
    return new Promise<DbStatus>((resolve) => {
      const end = (s: DbStatus) => {
        if (begun === start) begun = null;
        if (mine !== gen) return resolve({ state: "idle" });
        if (s.state === "fail") {
          w.terminate();
          if (worker === w) worker = null;
          if (!tabs) caller.failAll(s.code);
          if (!o.quiet) set(s);
        } else set(s);
        resolve(s);
      };
      const start = {
        limit: o.quiet && !o.fresh ? RESTART_TICKS : START_TICKS,
        give: () => end({ state: "fail", code: "open", detail: NO_ANSWER }),
      };
      begun = start;
      w.onmessage = async ({ data }) => {
        if (worker === w) {
          quiet = 0;
          hungAt = null;
          long = isEvent(data) && data.evt === "long";
        }
        if (isReply(data)) return fromWorker(data);
        if (!isEvent(data)) return;
        if (data.evt === "loaded") {
          start.limit = PREPARE_TICKS;
          return;
        }
        if (data.evt === "progress") {
          for (const fn of [...progressSubs]) fn({ op: data.op, done: data.done, total: data.total });
          return;
        }
        if (data.evt === "fail") {
          if (status.state === "ready" && worker === w && role === "leader" && serving) return lost(data.code, data.detail);
          return end({ state: "fail", code: data.code, ...(data.detail ? { detail: data.detail } : {}) });
        }
        if (data.evt === "checked") {
          console.info(`health: database checked in the background (ms) ${data.ms}`);
          await os.scratch.set(K_CHECKED, Date.now()).catch(() => {});
          return;
        }
        if (data.evt !== "ready") return;
        if (data.ms) console.info(`health: database opened (ms) ${JSON.stringify({ key: keyMs, ...data.ms })}`);
        const isFirst = o.quiet && !o.fresh ? false : await first();
        if (mine === gen && worker !== w) return;
        if (mine === gen && !o.quiet && status.state !== "opening") return;
        end({ state: "ready", first: isFirst });
      };
      w.onerror = () => {
        if (worker !== w) return;
        if (role === "leader" && tabs && status.state === "ready" && serving) return lost("crash");
        if (status.state === "opening" || o.quiet) end({ state: "fail", code: "crash" });
        else {
          set({ state: "fail", code: "crash" });
          caller.failAll("crash");
        }
      };
      w.postMessage({ init: { uid, hexkey, ...(fresh ? { check: false } : {}) } });
    });
  };

  const onBus = (msg: TabMsg) => {
    if (!tabs || stopped) return;
    const me = tabs.id;
    switch (msg.t) {
      case "hello":
        if (role === "leader" && serving && msg.shown && !tabs.visible()) {
          wanted = true;
          maybeYield();
          if (yielding) return;
        }
        if (role === "leader") bus?.post(serving ? { t: "leader", tab: me, ...ver } : { t: "starting", tab: me, ...ver });
        if (claiming) bus?.post({ t: "claim", tab: me, claimId: claiming.id, at: claiming.at });
        if (taking) bus?.post({ t: "claim", tab: me, claimId: taking.id, at: taking.at, soft: true });
        return;
      case "leader":
        if (msg.tab === me) return;
        heard();
        for (const [id, c] of claims) if (c.tab === msg.tab) claims.delete(id);
        if (role !== "leader") {
          if (stuck && msg.tab !== stuckOn) unstick();
          leaderTab = msg.tab;
          leaderOld = olderThan(deps.version, msg.v);
          role = "follower";
          leaderSeen = true;
          versionTake();
          if (!stuck && status.state !== "ready") set({ state: "ready", first: false });
          for (const s of [...own.values()].sort((a, b) => a.m.id - b.m.id)) if (!s.heavy) send(s);
        }
        if (claiming) bus?.post({ t: "claim", tab: me, claimId: claiming.id, at: claiming.at });
        return;
      case "starting":
        if (msg.tab === me) return;
        startingSeen = true;
        heard(START_MS);
        return;
      case "failed":
        if (role === "leader") return;
        dropQueue();
        unclaim();
        untake();
        stuck = null;
        stuckOn = null;
        ticks = 0;
        own.clear();
        caller.failAll(msg.code);
        if (status.state !== "fail") set({ state: "fail", code: msg.code, ...(msg.detail ? { detail: msg.detail } : {}) });
        return;
      case "changed":
        if (msg.by !== me) changedHere(topicsOf(msg.op));
        return;
      case "kept":
        changedHere(["data"]);
        return written();
      case "claim":
        if (msg.tab === me) return;
        claims.set(msg.claimId, { tab: msg.tab, at: msg.at, seen: tabs.now(), ...(msg.soft ? { soft: true } : {}) });
        return maybeYield();
      case "unclaim":
        claims.delete(msg.claimId);
        return;
      case "req":
        if (role !== "leader" || !serving || !worker) return;
        for (const f of forwarded.values())
          if (f.tab === msg.tab && f.id === msg.m.id) {
            bus?.to(msg.tab, { t: "got", id: msg.m.id });
            return;
          }
        {
          const id = nextForward--;
          forwarded.set(id, { tab: msg.tab, id: msg.m.id, op: msg.m.op });
          bus?.to(msg.tab, { t: "got", id: msg.m.id });
          if (opSpec(msg.m.op)?.kind === "heavy") {
            forwarded.delete(id);
            bus?.to(msg.tab, { t: "res", id: msg.m.id, ok: false, code: "heavy" });
            return;
          }
          try {
            worker.postMessage({ ...msg.m, id });
          } catch {
            forwarded.delete(id);
          }
        }
        return;
      case "got":
        heard();
        return;
      case "res":
        ticks = 0;
        if (stuck) unstick();
        heard();
        if (!own.has(msg.id)) return lateReply(msg.id, msg.ok);
        if (msg.ok) changedHere(topicsOf(own.get(msg.id)?.m.op ?? "", { mine: true, value: msg.value, args: own.get(msg.id)?.m.args }));
        reply(
          msg.ok
            ? { id: msg.id, ok: true, value: msg.value }
            : { id: msg.id, ok: false, code: msg.code, ...(msg.detail ? { detail: msg.detail } : {}) },
        );
        return settled();
    }
  };

  let armed = false;
  const hello = () => {
    if (tabs) bus?.post({ t: "hello", tab: tabs.id, ...(tabs.visible() ? { shown: true as const } : {}), ...ver });
  };

  const heard = (ms = QUIET_MS) => {
    clearTimeout(quietTimer);
    clearTimeout(helloTimer);
    armed = false;
    if (role === "follower" && !stuck && status.state === "fail" && status.code === "busy") set({ state: "ready", first: false });
    if (own.size && role === "follower") {
      quietTimer = setTimeout(silent, ms);
      armed = true;
    }
  };

  const silent = () => {
    armed = false;
    if (role !== "follower" || stopped || !tabs?.visible()) return;
    hello();
    clearTimeout(helloTimer);
    helloTimer = setTimeout(() => {
      if (role === "follower" && !stopped && tabs.visible()) set({ state: "fail", code: "busy" });
    }, HELLO_MS);
  };

  const send = (s: Sent) => {
    if (!tabs || !bus) return;
    bus.post({ t: "req", tab: tabs.id, m: s.m });
    if (!armed) heard();
  };

  const validClaims = () => {
    const now = tabs?.now() ?? 0;
    for (const [id, c] of claims) if (now - c.seen > LEASE_MS) claims.delete(id);
    return [...claims.entries()].sort(([, a], [, b]) => a.at - b.at || (a.tab < b.tab ? -1 : a.tab > b.tab ? 1 : 0));
  };

  const claim = () => {
    if (!tabs || claiming) return;
    claiming = { id: crypto.randomUUID(), at: tabs.now() };
    const c = claiming;
    const say = () => bus?.post({ t: "claim", tab: tabs.id, claimId: c.id, at: c.at });
    say();
    claimTimer = setInterval(say, CLAIM_EVERY_MS);
    claimDeadline = setTimeout(() => {
      if (claiming !== c || role === "leader") return;
      unclaim();
      for (const [id, x] of [...own]) if (x.heavy) reply({ id, ok: false, code: "busy" });
      settled();
    }, CLAIM_WAIT_MS);
    ensureQueue();
  };

  const unclaim = () => {
    if (!claiming) return;
    bus?.post({ t: "unclaim", claimId: claiming.id });
    claiming = null;
    clearInterval(claimTimer);
    clearTimeout(claimDeadline);
  };

  const wantLock = () => {
    if (stopped) return false;
    if (tabs?.visible()) return true;
    if (parked) return false;
    const unsaved = [...own.values()].some((x) => opSpec(x.m.op)?.kind !== "read");
    return status.state === "opening" || unsaved || claiming !== null || taking !== null;
  };

  const take = (why: "version" | "stuck") => {
    if (!tabs || role === "leader") return;
    if (taking) {
      if (why === "stuck") taking.why = why;
      return;
    }
    taking = { id: crypto.randomUUID(), at: tabs.now(), why };
    const c = taking;
    const say = () => bus?.post({ t: "claim", tab: tabs.id, claimId: c.id, at: c.at, soft: true });
    say();
    takeTimer = setInterval(say, CLAIM_EVERY_MS);
    ensureQueue();
  };

  const untake = () => {
    if (!taking) return;
    bus?.post({ t: "unclaim", claimId: taking.id });
    taking = null;
    clearInterval(takeTimer);
  };

  const versionTake = () => {
    if (!tabs || stopped || role === "leader") return;
    if (leaderOld && tabs.visible()) take("version");
    else if (taking?.why === "version") untake();
  };

  const unstick = () => {
    stuck = null;
    stuckOn = null;
    ticks = 0;
    if (taking?.why === "stuck") {
      untake();
      versionTake();
    }
    if (role === "follower" && status.state === "fail" && status.code === "busy") set({ state: "ready", first: false });
  };

  const stalled = () => {
    quiet = 0;
    checkLater = true;
    if (++stalls > 1) return lost("crash");
    void stepDown({ keep: true, now: true }).then(() => ensureQueue());
  };

  const park = () => {
    parked = true;
    begun = null;
    term++;
    void stepDown({ keep: true, now: true });
  };

  const watch = () => {
    if (!tabs) return;
    if (begun) {
      if (++quiet < (long ? LONG_TICKS : begun.limit)) return;
      if (tabs.visible()) begun.give();
      else if (role === "leader") park();
      return;
    }
    const specs = [...[...own.values()].map((x) => x.m.op), ...[...forwarded.values()].map((f) => f.op)].map(opSpec);
    if (!worker || role !== "leader" || !serving || !specs.length) {
      quiet = 0;
      hungAt = null;
      return;
    }
    const limit = writingLong() ? HEAVY_TICKS : long ? LONG_TICKS : specs.every((x) => x?.kind === "read") ? READ_TICKS : WORK_TICKS;
    if (tabs.visible()) {
      hungAt = null;
      if (++quiet >= limit) stalled();
      return;
    }
    if (!forwarded.size) return;
    hungAt ??= tabs.now();
    if (tabs.now() - hungAt < limit * TICK_MS) return;
    hungAt = null;
    checkLater = true;
    void stepDown({ keep: true, now: true }).then(() => ensureQueue());
  };

  const writingLong = () => role === "leader" && [...own.values()].some((x) => x.heavy && !dumps(x.m.op));

  const giveBack = () => {
    if (!tabs?.visible() || writingLong() || status.state !== "ready" || (role === "leader" && !serving)) return;
    for (const [id, x] of [...own]) {
      if (x.heavy || ++x.age < (opSpec(x.m.op)?.kind === "read" ? READ_AGE : WRITE_AGE)) continue;
      if (writes(x.m.op)) late.set(id, x.m.op);
      reply({ id, ok: false, code: "busy" });
    }
    settled();
  };

  const onTick = () => {
    watch();
    giveBack();
    if (!tabs || stopped || role !== "follower") {
      ticks = 0;
      return;
    }
    if (!tabs.visible()) return;
    const reads = [...own.values()].some((x) => opSpec(x.m.op)?.kind === "read");
    if (!stuck && (!reads || status.state !== "ready")) {
      ticks = 0;
      return;
    }
    ticks++;
    if (!stuck && ticks >= STUCK_WAIT) {
      stuck = "waiting";
      stuckOn = leaderTab;
      take("stuck");
      for (const [id, x] of [...own]) if (opSpec(x.m.op)?.kind === "read") reply({ id, ok: false, code: "busy" });
      set({ state: "fail", code: "busy" });
      settled();
    } else if (stuck === "waiting" && ticks >= STUCK_SILENT) {
      stuck = "silent";
      set(status);
    }
  };

  const dropQueue = () => {
    queued?.abort();
    queued = null;
  };

  const ensureQueue = () => {
    if (!tabs || role === "leader" || queued || stopped || !wantLock()) return;
    const ac = new AbortController();
    queued = ac;
    tabs.locks
      .request("health:device", { signal: ac.signal }, (l) => {
        if (!l) return;
        return new Promise<void>((done) => {
          if (queued !== ac || stopped) return done();
          queued = null;
          void granted(done);
        });
      })
      .catch(() => {
        if (queued === ac) queued = null;
      });
  };

  const granted = async (done: () => void) => {
    if (!tabs) return done();
    if (!wantLock()) return done();
    hello();
    await sleep(GATHER_MS);
    const top = validClaims().filter(([, c]) => !c.soft)[0];
    if (top && top[1].tab !== tabs.id && !passed.has(top[0])) {
      passed.add(top[0]);
      done();
      return ensureQueue();
    }
    if (stopped || !wantLock()) return done();
    await lead(done);
  };

  let term = 0;
  const lead = async (done: () => void) => {
    if (!tabs) return done();
    const mine = ++term;
    role = "leader";
    wanted = false;
    held = done;
    serving = false;
    bus?.post({ t: "starting", tab: tabs.id, ...ver });
    const fresh = status.state !== "ready";
    if (fresh) set({ state: "opening" });
    let s: DbStatus = { state: "idle" };
    let unanswered = 0;
    for (const ms of LADDER) {
      if (ms) await sleep(ms);
      if (stopped || term !== mine) return;
      s = await doOpen({ quiet: true, fresh });
      if (s.state !== "fail" || s.code !== "open") break;
      if (s.detail === NO_ANSWER && ++unanswered >= SILENT_OPENS) break;
    }
    if (stopped || term !== mine) return;
    if (s.state === "ready") {
      unclaim();
      untake();
      stuck = null;
      stuckOn = null;
      ticks = 0;
      servedAt = tabs.now();
      serving = true;
      bus?.serve(true);
      bus?.post({ t: "leader", tab: tabs.id, ...ver });
      set(status);
      for (const x of [...own.values()].sort((a, b) => a.m.id - b.m.id)) {
        try {
          toWorker(x);
        } catch {
          reply({ id: x.m.id, ok: false, code: "closed" });
        }
      }
      return maybeYield();
    }
    const f: DbStatus & { state: "fail" } = s.state === "fail" ? s : { state: "fail", code: "open" };
    if (f.code !== "key" && f.code !== "crash") bus?.post({ t: "failed", code: f.code, ...(f.detail ? { detail: f.detail } : {}) });
    giveUp(f);
  };

  const giveUp = (s: DbStatus) => {
    untake();
    stuck = null;
    stuckOn = null;
    ticks = 0;
    role = "none";
    serving = false;
    bus?.serve(false);
    void shut(true, false).then(() => {
      held?.();
      held = null;
    });
    set(s);
  };

  const lost = (code: FailCode | "crash", detail?: string) => {
    if (code === "damaged" || code === "nostore") {
      bus?.post({ t: "failed", code, ...(detail ? { detail } : {}) });
      return giveUp({ state: "fail", code, ...(detail ? { detail } : {}) });
    }
    if (code === "crash") {
      for (const [id, f] of [...forwarded]) {
        forwarded.delete(id);
        bus?.to(f.tab, { t: "res", id: f.id, ok: false, code: "crash" });
      }
      for (const [id] of [...own]) reply({ id, ok: false, code: "crash" });
    }
    void stepDown({ keep: true, now: true }).then(() => ensureQueue());
  };

  const stepDown = async (o: { keep: boolean; now?: boolean }) => {
    serving = false;
    bus?.serve(false);
    role = "follower";
    leaderTab = null;
    await shut(o.now ?? false, o.keep);
    held?.();
    held = null;
    set(status);
  };

  let yielding = false;
  let wanted = false;
  const maybeYield = () => {
    if (!tabs || role !== "leader" || !serving || yielding || busy()) return;
    const top = validClaims().filter(([, c]) => !(c.soft && c.at < servedAt))[0];
    const hiddenLet = !tabs.visible() && (!tabs.freezes || wanted);
    if (!(top && top[1].tab !== tabs.id) && !hiddenLet) return;
    yielding = true;
    void stepDown({ keep: true }).then(() => {
      yielding = false;
      ensureQueue();
    });
  };

  const join = () => {
    if (!tabs || joined) return;
    joined = true;
    bus = tabBus(tabs, onBus);
    tickTimer = setInterval(onTick, TICK_MS);
    offVisible = tabs.onVisible((shown) => {
      if (stopped) return;
      if (shown) {
        parked = false;
        long = false;
        if (begun) quiet = 0;
        versionTake();
        ensureQueue();
        wanted = false;
        if (role !== "leader") {
          hello();
          heard();
        }
      } else {
        if (taking?.why === "version") untake();
        if (role === "follower" && !wantLock()) dropQueue();
        maybeYield();
      }
    });
  };

  const outcome = (): Promise<DbStatus> =>
    status.state !== "opening"
      ? Promise.resolve(status)
      : new Promise<DbStatus>((resolve) => {
          const fn = (s: DbStatus) => {
            if (s.state === "opening") return;
            subs.delete(fn);
            resolve(s);
          };
          subs.add(fn);
        });

  const tabOpen = async (): Promise<DbStatus> => {
    if (!tabs) return doOpen();
    stopped = false;
    join();
    if (role === "leader") return outcome();
    if (status.state !== "ready") set({ state: "opening" });
    role = "follower";
    ensureQueue();
    leaderSeen = false;
    startingSeen = false;
    hello();
    const waited = await new Promise<"leader" | "starting" | "none">((resolve) => {
      const started = Date.now();
      const tick = () => {
        if (leaderSeen || role !== "follower" || status.state === "fail" || stopped) return resolve("leader");
        if (Date.now() - started > (startingSeen ? START_MS : HELLO_MS)) return resolve("none");
        setTimeout(tick, 50);
      };
      tick();
    });
    if (waited === "none" && role === "follower" && status.state !== "ready" && status.state !== "fail")
      set({ state: "fail", code: "busy" });
    return outcome();
  };

  const client: DbClient = {
    rpc: clientOf<Handlers>(caller),
    status: () => status,
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    onProgress(fn) {
      progressSubs.add(fn);
      return () => void progressSubs.delete(fn);
    },
    onChanged(fn) {
      changedSubs.add(fn);
      return () => void changedSubs.delete(fn);
    },
    onWritten(fn) {
      writtenSubs.add(fn);
      return () => void writtenSubs.delete(fn);
    },
    revision: () => revision,
    keptOutside() {
      changedHere(["data"]);
      written();
      bus?.post({ t: "kept" });
    },
    shared: () => tabs !== null,
    leading: () => (tabs ? role === "leader" && serving : status.state === "ready"),
    stuck: () => stuck,
    open() {
      if (tabs && stuck && !stopped && role !== "leader") {
        ensureQueue();
        return Promise.resolve(status);
      }
      if (status.state === "ready" && (!tabs || role !== "none")) return Promise.resolve(status);
      if (!opening) {
        const p = (closing ? closing.then(() => (tabs ? tabOpen() : doOpen())) : tabs ? tabOpen() : doOpen()).finally(() => {
          if (opening === p) opening = null;
        });
        opening = p;
      }
      return opening;
    },
    close(o) {
      if (!tabs) {
        const p = shut(o?.now ?? false);
        set({ state: "idle" });
        return p;
      }
      stopped = true;
      term++;
      dropQueue();
      unclaim();
      untake();
      stuck = null;
      stuckOn = null;
      ticks = 0;
      clearTimeout(quietTimer);
      clearTimeout(helloTimer);
      const keep = o?.now ?? false;
      const wasLeader = role === "leader";
      role = "none";
      serving = false;
      bus?.serve(false);
      const p = shut(o?.now ?? false, keep).then(() => {
        if (wasLeader || held) {
          held?.();
          held = null;
        }
      });
      if (!keep) {
        offVisible?.();
        offVisible = null;
        clearInterval(tickTimer);
        bus?.close();
        bus = null;
        joined = false;
      }
      parked = false;
      set({ state: "idle" });
      return p;
    },
    async longOp(fn) {
      const release = (deps.hold ?? hold)();
      running++;
      try {
        return await fn();
      } finally {
        running--;
        settled();
        release();
      }
    },
    pin() {
      let done: (() => void) | null = null;
      void client.longOp(
        () =>
          new Promise<void>((r) => {
            done = r;
          }),
      );
      return () => {
        done?.();
        done = null;
      };
    },
    working: () => running > 0,
    async yieldTo() {
      while (running) await new Promise<void>((done) => idle.push(done));
      const p = shut();
      set({ state: "away" });
      await p;
    },
  };
  return client;
}
