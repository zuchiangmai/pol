import type { SyncState } from "../db/sync.ts";
import { type Question, Session, type SessionHost, type Status, WEB_LIMITS } from "./session.ts";
import { type Body, type Day, dayOf, daysAt, hostOnly, Inbox, sealSignal } from "./signal.ts";

const RELAY_RETRY_MS = 10_000;
const RELAY_RETRY_MAX_MS = 2 * 60_000;
const HELLO_EVERY_MS = 300_000;
const HELLO_BACK_MS = 30_000;
const CONNECT_WITHIN_MS = 15_000;
const BACKOFF_MS = 300_000;
const RETRY_AFTER_MS = 300_000;
const WORKING_MS = 20 * 60_000;
const STALL_MS = 60_000;
const PEER_ANSWER_MS = 600_000;
const FAILED_SHOWN_MS = 600_000;
const MAX_BUFFERED = 1024 * 1024;
const CHANNEL = "health-sync/1";
const PROTO = 1;

export interface PeerRow {
  device: string;
  name: string;
  state: "connecting" | "syncing" | "up_to_date" | "partly" | "asking" | "cant_connect" | "ended";
  received?: number;
  wanted?: number;
  skipped?: number;
  asking?: Question;
  code?: string;
  last_synced?: number;
}

export interface Live {
  idle?: string;
  clock_off: boolean;
  peers: PeerRow[];
}

export interface Channel {
  readonly readyState: string;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  binaryType: string;
  send(data: Uint8Array<ArrayBuffer>): void;
  close(): void;
  addEventListener(type: "open" | "close" | "message" | "bufferedamountlow", fn: (e: { data?: unknown }) => void): void;
}
export interface Rtc {
  readonly iceGatheringState: string;
  readonly localDescription: { sdp: string } | null;
  createDataChannel(label: string, init: { ordered: boolean }): Channel;
  createOffer(): Promise<{ type: string; sdp?: string }>;
  createAnswer(): Promise<{ type: string; sdp?: string }>;
  setLocalDescription(d: { type: string; sdp?: string }): Promise<void>;
  setRemoteDescription(d: { type: "offer" | "answer"; sdp: string }): Promise<void>;
  addEventListener(type: "icegatheringstatechange" | "datachannel", fn: (e: { channel?: Channel }) => void): void;
  close(): void;
}

interface LanDeps {
  amk(): Promise<Uint8Array | null>;
  deviceId(): Promise<string>;
  state(): Promise<SyncState>;
  linked(): Promise<boolean>;
  host(): Promise<SessionHost>;
  relay: {
    post(rid: string, ct: string): Promise<void>;
    poll(rid: string, after: number, wait: number, signal: AbortSignal): Promise<{ seq: number; ct: string }[]>;
  };
  rtc(): Rtc;
  now(): number;
  random(n: number): Uint8Array<ArrayBuffer>;
  name: string;
  synced(): void;
}

interface Conn {
  pc: Rtc;
  dc: Channel | null;
  offer: string | null;
  started: number;
  session: Session | null;
  lastProgress: number;
  row: PeerRow;
  retryAt: number | null;
  reported: boolean;
  dirty: boolean;
  incoming: Promise<void>;
  pumping: boolean;
  working: number;
  buffered: number;
}

export interface Lan {
  start(): void;
  stop(why?: string): void;
  refresh(): void;
  changed(): void;
  answer(device: string, allow: boolean): Promise<void>;
  live(): Live;
  subscribe(fn: (l: Live) => void): () => void;
}

const DEVICE = /^[0-9a-f]{32}$/;

function isHello(f: Uint8Array): boolean {
  if (f[0] !== 0x63 || f[1] !== 1) return false;
  try {
    return (JSON.parse(new TextDecoder().decode(f.subarray(2))) as { t?: unknown } | null)?.t === "hello";
  } catch {
    return false;
  }
}

