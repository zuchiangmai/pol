import { hpkeOpen } from "../lib/health/proto/hpke.ts";
import { type Failure, type Net, readReply } from "../lib/health/proto/request.ts";
import type { KeyStore } from "../lib/health/store/keys.ts";
import { BACKOFF_MS, bytesOf, KEEP_MS, POLL_MS } from "./forcedecks/fd-self-flow.ts";
import { DEVICE } from "./self-flow.ts";

const FEED = /^[A-Za-z0-9_-]{43}$/;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RESULTS = ["pending", "ready", "empty"] as const;

export interface LabSession {
  id: string;
  state: "open" | "closed";
  from: number;
  to: number | null;
  result: (typeof RESULTS)[number] | null;
}

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
export const int = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);
export const reading = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const oneOf = <T extends string>(all: readonly T[], v: unknown): T | null => (all.find((x) => x === v) ?? null) as T | null;

export function readLabSession(v: unknown): LabSession | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  const state = v.state === "open" || v.state === "closed" ? v.state : null;
  const from = int(v.from);
  if (!id || !SESSION.test(id) || !state || from === null) return null;
  return { id, state, from, to: int(v.to), result: oneOf(RESULTS, v.result) };
}

export interface EventSourceLike {
  on(type: string, fn: (data: string | null) => void): void;
  close(): void;
}

const browserSource = (url: string): EventSourceLike => {
  const es = new EventSource(url);
  return {
    on: (type, fn) => es.addEventListener(type, (e) => fn(e instanceof MessageEvent && typeof e.data === "string" ? e.data : null)),
    close: () => es.close(),
  };
};

export interface LiveOf<St, Sm> {
  state(s: St): void;
  sample(s: Sm): void;
  connected(on: boolean): void;
}

export function openLabLive<St, Sm>(
  kind: string,
  read: { state(v: unknown): St | null; sample(v: unknown): Sm | null },
  net: Pick<Net, "base">,
  device: string,
  on: LiveOf<St, Sm>,
  make: (url: string) => EventSourceLike = browserSource,
): () => void {
  if (!DEVICE.test(device)) return () => {};
  const es = make(`${net.base}/h/1/${kind}/${device}/live`);
  const parse = (data: string | null): unknown => {
    try {
      return data === null ? null : JSON.parse(data);
    } catch {
      return null;
    }
  };
  es.on("state", (data) => {
    const s = read.state(parse(data));
    if (s) on.state(s);
  });
  es.on("sample", (data) => {
    const s = read.sample(parse(data));
    if (s) on.sample(s);
  });
  es.on("open", () => on.connected(true));
  es.on("error", () => on.connected(false));
  return () => es.close();
}

interface Entry {
  session: string;
  feed: string;
  cursor: number;
  gen: number;
  last: number;
  older: Older[];
}
interface Older {
  session: string;
  feed: string;
  cursor: number;
}
const OLDER_MAX = 8;
interface Kept {
  gen: number;
  devices: Record<string, Entry>;
}

function readKept(v: unknown): Kept {
  if (!isObj(v)) return { gen: 0, devices: {} };
  const gen = int(v.gen) ?? 0;
  const devices: Record<string, Entry> = {};
  if (isObj(v.devices))
    for (const [device, e] of Object.entries(v.devices)) {
      if (!DEVICE.test(device) || !isObj(e)) continue;
      const session = str(e.session);
      const feed = str(e.feed);
      const g = int(e.gen);
      const last = int(e.last);
      if (!session || !SESSION.test(session) || !feed || !FEED.test(feed) || g === null || last === null) continue;
      const older: Older[] = [];
      if (Array.isArray(e.older))
        for (const o of e.older) {
          if (!isObj(o)) continue;
          const os = str(o.session);
          const of = str(o.feed);
          if (os && SESSION.test(os) && of && FEED.test(of)) older.push({ session: os, feed: of, cursor: int(o.cursor) ?? 0 });
        }
      devices[device] = { session, feed, cursor: int(e.cursor) ?? 0, gen: g, last, older: older.slice(-OLDER_MAX) };
    }
  return { gen, devices };
}

export interface LabDeps {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  keys: Pick<KeyStore, "registeredPk" | "register" | "secret" | "post">;
  net: Pick<Net, "fetch" | "base">;
  ingest(doc: Record<string, unknown>): Promise<"saved" | "seen">;
  me(): string | Promise<string>;
  now(): number;
}

export type LabCheck<S> =
  | { ok: true; session: S; taken: number; bad: number; unsaved: boolean; older: number }
  | { ok: false; code: "none" | "network" | "server" | "slow" | "gone" | "unknown" };

