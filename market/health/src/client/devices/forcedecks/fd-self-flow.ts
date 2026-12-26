import { type Failure, readReply } from "../../lib/health/proto/request.ts";
import { DEVICE } from "../self-flow.ts";
import {
  type CaughtUp,
  FEED,
  int,
  isObj,
  KEEP_MS,
  keepAsking,
  keptIn,
  oneOf,
  publicKey,
  type StationDeps,
  str,
  takePage,
  type Watching,
} from "../station-flow.ts";

export const FD_INFO = new TextEncoder().encode("zu-health-fd-1");
export const GRACE_MS = 5 * 60_000;

const K = "fd";
const EXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LABEL = /^[A-HJ-NP-Z2-9]{4}$/;
const NAME = /^\d{14} [A-HJ-NP-Z2-9]{4}$/;
const LEASES = ["opening", "open", "closed", "failed"] as const;
const PROFILES = ["creating", "ready", "failed"] as const;

export interface FdProfile {
  birth: string;
  gender: "Male" | "Female";
}

export type DeviceKind =
  | { ok: true; kind: "seca" | "lab" | "bike" | "dynamo"; name: string }
  | { ok: true; kind: "room"; name: string; tz: string | null; sides: ("left" | "right")[] }
  | { ok: true; kind: "forcedecks"; name: string; state: "available" | "in_use" | "unavailable" | null; since: number | null }
  | { ok: false; code: "gone" | "network" | "server" | "slow" };

export interface FdView {
  profile: { state: (typeof PROFILES)[number]; label: string; name: string | null; code: string | null };
  lease: { state: (typeof LEASES)[number]; since: number; code: string | null } | null;
}

interface Entry {
  ext: string;
  feed: string;
  label: string;
  gen: number;
  cursor: number;
  lastLease: number | null;
  bad: number;
}
interface Kept {
  gen: number;
  devices: Record<string, Entry>;
}

export interface FdSelfDeps extends StationDeps {
  profile(): Promise<Partial<FdProfile>>;
}

export type FetchResult =
  | { ok: true; view: FdView; taken: number; ids: readonly string[]; bad: number; unsaved: boolean }
  | { ok: false; code: "noprofile" | "network" | "server" | "slow" | "gone" | "unknown" };

interface FollowOptions extends Watching {
  onResult(r: FetchResult): void;
}

interface DeviceFollowOptions extends Watching {
  onState(state: "available" | "in_use" | "unavailable" | null): void;
}

export interface FdSelf {
  kind(device: string): Promise<DeviceKind>;
  saved(device: string): Promise<{ ext: string; feed: string; label: string } | null>;
  register(device: string, p: FdProfile): Promise<{ ok: true; label: string; state: "creating" | "ready" } | Failure>;
  start(device: string): Promise<{ ok: true } | Failure | { ok: false; code: "noprofile" }>;
  check(device: string): Promise<FetchResult>;
  following(device: string, view: FdView): boolean;
  follow(device: string, o: FollowOptions): () => void;
  followDevice(device: string, o: DeviceFollowOptions): () => void;
  catchUp(): Promise<CaughtUp>;
  forget(): Promise<void>;
}

function readKept(v: unknown): Kept {
  if (!isObj(v)) return { gen: 0, devices: {} };
  const gen = int(v.gen) ?? 0;
  const devices: Record<string, Entry> = {};
  if (isObj(v.devices))
    for (const [device, e] of Object.entries(v.devices)) {
      if (!DEVICE.test(device) || !isObj(e)) continue;
      const ext = str(e.ext);
      const feed = str(e.feed);
      const label = str(e.label);
      const g = int(e.gen);
      if (!ext || !EXT.test(ext) || !feed || !FEED.test(feed) || !label || g === null) continue;
      devices[device] = { ext, feed, label, gen: g, cursor: int(e.cursor) ?? 0, lastLease: int(e.lastLease), bad: int(e.bad) ?? 0 };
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
    const since = int(b.lease.since);
    if (!s || since === null) return null;
    lease = { state: s, since, code: str(b.lease.code) };
  } else if (b.lease !== null && b.lease !== undefined) return null;
  const name = str(p.name);
  return { profile: { state: pState, label, name: name && NAME.test(name) ? name : null, code: str(p.code) }, lease };
}

