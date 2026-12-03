import { BACKOFF_MS, bytesOf, KEEP_MS, POLL_MS } from "./fd-self-flow.ts";
import { hpkeOpen } from "./lib/health/proto/hpke.ts";
import { type Failure, type Net, readReply } from "./lib/health/proto/request.ts";
import type { KeyStore } from "./lib/health/store/keys.ts";
import { DEVICE } from "./self-flow.ts";

export const BIKE_INFO = new TextEncoder().encode("zu-health-bike-1");
/** A test is warned about its heart rate strap after this long without a beat; the backend ends it at 60 s */
export const HR_WARN_MS = 15_000;

const K = "bike";
const FEED = /^[A-Za-z0-9_-]{43}$/;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATES = ["available", "in_use", "unavailable"] as const;
const DETAILS = ["idle", "no_bike", "no_hr", "no_heartbeat"] as const;
const REASONS = ["user", "idle", "offline", "max", "no_hr"] as const;
const RESULTS = ["pending", "ready", "empty"] as const;

/** The bike's state on its public stream */
export interface BikeState {
  state: (typeof STATES)[number];
  detail: (typeof DETAILS)[number] | null;
  since: number | null;
  /** Tests under way on this bike */
  open: number;
}

/** One second on the bike's public stream; a reading the bike or strap doesn't give is null */
export interface BikeSample {
  at: number;
  power: number | null;
  cadence: number | null;
  speed: number | null;
  distance: number | null;
  hr: number | null;
}

type EndReason = (typeof REASONS)[number];

/** This person's test as their feed tells it */
export interface BikeSession {
  id: string;
  state: "open" | "closed";
  from: number;
  to: number | null;
  reason: EndReason | null;
  result: (typeof RESULTS)[number] | null;
}

type Readiness = "ready" | "no_hr" | "no_bike" | "down" | "waiting";

export function readinessOf(state: BikeState | null, sample: BikeSample | null): Readiness {
  if (!state) return "waiting";
  if (state.detail === "no_heartbeat") return "down";
  if (state.detail === "no_bike") return "no_bike";
  if (state.state === "unavailable") return "down";
  if (state.detail === "no_hr" || (sample !== null && sample.hr === null)) return "no_hr";
  return "ready";
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const int = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);
const reading = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const oneOf = <T extends string>(all: readonly T[], v: unknown): T | null => (all.find((x) => x === v) ?? null) as T | null;

function readState(v: unknown): BikeState | null {
  if (!isObj(v)) return null;
  const state = oneOf(STATES, v.state);
  if (!state) return null;
  return { state, detail: oneOf(DETAILS, v.detail), since: int(v.since), open: Math.max(0, int(v.open) ?? 0) };
}

function readSample(v: unknown): BikeSample | null {
  if (!isObj(v)) return null;
  const at = int(v.at);
  if (at === null) return null;
  return {
    at,
    power: reading(v.power),
    cadence: reading(v.cadence),
    speed: reading(v.speed),
    distance: reading(v.distance),
    hr: reading(v.hr),
  };
}

export function readSession(v: unknown): BikeSession | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  const state = v.state === "open" || v.state === "closed" ? v.state : null;
  const from = int(v.from);
  if (!id || !SESSION.test(id) || !state || from === null) return null;
  return { id, state, from, to: int(v.to), reason: oneOf(REASONS, v.reason), result: oneOf(RESULTS, v.result) };
}

/** What the page needs of EventSource: an event's data by its type ("open" and "error" carry none), and the close */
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

export interface LiveHandlers {
  state(s: BikeState): void;
  sample(s: BikeSample): void;
  /** true once connected, false while EventSource is reconnecting */
  connected(on: boolean): void;
}

/** Listens to the bike's public stream (GET /h/1/bike/<id>/live, no sign-in); returns the stop */
export function openLive(
  net: Pick<Net, "base">,
  device: string,
  on: LiveHandlers,
  make: (url: string) => EventSourceLike = browserSource,
): () => void {
  if (!DEVICE.test(device)) return () => {};
  const es = make(`${net.base}/h/1/bike/${device}/live`);
  const parse = (data: string | null): unknown => {
    try {
      return data === null ? null : JSON.parse(data);
    } catch {
      return null;
    }
  };
  es.on("state", (data) => {
    const s = readState(parse(data));
    if (s) on.state(s);
  });
  es.on("sample", (data) => {
    const s = readSample(parse(data));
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
}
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
      devices[device] = { session, feed, cursor: int(e.cursor) ?? 0, gen: g, last };
    }
  return { gen, devices };
}