export interface LabFollow<S> {
  visible(): boolean;
  onVisible(fn: () => void): () => void;
  onResult(r: LabCheck<S>): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

interface LabSelf<S extends LabSession> {
  saved(device: string): Promise<{ session: string; feed: string } | null>;
  start(device: string, extra: Record<string, string>): Promise<{ ok: true; session: string; body: Record<string, unknown> } | Failure>;
  stop(device: string): Promise<{ ok: true } | Failure | { ok: false; code: "none" }>;
  check(device: string): Promise<LabCheck<S>>;
  following(s: S): boolean;
  follow(device: string, o: LabFollow<S>): () => void;
  catchUp(): Promise<{ taken: number; following: boolean }>;
  forget(): Promise<void>;
}

export function createLabSelf<S extends LabSession>(
  kind: { key: string; info: Uint8Array; readSession(v: unknown): S | null },
  d: LabDeps,
): LabSelf<S> {
  let chain: Promise<unknown> = Promise.resolve();
  const update = <T>(fn: (k: Kept) => T): Promise<T> => {
    const run = chain.then(async () => {
      const k = readKept(await d.scratch.get(kind.key));
      const out = fn(k);
      await d.scratch.set(kind.key, k);
      return out;
    });
    chain = run.catch(() => {});
    return run;
  };
  const read = async () => readKept(await d.scratch.get(kind.key));
  const path = `/h/1/${kind.key}`;
  const typ = `health/${kind.key}`;

  const pkOf = async (): Promise<{ ok: true; pk: string } | Failure> => {
    const pk = await d.keys.registeredPk();
    if (pk) return { ok: true, pk };
    return d.keys.register();
  };

  const take = async (device: string, ct: string): Promise<"taken" | "seen" | "bad" | "later"> => {
    const sk = await d.keys.secret();
    if (!sk) return "later";
    const bytes = bytesOf(ct);
    if (!bytes || bytes.length <= 32) return "bad";
    let p: unknown;
    try {
      const plain = await hpkeOpen(sk, bytes.subarray(0, 32), bytes.subarray(32), { info: kind.info });
      if (!plain) return "bad";
      p = JSON.parse(new TextDecoder().decode(plain));
    } catch {
      return "bad";
    }
    if (!isObj(p)) return "bad";
    const { id, at, tz, obs } = p;
    if (p.v !== 1 || p.device !== device || typeof id !== "string" || int(at) === null || int(tz) === null || !Array.isArray(obs))
      return "bad";
    try {
      const out = await d.ingest({ v: 1, id, uid: await d.me(), src: `lab:${device}`, at, tz, obs });
      return out === "seen" ? "seen" : "taken";
    } catch {
      return "later";
    }
  };

  const drain = async (
    device: string,
    feed: string,
  ): Promise<
    | { ok: true; session: S; taken: number; bad: number; stuck: boolean }
    | { ok: false; code: "network" | "server" | "slow" | "gone" | "unknown" }
  > => {
    const cursorOf = (k: Kept): number => {
      const e = k.devices[device];
      if (!e) return 0;
      return e.feed === feed ? e.cursor : (e.older.find((o) => o.feed === feed)?.cursor ?? 0);
    };
    let taken = 0;
    let bad = 0;
    for (let page = 0; page < 50; page++) {
      const cursor = cursorOf(await read());
      let r: Awaited<ReturnType<typeof readReply<Record<string, unknown>>>>;
      try {
        r = await readReply<Record<string, unknown>>(await d.net.fetch(`${d.net.base}${path}/${feed}?after=${cursor}`));
      } catch {
        return { ok: false, code: "network" };
      }
      if (!r.ok) return { ok: false, code: r.code === "slow" || r.code === "gone" || r.code === "unknown" ? r.code : "server" };
      const session = kind.readSession(r.body.session);
      if (!session) return { ok: false, code: "server" };
      const items = Array.isArray(r.body.items) ? r.body.items : [];
      let next = cursor;
      let stuck = false;
      for (const it of items) {
        if (!isObj(it)) continue;
        const seq = int(it.seq);
        const ct = str(it.ct);
        if (seq === null || seq <= next) continue;
        const got = ct ? await take(device, ct) : "bad";
        if (got === "later") {
          stuck = true;
          break;
        }
        if (got === "taken") taken++;
        else if (got === "bad") bad++;
        next = seq;
      }
      await update((k) => {
        const e = k.devices[device];
        if (!e) return;
        const at = e.feed === feed ? e : e.older.find((o) => o.feed === feed);
        if (at && next > at.cursor) at.cursor = next;
      });
      if (stuck || r.body.more !== true) return { ok: true, session, taken, bad, stuck };
    }
    return { ok: false, code: "server" };
  };

  const self: LabSelf<S> = {
    async saved(device) {
      const k = await read();
      const e = k.devices[device];
      return e && e.gen === k.gen ? { session: e.session, feed: e.feed } : null;
    },

    async start(device, extra) {
      if (!DEVICE.test(device)) return { ok: false, code: "gone" };
      const gen = (await read()).gen;
      const pk = await pkOf();
      if (!pk.ok) return pk;
      const r = await d.keys.post<Record<string, unknown>>(
        path,
        typ,
        { op: "start", device, pk: pk.pk, ...extra },
        { retryOn: ["unknown"] },
      );
      if (!r.ok) return r;
      const session = str(r.body.session) ?? (isObj(r.body.session) ? str(r.body.session.id) : null);
      const feed = str(r.body.feed);
      if (!session || !SESSION.test(session) || !feed || !FEED.test(feed)) return { ok: false, code: "server" };
      const now = d.now();
      const kept = await update((k) => {
        if (k.gen !== gen) return false;
        const old = k.devices[device];
        const older = old ? old.older.filter((o) => o.session !== session) : [];
        if (old && old.session !== session) older.push({ session: old.session, feed: old.feed, cursor: old.cursor });
        k.devices[device] = {
          session,
          feed,
          cursor: old && old.feed === feed ? old.cursor : 0,
          gen,
          last: now,
          older: older.slice(-OLDER_MAX),
        };
        return true;
      });
      return kept ? { ok: true, session, body: r.body } : { ok: false, code: "server" };
    },

    async stop(device) {
      const h = await self.saved(device);
      if (!h) return { ok: false, code: "none" };
      const r = await d.keys.post(path, typ, { op: "stop", session: h.session }, { retryOn: ["unknown"] });
      return r.ok ? { ok: true } : r;
    },

    async check(device) {
      const h = await self.saved(device);
      if (!h) return { ok: false, code: "none" };
      let taken = 0;
      let bad = 0;
      let stuck = false;
      let older = 0;
      for (const o of (await read()).devices[device]?.older ?? []) {
        const r = await drain(device, o.feed);
        if (r.ok) {
          taken += r.taken;
          bad += r.bad;
          stuck ||= r.stuck;
        }
        const done = r.ok
          ? !r.stuck && r.session.state === "closed" && (r.session.result === "ready" || r.session.result === "empty")
          : r.code === "gone" || r.code === "unknown";
        if (done)
          await update((k) => {
            const e = k.devices[device];
            if (e) e.older = e.older.filter((x) => x.feed !== o.feed);
          });
        else older++;
      }
      const r = await drain(device, h.feed);
      if (!r.ok && (r.code === "gone" || r.code === "unknown") && older === 0) {
        await update((k) => {
          if (k.devices[device]?.feed === h.feed) delete k.devices[device];
        });
        return { ok: false, code: "none" };
      }
      if (!r.ok) return r;
      return { ok: true, session: r.session, taken: taken + r.taken, bad: bad + r.bad, unsaved: stuck || r.stuck, older };
    },

    following(s) {
      return s.state === "open" || s.result === "pending" || s.result === null;
    },

    follow(device, o) {
      const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
      const clearTimer = o.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
      let stopped = false;
      let running = false;
      let timer: unknown = null;
      let errors = 0;
      const schedule = (ms: number) => {
        if (stopped) return;
        if (timer !== null) clearTimer(timer);
        timer = setTimer(() => {
          timer = null;
          void tick();
        }, ms);
      };
      const tick = async () => {
        if (stopped || running || !o.visible()) return;
        running = true;
        const r = await self.check(device).catch((): LabCheck<S> => ({ ok: false, code: "network" }));
        running = false;
        if (stopped) return;
        o.onResult(r);
        if (!r.ok) {
          if (r.code === "none") return;
          const ms = BACKOFF_MS[Math.min(errors, BACKOFF_MS.length - 1)] as number;
          errors++;
          return schedule(ms);
        }
        if (r.unsaved) {
          const ms = BACKOFF_MS[Math.min(errors, BACKOFF_MS.length - 1)] as number;
          errors++;
          return schedule(ms);
        }
        errors = 0;
        if (self.following(r.session) || r.older > 0) schedule(POLL_MS);
      };
      const off = o.onVisible(() => {
        if (!stopped && timer === null && !running) void tick();
      });
      void tick();
      return () => {
        stopped = true;
        off();
        if (timer !== null) clearTimer(timer);
      };
    },

    async catchUp() {
      const k = await read();
      const now = d.now();
      let taken = 0;
      let following = false;
      for (const [device, e] of Object.entries(k.devices)) {
        if (e.gen !== k.gen || now - e.last > KEEP_MS) continue;
        const r = await self.check(device);
        if (!r.ok) continue;
        taken += r.taken;
        following ||= r.unsaved || r.older > 0 || self.following(r.session);
      }
      return { taken, following };
    },

    async forget() {
      await update((k) => {
        k.gen += 1;
        k.devices = {};
      });
    },
  };
  return self;
}