export function createFdSelf(d: FdSelfDeps): FdSelf {
  const { read, update } = keptIn(d, K, readKept);
  const ended = new Map<string, number>();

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
      if (kind === "seca" || kind === "lab" || kind === "bike" || kind === "dynamo") return { ok: true, kind, name };
      if (kind === "room") {
        const raw = r.body.sides;
        const sides = Array.isArray(raw) ? (["left", "right"] as const).filter((s) => raw.includes(s)) : [];
        return { ok: true, kind, name, tz: str(r.body.tz), sides };
      }
      if (kind === "forcedecks")
        return {
          ok: true,
          kind,
          name,
          state: oneOf(["available", "in_use", "unavailable"] as const, r.body.state),
          since: int(r.body.since),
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
      const pk = await publicKey(d.keys);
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
      const kept = await update((k) => {
        if (k.gen !== gen) return false;
        const old = k.devices[device];
        k.devices[device] =
          old && old.ext === ext ? { ...old, feed, label, gen } : { ext, feed, label, gen, cursor: 0, lastLease: null, bad: 0 };
        return true;
      });
      return kept ? { ok: true, label, state } : { ok: false, code: "server" };
    },

    async start(device) {
      const h = await self.saved(device);
      if (!h) return { ok: false, code: "noprofile" };
      const pk = await publicKey(d.keys);
      if (!pk.ok) return pk;
      const r = await d.keys.post("/h/1/fd", "health/fd", { op: "start", device, ext: h.ext, pk: pk.pk }, { retryOn: ["unknown"] });
      if (!r.ok) return r;
      if (r.body.state !== "opening" && r.body.state !== "open") return { ok: false, code: "server" };
      const now = d.now();
      ended.delete(device);
      await update((k) => {
        const e = k.devices[device];
        if (!e) return;
        e.lastLease = now;
        e.bad = 0;
      });
      return { ok: true };
    },

    async check(device) {
      const h = await self.saved(device);
      if (!h) return { ok: false, code: "noprofile" };
      let feed = h.feed;
      const ids: string[] = [];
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
        const got = await takePage(d, FD_INFO, device, cursor, r.body.items);
        ids.push(...got.ids);
        const now = d.now();
        if (view.lease && view.lease.state !== "opening" && view.lease.state !== "open") {
          if (!ended.has(device)) ended.set(device, now);
        } else ended.delete(device);
        const bad = await update((k) => {
          const e = k.devices[device];
          if (!e || e.ext !== h.ext) return got.bad;
          if (got.next > e.cursor) {
            e.cursor = got.next;
            e.bad += got.bad;
          }
          if (view.lease) e.lastLease = Math.max(e.lastLease ?? 0, view.lease.since);
          return e.bad;
        });
        if (got.stuck || r.body.more !== true) return { ok: true, view, taken: ids.length, ids, bad, unsaved: got.stuck };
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
      return keepAsking(
        () => self.check(device).catch((): FetchResult => ({ ok: false, code: "network" })),
        (r) => {
          o.onResult(r);
          if (!r.ok) return r.code === "noprofile" ? "stop" : "later";
          if (r.unsaved) return "later";
          return self.following(device, r.view) ? "again" : "stop";
        },
        o,
      );
    },

    followDevice(device, o) {
      return keepAsking(
        () => self.kind(device).catch((): DeviceKind => ({ ok: false, code: "network" })),
        (k) => {
          if (!k.ok || k.kind !== "forcedecks") return "later";
          o.onState(k.state);
          return "again";
        },
        o,
      );
    },

    async catchUp() {
      const k = await read();
      const now = d.now();
      let taken = 0;
      let following = false;
      let failed = false;
      for (const [device, e] of Object.entries(k.devices)) {
        if (e.gen !== k.gen || e.lastLease === null || now - e.lastLease > KEEP_MS) continue;
        const r = await self.check(device);
        if (!r.ok) {
          failed ||= r.code === "network" || r.code === "server" || r.code === "slow";
          continue;
        }
        taken += r.taken;
        following ||= r.unsaved || self.following(device, r.view);
      }
      return { taken, following, failed };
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