interface BikeDeps {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  keys: Pick<KeyStore, "registeredPk" | "register" | "secret" | "post">;
  net: Pick<Net, "fetch" | "base">;
  ingest(doc: Record<string, unknown>): Promise<"saved" | "seen">;
  me(): string | Promise<string>;
  now(): number;
}

export type BikeCheck =
  | { ok: true; session: BikeSession; taken: number; bad: number; unsaved: boolean }
  | { ok: false; code: "none" | "network" | "server" | "slow" | "gone" | "unknown" };

interface BikeFollow {
  visible(): boolean;
  onVisible(fn: () => void): () => void;
  onResult(r: BikeCheck): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface BikeSelf {
  /** The test this device last started on the bike, while the account it was started with is the current one */
  saved(device: string): Promise<{ session: string; feed: string } | null>;
  start(device: string): Promise<{ ok: true; session: string } | Failure>;
  stop(device: string): Promise<{ ok: true } | Failure | { ok: false; code: "none" }>;
  /** Asks the feed once: the test's state, and takes any new results into the database */
  check(device: string): Promise<BikeCheck>;
  /** Whether to keep asking: the test is open, or closed with its result still being put together */
  following(s: BikeSession): boolean;
  /** Asks every POLL_MS while the page is visible and following(), backing off after errors and while a result couldn't be stored; returns the stop */
  follow(device: string, o: BikeFollow): () => void;
  /** Asks once for each bike with a test in the last KEEP_MS: the results taken, and whether any is still worth asking about */
  catchUp(): Promise<{ taken: number; following: boolean }>;
  /** The account went: its tests aren't asked about again */
  forget(): Promise<void>;
}

export function createBikeSelf(d: BikeDeps): BikeSelf {
  let chain: Promise<unknown> = Promise.resolve();
  const update = <T>(fn: (k: Kept) => T): Promise<T> => {
    const run = chain.then(async () => {
      const k = readKept(await d.scratch.get(K));
      const out = fn(k);
      await d.scratch.set(K, k);
      return out;
    });
    chain = run.catch(() => {});
    return run;
  };
  const read = async () => readKept(await d.scratch.get(K));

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
      const plain = await hpkeOpen(sk, bytes.subarray(0, 32), bytes.subarray(32), { info: BIKE_INFO });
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

  const self: BikeSelf = {
    async saved(device) {
      const k = await read();
      const e = k.devices[device];
      return e && e.gen === k.gen ? { session: e.session, feed: e.feed } : null;
    },

    async start(device) {
      if (!DEVICE.test(device)) return { ok: false, code: "gone" };
      const gen = (await read()).gen;
      const pk = await pkOf();
      if (!pk.ok) return pk;
      const r = await d.keys.post<{ session?: unknown; feed?: unknown }>(
        "/h/1/bike",
        "health/bike",
        { op: "start", device, pk: pk.pk },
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
        k.devices[device] = {
          session,
          feed,
          cursor: old && old.feed === feed ? old.cursor : 0,
          gen,
          last: now,
        };
        return true;
      });
      return kept ? { ok: true, session } : { ok: false, code: "server" };
    },

    async stop(device) {
      const h = await self.saved(device);
      if (!h) return { ok: false, code: "none" };
      const r = await d.keys.post("/h/1/bike", "health/bike", { op: "stop", session: h.session }, { retryOn: ["unknown"] });
      return r.ok ? { ok: true } : r;
    },

    async check(device) {
      const h = await self.saved(device);
      if (!h) return { ok: false, code: "none" };
      let taken = 0;
      let bad = 0;
      for (let page = 0; page < 50; page++) {
        const cursor = (await read()).devices[device]?.cursor ?? 0;
        let r: Awaited<ReturnType<typeof readReply<Record<string, unknown>>>>;
        try {
          r = await readReply<Record<string, unknown>>(await d.net.fetch(`${d.net.base}/h/1/bike/${h.feed}?after=${cursor}`));
        } catch {
          return { ok: false, code: "network" };
        }
        if (!r.ok) return { ok: false, code: r.code === "slow" || r.code === "gone" || r.code === "unknown" ? r.code : "server" };
        const session = readSession(r.body.session);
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
          if (!e || e.feed !== h.feed) return;
          if (next > e.cursor) e.cursor = next;
        });
        if (stuck || r.body.more !== true) return { ok: true, session, taken, bad, unsaved: stuck };
      }
      return { ok: false, code: "server" };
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
        const r = await self.check(device).catch((): BikeCheck => ({ ok: false, code: "network" }));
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
        if (self.following(r.session)) schedule(POLL_MS);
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
        following ||= r.unsaved || self.following(r.session);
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
