/* pol: ForceDecks self-service (`/health/s/<device>` when the backend says the device is a forcedecks one): the logic,
   with no interface text, only codes. The shared design (ForceDecks system document v1.0, §4.1, §8.1):
   1. `GET /h/1/dev/<id>` says what the device is (seca, forcedecks or another lab device); nothing is guessed.
   2. Profile: birth month and sex, signed health/fd {op:"profile"} → the person's ForceDecks handle (ext), a feed
      token to read results by and its 4-character label; the name the device's screen shows comes with the feed once made; kept in the scratch under one key, `fd`.
      The profile changing, or this device taking another account, forgets it (`forget`).
   3. Start: signed {op:"start", ext} → a lease on the device; the person picks the test on the device's screen
      (ForceDecks' Auto Detect by default), so no test type is sent.
   4. Results: `GET /h/1/fd/<feed>?after=<seq>`, sealed to this account's key (HPKE, info zu-health-fd-1, no lab
      signature: the app trusts its own backend, as for seca), opened, checked and ingested; the cursor moves only
      past what was taken or is certainly bad.
   Polling only while the page is visible and something is moving (`follow`), never in the background. */

import { hpkeOpen } from "./lib/health/proto/hpke.ts";
import { type Failure, type Net, readReply } from "./lib/health/proto/request.ts";
import type { KeyStore } from "./lib/health/store/keys.ts";
import { DEVICE } from "./self-flow.ts";

export const FD_INFO = new TextEncoder().encode("zu-health-fd-1");
/** Between polls while something moves; after errors it backs off along BACKOFF_MS */
export const POLL_MS = 3_000;
export const BACKOFF_MS = [3_000, 6_000, 12_000, 30_000] as const;
/** Between asks of the device's state while a test is under way (the backend calls it unavailable 5 s after its last report) */
export const DEVICE_POLL_MS = 3_000;
/** After a lease ends, results may still come in for this long */
export const GRACE_MS = 5 * 60_000;
/** Results stay on the backend this long: a device whose last lease is older isn't asked again */
export const KEEP_MS = 7 * 86_400_000;

const K = "fd";
const EXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FEED = /^[A-Za-z0-9_-]{43}$/;
/* the profile's family name, 4 characters with no 0/O/1/I; the full name the screen shows is "<yyyyMMddHHmmss> <label>" */
const LABEL = /^[A-HJ-NP-Z2-9]{4}$/;
const NAME = /^\d{14} [A-HJ-NP-Z2-9]{4}$/;
const LEASES = ["opening", "open", "closed", "failed"] as const;
const PROFILES = ["creating", "ready", "failed"] as const;

export interface FdProfile {
  /** YYYY-MM */
  birth: string;
  gender: "Male" | "Female";
}

/** What the backend says a self-service device is */
export type DeviceKind =
  | { ok: true; kind: "seca" | "lab"; name: string }
  | { ok: true; kind: "forcedecks"; name: string; state: "available" | "in_use" | "unavailable" | null; since: number | null }
  | { ok: false; code: "gone" | "network" | "server" | "slow" };

export interface FdView {
  /** `name` is what the device's screen shows, there once the profile is made; null before */
  profile: { state: (typeof PROFILES)[number]; label: string; name: string | null; code: string | null };
  lease: { state: (typeof LEASES)[number]; since: number; code: string | null } | null;
}

interface Entry {
  ext: string;
  feed: string;
  label: string;
  gen: number;
  /** The last result seq taken */
  cursor: number;
  /** When a lease was last seen here (ms): results are fetched once more within KEEP_MS of it */
  lastLease: number | null;
}
interface Kept {
  /** The profile's version: one up each time it changes or the account goes */
  gen: number;
  devices: Record<string, Entry>;
}

export interface FdSelfDeps {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  keys: Pick<KeyStore, "registeredPk" | "register" | "secret" | "post">;
  net: Pick<Net, "fetch" | "base">;
  ingest(doc: Record<string, unknown>): Promise<"saved" | "seen">;
  /** The person's birth month and sex as the profile holds them (either may be missing) */
  profile(): Promise<Partial<FdProfile>>;
  /** The person's account id, the uid a result names */
  me(): string | Promise<string>;
  now(): number;
}