export function createLan(d: LanDeps): Lan {
  let running = false;
  let wanted = false;
  let gen = 0;
  let abort: AbortController | null = null;
  let me = "";
  let days: Day[] = [];
  let lastHello = 0;
  let skews = 0;
  let idle: string | undefined;
  let tick: ReturnType<typeof setInterval> | null = null;
  const inbox = new Inbox();
  const conns = new Map<string, Conn>();
  const failed = new Map<string, PeerRow>();
  const backoff = new Map<string, number>();
  const helloTo = new Map<string, number>();
  const subs = new Set<(l: Live) => void>();
  let current: Live = { idle: "starting", clock_off: false, peers: [] };

  const publish = async () => {
    let st: SyncState | null = null;
    try {
      st = await d.state();
    } catch {}
    const rows = [...failed.values(), ...[...conns.values()].map((c) => c.row)].map((row) => {
      const p = st?.peers[row.device];
      return { ...row, ...(p?.last_synced !== undefined ? { last_synced: p.last_synced } : {}), name: row.name || p?.name || "" };
    });
    const next: Live = { ...(idle ? { idle } : {}), clock_off: skews >= 3, peers: rows };
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    current = next;
    for (const f of subs) f(next);
  };

  const send = async (body: Body): Promise<string | null> => {
    const day = days[0];
    if (!day) return null;
    try {
      const { ct, id } = await sealSignal(day, me, body, d.now(), d.random);
      await d.relay.post(day.rid, ct);
      return id;
    } catch {
      return null;
    }
  };
  const hello = () => send({ type: "hello", name: d.name, proto: [PROTO] });

  const gathered = (pc: Rtc) =>
    new Promise<void>((done) => {
      if (pc.iceGatheringState === "complete") return done();
      const t = setTimeout(done, 3000);
      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete") {
          clearTimeout(t);
          done();
        }
      });
    });

  const announce = (c: Conn) => {
    if (c.reported || !c.session) return;
    c.reported = true;
    if (c.session.report.packs > 0 || c.session.report.settings) d.synced();
  };

  const close = (c: Conn) => {
    announce(c);
    try {
      c.dc?.close();
    } catch {}
    try {
      c.pc.close();
    } catch {}
  };

  const updateRow = (c: Conn) => {
    const s = c.session;
    if (!s) return;
    const st: Status = s.status;
    const r: PeerRow = { device: c.row.device, name: c.row.name, state: "connecting" };
    if (st.state === "asking") Object.assign(r, { state: "asking", asking: st.question });
    else if (st.state === "syncing") Object.assign(r, { state: "syncing", received: st.received, wanted: st.wanted });
    else if (st.state === "up_to_date") r.state = "up_to_date";
    else if (st.state === "partly") Object.assign(r, { state: "partly", skipped: st.skipped });
    else if (st.state === "ended") Object.assign(r, { state: "ended", code: st.code });
    c.row = r;
  };

  const work = async <T>(c: Conn, fn: () => Promise<T>): Promise<T> => {
    c.working++;
    c.lastProgress = d.now();
    try {
      return await fn();
    } finally {
      c.working--;
      c.lastProgress = d.now();
    }
  };

  const startSession = async (c: Conn) => {
    c.dirty = false;
    const s = await Session.start(await d.host(), d.name, c.row.device, WEB_LIMITS);
    c.session = s;
    c.retryAt = null;
    c.lastProgress = d.now();
    c.reported = false;
  };

  const pump = async (c: Conn) => {
    if (c.pumping) return;
    c.pumping = true;
    try {
      for (;;) {
        const dc = c.dc;
        const s = c.session;
        if (!dc || dc.readyState !== "open" || !s) break;
        if (dc.bufferedAmount > MAX_BUFFERED) break;
        const f = await work(c, () => s.poll(d.now())).catch(() => null);
        if (c.session !== s || c.dc !== dc) continue;
        if (!f) break;
        dc.send(f as Uint8Array<ArrayBuffer>);
        c.lastProgress = d.now();
        c.buffered = dc.bufferedAmount;
      }
    } finally {
      c.pumping = false;
    }
    updateRow(c);
    const s = c.session;
    if (s?.isFinished && !c.reported) {
      announce(c);
      if (s.status.state !== "up_to_date") c.retryAt = d.now() + RETRY_AFTER_MS;
    }
    void publish();
  };

  const serially = (c: Conn, fn: () => Promise<void>): Promise<void> => {
    c.incoming = c.incoming.then(fn).catch(() => {});
    return c.incoming;
  };

  const attach = (c: Conn, dc: Channel) => {
    c.dc = dc;
    dc.binaryType = "arraybuffer";
    dc.bufferedAmountLowThreshold = MAX_BUFFERED / 4;
    dc.addEventListener("open", () => {
      void serially(c, async () => {
        if (!c.session || c.session.isFinished) await startSession(c);
        await pump(c);
      });
    });
    dc.addEventListener("bufferedamountlow", () => {
      c.lastProgress = d.now();
      void pump(c);
    });
    dc.addEventListener("close", () => {
      if (conns.get(c.row.device) === c) {
        conns.delete(c.row.device);
        close(c);
        lastHello = 0;
      }
      void publish();
    });
    dc.addEventListener("message", (e) => {
      const data = e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : null;
      if (!data) return;
      c.lastProgress = d.now();
      void serially(c, async () => {
        if (!c.session || c.session.isFinished) {
          if (!isHello(data)) return;
          await startSession(c);
        }
        const s = c.session;
        await work(c, () => s?.onFrame(d.now(), data) ?? Promise.resolve()).catch(() => {});
        if (c.session?.restarted) {
          await startSession(c);
          const n = c.session;
          await work(c, () => n?.onFrame(d.now(), data) ?? Promise.resolve()).catch(() => {});
        }
        await pump(c);
      });
    });
  };

  const conn = (device: string, pc: Rtc, offer: string | null, name: string): Conn => ({
    pc,
    dc: null,
    offer,
    started: d.now(),
    session: null,
    lastProgress: d.now(),
    row: { device, name: [...name].slice(0, 64).join(""), state: "connecting" },
    retryAt: null,
    reported: false,
    dirty: false,
    incoming: Promise.resolve(),
    pumping: false,
    working: 0,
    buffered: 0,
  });

  const track = (device: string, c: Conn) => {
    failed.delete(device);
    conns.set(device, c);
  };

  const item = async (ct: string, replayed: boolean) => {
    const now = d.now();
    const s = await inbox.receive(days, ct, me, now, replayed);
    if (typeof s === "string") {
      if (s === "skew") skews++;
      return;
    }
    skews = 0;
    const from = s.from;
    if (s.type === "hello") {
      if (!s.proto.includes(PROTO) || conns.has(from)) return;
      if (now - (backoff.get(from) ?? -Infinity) < BACKOFF_MS) return;
      if (me < from) {
        const pc = d.rtc();
        const c = conn(from, pc, null, s.name);
        attach(c, pc.createDataChannel(CHANNEL, { ordered: true }));
        track(from, c);
        try {
          await pc.setLocalDescription(await pc.createOffer());
          await gathered(pc);
          const id = await send({ type: "offer", to: from, sdp: pc.localDescription?.sdp ?? "" });
          if (!id) throw new Error("not sent");
          inbox.sentOffer(id, from, now);
          c.offer = id;
        } catch {
          close(c);
          conns.delete(from);
        }
      } else if (now - (helloTo.get(from) ?? -Infinity) >= HELLO_BACK_MS) {
        helloTo.set(from, now);
        await hello();
      }
    } else if (s.type === "offer") {
      if (me < from) return;
      const old = conns.get(from);
      if (old) close(old);
      const pc = d.rtc();
      const c = conn(from, pc, null, "");
      pc.addEventListener("datachannel", (e) => {
        if (e.channel) attach(c, e.channel);
      });
      track(from, c);
      try {
        await pc.setRemoteDescription({ type: "offer", sdp: hostOnly(s.sdp) });
        await pc.setLocalDescription(await pc.createAnswer());
        await gathered(pc);
        await send({ type: "answer", to: from, re: s.id, sdp: pc.localDescription?.sdp ?? "" });
      } catch {
        close(c);
        if (conns.get(from) === c) conns.delete(from);
      }
    } else {
      const c = conns.get(from);
      if (!c || c.offer !== s.re) return;
      c.offer = null;
      try {
        await c.pc.setRemoteDescription({ type: "answer", sdp: hostOnly(s.sdp) });
      } catch {
        close(c);
        conns.delete(from);
      }
    }
    void publish();
  };

  const pollLoop = async (g: number, signal: AbortSignal) => {
    const after = new Map<string, number>();
    const polled = new Set<string>();
    let fails = 0;
    while (running && g === gen) {
      const rids = days.map((x) => x.rid);
      for (const k of after.keys()) if (!rids.includes(k)) after.delete(k);
      const wait = rids.length > 1 ? 5 : 30;
      for (const rid of rids) {
        const a = after.get(rid) ?? 0;
        try {
          for (const it of await d.relay.poll(rid, a, wait, signal)) {
            after.set(rid, Math.max(it.seq, after.get(rid) ?? a));
            await item(it.ct, !polled.has(rid));
          }
          polled.add(rid);
          fails = 0;
        } catch {
          if (signal.aborted) return;
          const ms = Math.min(RELAY_RETRY_MAX_MS, RELAY_RETRY_MS * 2 ** Math.min(fails++, 5));
          await new Promise((r) => setTimeout(r, ms));
        }
        if (!running || g !== gen) return;
      }
    }
  };

  const step = async (g: number) => {
    if (!running || g !== gen) return;
    const now = d.now();
    const names = daysAt(now);
    if (names.join() !== days.map((x) => x.day).join()) {
      const amk = await d.amk();
      if (!amk) return;
      days = await Promise.all(names.map((n) => dayOf(amk, n)));
    }
    if (now - lastHello >= HELLO_EVERY_MS) {
      lastHello = now;
      await hello();
    }
    for (const dev of failed.keys()) if (now - (backoff.get(dev) ?? 0) > FAILED_SHOWN_MS) failed.delete(dev);
    for (const [dev, c] of conns) {
      if (c.dc && (c.dc.readyState === "closing" || c.dc.readyState === "closed")) {
        conns.delete(dev);
        close(c);
        lastHello = 0;
        continue;
      }
      const open = c.dc?.readyState === "open";
      if (!open && now - c.started > CONNECT_WITHIN_MS) {
        failed.set(dev, { ...c.row, state: "cant_connect" });
        close(c);
        conns.delete(dev);
        backoff.set(dev, now);
        continue;
      }
      if (!open) continue;
      const s = c.session;
      const buffered = c.dc?.bufferedAmount ?? 0;
      if (buffered < c.buffered) c.lastProgress = now;
      c.buffered = buffered;
      const limit =
        !s || s.isFinished
          ? null
          : c.working
            ? WORKING_MS
            : s.transferring
              ? STALL_MS
              : s.awaitingPeer || s.awaitingHello
                ? PEER_ANSWER_MS
                : null;
      if (limit !== null && now - c.lastProgress > limit) {
        conns.delete(dev);
        close(c);
        c.session = null;
        lastHello = 0;
        continue;
      }
      const idleNow = !c.session || c.session.isFinished;
      const due = c.retryAt !== null && now >= c.retryAt;
      if (idleNow && (c.dirty || due))
        void serially(c, async () => {
          if (c.session && !c.session.isFinished) return;
          await startSession(c);
          await pump(c);
        });
    }
    await publish();
  };

  const begin = async (g: number) => {
    const st = await d.state().catch(() => null);
    const amk = await d.amk().catch(() => null);
    if (g !== gen) return;
    const linked = amk ? await d.linked().catch(() => true) : false;
    if (g !== gen) return;
    idle = !st?.enabled ? "off" : st.paused ? "paused" : !amk ? "no_account" : !linked ? "not_linked" : undefined;
    if (idle || !amk) {
      running = false;
      await publish();
      return;
    }
    me = await d.deviceId();
    if (!DEVICE.test(me) || g !== gen) return;
    days = await Promise.all(daysAt(d.now()).map((n) => dayOf(amk, n)));
    lastHello = 0;
    abort = new AbortController();
    void pollLoop(g, abort.signal);
    tick = setInterval(() => void step(g).catch(() => {}), 1000);
    await step(g);
  };

  return {
    start() {
      this.stop();
      wanted = true;
      idle = undefined;
      running = true;
      skews = 0;
      const g = ++gen;
      void begin(g).catch(() => {
        if (g !== gen) return;
        running = false;
        idle = "failed";
        void publish();
      });
    },
    stop(why) {
      wanted = false;
      if (why !== undefined) idle = why;
      running = false;
      gen++;
      abort?.abort();
      abort = null;
      if (tick) clearInterval(tick);
      tick = null;
      for (const c of conns.values()) close(c);
      conns.clear();
      failed.clear();
      void publish();
    },
    refresh() {
      if (wanted || running) this.start();
    },
    changed() {
      for (const c of conns.values()) c.dirty = true;
    },
    async answer(device, allow) {
      const c = conns.get(device);
      if (!c?.session) return;
      const s = c.session;
      await work(c, () => s.answer(d.now(), allow));
      c.lastProgress = d.now();
      await pump(c);
    },
    live: () => current,
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}