export type FetchResult =
  | { ok: true; view: FdView; taken: number; bad: number }
  | { ok: false; code: "noprofile" | "network" | "server" | "slow" | "gone" | "unknown" };

export interface FollowOptions {
  visible(): boolean;
  /** Calls fn when the page comes back to the front; returns the unsubscribe */
  onVisible(fn: () => void): () => void;
  /** Each fetch's outcome */
  onResult(r: FetchResult): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface DeviceFollowOptions {
  visible(): boolean;
  /** Calls fn when the page comes back to the front; returns the unsubscribe */
  onVisible(fn: () => void): () => void;
  /** The device's state each time it is asked and answers (null when the backend doesn't say) */
  onState(state: "available" | "in_use" | "unavailable" | null): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface FdSelf {
  /** What the device is; a malformed id is gone without asking */
  kind(device: string): Promise<DeviceKind>;
  /** The handle kept for this device, while the profile it was made from is the current one */
  saved(device: string): Promise<{ ext: string; feed: string; label: string } | null>;
  register(device: string, p: FdProfile): Promise<{ ok: true; label: string; state: "creating" | "ready" } | Failure>;
  start(device: string): Promise<{ ok: true } | Failure | { ok: false; code: "noprofile" }>;
  /** Asks once: the profile's and lease's state, and takes any new results */
  check(device: string): Promise<FetchResult>;
  /** Whether to keep asking: a profile being made, a lease opening or open, or seen ended here less than GRACE_MS ago */
  following(device: string, view: FdView): boolean;
  /** Asks every POLL_MS while the page is visible and following(), backing off after errors; returns the stop */
  follow(device: string, o: FollowOptions): () => void;
  /** Asks the device's state every DEVICE_POLL_MS while the page is visible, backing off after errors; returns the stop */
  followDevice(device: string, o: DeviceFollowOptions): () => void;
  /** Asks once for each device with a lease in the last KEEP_MS: on opening the app, and before the account goes */
  catchUp(): Promise<number>;
  /** The profile changed or the account went: what was made from it isn't used again */
  forget(): Promise<void>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);
const oneOf = <T extends string>(all: readonly T[], v: unknown): T | null => (all.find((x) => x === v) ?? null) as T | null;

function readKept(v: unknown): Kept {
  if (!isObj(v)) return { gen: 0, devices: {} };
  const gen = num(v.gen) ?? 0;
  const devices: Record<string, Entry> = {};
  if (isObj(v.devices))
    for (const [device, e] of Object.entries(v.devices)) {
      if (!DEVICE.test(device) || !isObj(e)) continue;
      const ext = str(e.ext);
      const feed = str(e.feed);
      const label = str(e.label);
      const g = num(e.gen);
      /* the label is only shown: one kept in an older form doesn't lose the handle */
      if (!ext || !EXT.test(ext) || !feed || !FEED.test(feed) || !label || g === null) continue;
      devices[device] = { ext, feed, label, gen: g, cursor: num(e.cursor) ?? 0, lastLease: num(e.lastLease) };
    }
  return { gen, devices };
}

function readView(b: Record<string, unknown>): FdView | null {
  const p = b.profile;
  if (!isObj(p)) return null;
  const pState = oneOf(PROFILES, p.state);
  const label = str(p.label);
  if (!pState || !label || !LABEL.test(label)) return null;
  let lease: FdView["lease"] = null;
  if (isObj(b.lease)) {
    const s = oneOf(LEASES, b.lease.state);
    const since = num(b.lease.since);
    if (!s || since === null) return null;
    lease = { state: s, since, code: str(b.lease.code) };
  } else if (b.lease !== null && b.lease !== undefined) return null;
  const name = str(p.name);
  return { profile: { state: pState, label, name: name && NAME.test(name) ? name : null, code: str(p.code) }, lease };
}

/** base64url or base64, with or without padding */
function bytesOf(ct: string): Uint8Array | null {
  const t = ct.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  if (!/^[A-Za-z0-9_-]+$/.test(t)) return null;
  try {
    const bin = atob(t.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (t.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export function createFdSelf(d: FdSelfDeps): FdSelf {
  /* one read-modify-write at a time: the page and a catch-up may both write the key */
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

  /* the first time a lease is seen ended here: GRACE_MS runs from then, not from when it started */
  const ended = new Map<string, number>();

  /** Opens, checks and ingests one sealed result: "taken" (new here), "seen" (already in the database: a handle made again
      reads from the start), "bad" (never readable: skip it), or "later" (try again) */
  const take = async (device: string, ct: string): Promise<"taken" | "seen" | "bad" | "later"> => {
    const sk = await d.keys.secret();
    if (!sk) return "later";
    const bytes = bytesOf(ct);
    if (!bytes || bytes.length <= 32) return "bad";
    let p: unknown;
    try {
      const plain = await hpkeOpen(sk, bytes.subarray(0, 32), bytes.subarray(32), { info: FD_INFO });
      if (!plain) return "bad";
      p = JSON.parse(new TextDecoder().decode(plain));
    } catch {
      return "bad";
    }
    if (!isObj(p)) return "bad";
    const { id, at, tz, obs } = p;
    if (p.v !== 1 || p.device !== device || typeof id !== "string" || num(at) === null || num(tz) === null || !Array.isArray(obs))
      return "bad";
    try {
      const out = await d.ingest({ v: 1, id, uid: await d.me(), src: `lab:${device}`, at, tz, obs });
      return out === "seen" ? "seen" : "taken";
    } catch {
      return "later";
    }
  };

  const self: FdSelf = {
    async kind(device) {
      if (!DEVICE.test(device)) return { ok: false, code: "gone" };
      let r: Awaited<ReturnType<typeof readReply<Record<string, unknown>>>>;
      try {
        r = await readReply<Record<string, unknown>>(await d.net.fetch(`${d.net.base}/h/1/dev/${device}`));
      } catch {
        return { ok: false, code: "network" };
      }
      if (!r.ok) return { ok: false, code: r.code === "gone" || r.code === "bad" ? "gone" : r.code === "slow" ? "slow" : "server" };
      const name = str(r.body.name) ?? device;
      const kind = r.body.kind;
      if (kind === "seca" || kind === "lab") return { ok: true, kind, name };
      if (kind === "forcedecks")
        return {
          ok: true,
          kind,
          name,
          state: oneOf(["available", "in_use", "unavailable"] as const, r.body.state),
          since: num(r.body.since),
        };
      return { ok: false, code: "server" };
    },

    async saved(device) {
      const k = await read();
      const e = k.devices[device];
      return e && e.gen === k.gen ? { ext: e.ext, feed: e.feed, label: e.label } : null;
    },

    async register(device, p) {
      if (!DEVICE.test(device)) return { ok: false, code: "gone" };
      const gen = (await read()).gen;
      const pk = await pkOf();
      if (!pk.ok) return pk;
      const r = await d.keys.post<{ ext?: unknown; feed?: unknown; label?: unknown; state?: unknown }>(
        "/h/1/fd",
        "health/fd",
        { op: "profile", device, birth: p.birth, gender: p.gender, pk: pk.pk },
        { retryOn: ["unknown"] },
      );
      if (!r.ok) return r;
      const ext = str(r.body.ext);
      const feed = str(r.body.feed);
      const label = str(r.body.label);
      const state = oneOf(["creating", "ready"] as const, r.body.state);
      if (!ext || !EXT.test(ext) || !feed || !FEED.test(feed) || !label || !LABEL.test(label) || !state)
        return { ok: false, code: "server" };
      /* the profile changed while this was being made (another tab, or sync): the handle is for the old one */
      const kept = await update((k) => {
        if (k.gen !== gen) return false;
        const old = k.devices[device];
        /* the same ext keeps its cursor and lease; a new feed for it reads the same results */
        k.devices[device] = old && old.ext === ext ? { ...old, feed, label, gen } : { ext, feed, label, gen, cursor: 0, lastLease: null };
        return true;
      });
      return kept ? { ok: true, label, state } : { ok: false, code: "server" };
    },

    async start(device) {
      const h = await self.saved(device);
      if (!h) return { ok: false, code: "noprofile" };
      const pk = await pkOf();
      if (!pk.ok) return pk;
      const r = await d.keys.post("/h/1/fd", "health/fd", { op: "start", device, ext: h.ext, pk: pk.pk }, { retryOn: ["unknown"] });
      if (!r.ok) return r;
      if (r.body.state !== "opening" && r.body.state !== "open") return { ok: false, code: "server" };
      const now = d.now();
      ended.delete(device);
      await update((k) => {
        const e = k.devices[device];
        if (e) e.lastLease = now;
      });
      return { ok: true };
    },

    async check(device) {
      const h = await self.saved(device);
      if (!h) return { ok: false, code: "noprofile" };
      let feed = h.feed;
      let taken = 0;
      let bad = 0;
      let renewed = false;
      for (let page = 0; page < 50; page++) {
        const cursor = (await read()).devices[device]?.cursor ?? 0;
        let r: Awaited<ReturnType<typeof readReply<Record<string, unknown>>>>;
        try {
          r = await readReply<Record<string, unknown>>(await d.net.fetch(`${d.net.base}/h/1/fd/${feed}?after=${cursor}`));
        } catch {
          return { ok: false, code: "network" };
        }
        if (!r.ok) {
          /* the feed went (too many newer ones, or too old): ask for a new one with the same profile, once */
          if (r.code === "unknown" && !renewed) {
            renewed = true;
            const p = await d.profile();
            if (!p.birth || !p.gender) return { ok: false, code: "noprofile" };
            const again = await self.register(device, { birth: p.birth, gender: p.gender });
            if (!again.ok) return { ok: false, code: again.code === "network" ? "network" : "unknown" };
            feed = (await self.saved(device))?.feed ?? feed;
            continue;
          }
          return { ok: false, code: r.code === "slow" || r.code === "gone" || r.code === "unknown" ? r.code : "server" };
        }
        const view = readView(r.body);
        if (!view) return { ok: false, code: "server" };
        const items = Array.isArray(r.body.items) ? r.body.items : [];
        let next = cursor;
        let stuck = false;
        for (const it of items) {
          if (!isObj(it)) continue;
          const seq = num(it.seq);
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
        const now = d.now();
        if (view.lease && view.lease.state !== "opening" && view.lease.state !== "open") {
          if (!ended.has(device)) ended.set(device, now);
        } else ended.delete(device);
        await update((k) => {
          const e = k.devices[device];
          if (!e || e.ext !== h.ext) return;
          if (next > e.cursor) e.cursor = next;
          if (view.lease) e.lastLease = Math.max(e.lastLease ?? 0, view.lease.since);
        });
        if (stuck || r.body.more !== true) return { ok: true, view, taken, bad };
      }
      return { ok: false, code: "server" };
    },

    following(device, view) {
      if (view.profile.state === "creating") return true;
      const l = view.lease;
      if (!l) return false;
      if (l.state === "opening" || l.state === "open") return true;
      const at = ended.get(device);
      return at === undefined || d.now() - at < GRACE_MS;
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
        if (stopped || running) return;
        /* hidden: stop until the page is back (onVisible) */
        if (!o.visible()) return;
        running = true;
        const r = await self.check(device).catch((): FetchResult => ({ ok: false, code: "network" }));
        running = false;
        if (stopped) return;
        o.onResult(r);
        if (!r.ok) {
          if (r.code === "noprofile") return;
          const ms = BACKOFF_MS[Math.min(errors, BACKOFF_MS.length - 1)] as number;
          errors++;
          return schedule(ms);
        }
        errors = 0;
        if (self.following(device, r.view)) schedule(POLL_MS);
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

    followDevice(device, o) {
      const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
      const clearTimer = o.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
      let stopped = false;
      let running = false;
      let timer: unknown = null;
      let errors = 0;
      const tick = async () => {
        if (stopped || running || !o.visible()) return;
        running = true;
        const k = await self.kind(device).catch((): DeviceKind => ({ ok: false, code: "network" }));
        running = false;
        if (stopped) return;
        let ms: number = DEVICE_POLL_MS;
        if (k.ok && k.kind === "forcedecks") {
          errors = 0;
          o.onState(k.state);
        } else {
          ms = BACKOFF_MS[Math.min(errors, BACKOFF_MS.length - 1)] as number;
          errors++;
        }
        timer = setTimer(() => {
          timer = null;
          void tick();
        }, ms);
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
      for (const [device, e] of Object.entries(k.devices)) {
        if (e.gen !== k.gen || e.lastLease === null || now - e.lastLease > KEEP_MS) continue;
        const r = await self.check(device);
        if (r.ok) taken += r.taken;
      }
      return taken;
    },

    async forget() {
      ended.clear();
      await update((k) => {
        k.gen += 1;
        k.devices = {};
      });
    },
  };
  return self;
}
