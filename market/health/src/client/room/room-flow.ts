import type { RoomImport } from "../lib/health/db/room.ts";
import { isObj, nat, oneOf, str } from "../lib/health/guards.ts";
import { guestsOwn, showsInBed } from "../lib/health/metrics/bed.ts";
import { type Failure, type Net, readReply } from "../lib/health/proto/request.ts";
import type { KeyStore } from "../lib/health/store/keys.ts";
import { offsetIn } from "../lib/health/time.ts";
import { lockInTime } from "../lib/limits.ts";

const ROOM_KEEP_MS = 30 * 86_400_000;
const SETTLE_MS = 86_400_000;
const PAGES = 20;
const ROUNDS = 5;
const WAIT_MS = 60_000;
const LOCK_WAIT_MS = 20_000;
const K = "room";
const ROOM = /^[a-z0-9-]{1,64}$/;
const STAY = /^[A-Za-z0-9_-]{22}$/;
const CODE = /^(x:[a-z0-9_]{1,64}|loinc:[0-9]{1,7}-[0-9])$/;
const REASONS = ["left", "moved", "expired"] as const;
const SIDES = ["left", "right"] as const;

type Reason = (typeof REASONS)[number];
type Side = (typeof SIDES)[number];

export interface RoomPlace {
  name: string;
  tz: string | null;
  sides: Side[];
}

export interface RoomStay {
  stay: string;
  room: string;
  name: string;
  tz: string | null;
  sides: Side[];
  from: number;
  until: number;
  to: number | null;
  reason: Reason | null;
  after: number;
  doneTo: number;
  reach: number;
  pulled: number | null;
  winTo: number | null;
  seen: number | null;
  gap: [number, number] | null;
  gapShown: boolean;
  endShown: boolean;
  inBed: Record<string, number>;
  settle: number | null;
  finished: boolean;
  voided: boolean;
  movedTo: string | null;
  erased: boolean;
}

export const heardOf = (stays: readonly RoomStay[]): Record<string, number> =>
  Object.fromEntries(stays.filter((s) => s.to === null).map((s) => [s.room, s.winTo ?? s.reach]));

interface Kept {
  gen: number;
  stays: Record<string, RoomStay>;
  tried: number | null;
}

type Ended = { stay: string; room: string; name: string; reason: Reason; to: number; voided: boolean; movedTo: string | null };

type RoomPull = { ok: true; written: number; finished: boolean; more: boolean; skipped?: true } | Failure | { ok: false; code: "none" };

interface RoomLocks {
  request<T>(name: string, options: { ifAvailable?: boolean; waitMs?: number }, fn: (got: boolean) => Promise<T>): Promise<T>;
}

export const roomLocks = (): RoomLocks | undefined => {
  const l = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!l) return undefined;
  return {
    request: (name, { waitMs, ...options }, fn) =>
      waitMs ? lockInTime(l, name, () => fn(true), waitMs) : l.request(name, options, (held) => fn(held !== null)),
  };
};

const TRIED_MS = 24 * 3_600_000;

export interface RoomDeps {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  box: { seal(v: unknown): Promise<unknown>; open(b: unknown): Promise<unknown> };
  keys: Pick<KeyStore, "post" | "registeredPk">;
  net: Pick<Net, "fetch" | "base">;
  importRoom(a: RoomImport): Promise<{ written: number }>;
  eraseRoomStay(stay: string): Promise<{ erased: number }>;
  now(): number;
  tz(at: number): number;
  locks?: RoomLocks | undefined;
  linked?(): Promise<boolean>;
}

export interface RoomSelf {
  place(room: string): Promise<{ ok: true; place: RoomPlace } | Failure>;
  checkIn(room: string, place?: RoomPlace): Promise<{ ok: true; stay: RoomStay; again: boolean } | Failure>;
  leave(stay: string): Promise<{ ok: true } | Failure | { ok: false; code: "none" }>;
  refresh(): Promise<{ ok: true; current: string | null } | Failure>;
  pull(stay: string): Promise<RoomPull>;
  due(again: boolean): Promise<boolean>;
  sync(): Promise<{ ok: true; written: number } | Failure>;
  missed(stay: string): boolean;
  stays(): Promise<RoomStay[]>;
  moves(): Promise<RoomStay[]>;
  ack(stay: string, what: "gap" | "end"): Promise<void>;
  forget(): Promise<void>;
  subscribe(fn: () => void): () => void;
}

const sidesOf = (v: unknown): Side[] => (Array.isArray(v) ? SIDES.filter((s) => v.includes(s)) : []);

function byDesk(v: Record<string, unknown>): { voided: boolean; movedTo: string | null } {
  if (v.by !== "desk" || v.reason !== "moved") return { voided: false, movedTo: null };
  const next = isObj(v.next) ? (str(v.next.name) ?? str(v.next.room)) : null;
  return { voided: v.void === true, movedTo: next };
}

function readVoided(v: unknown): { stay: string; movedTo: string | null }[] {
  if (!Array.isArray(v)) return [];
  const out: { stay: string; movedTo: string | null }[] = [];
  for (const e of v) {
    if (!isObj(e)) continue;
    const stay = str(e.stay);
    if (stay && STAY.test(stay)) out.push({ stay, movedTo: isObj(e.next) ? (str(e.next.name) ?? str(e.next.room)) : null });
  }
  return out;
}

function readEnded(v: unknown): Ended | null {
  if (!isObj(v)) return null;
  const stay = str(v.stay);
  const room = str(v.room);
  const reason = oneOf(REASONS, v.reason);
  const to = nat(v.to);
  if (!stay || !STAY.test(stay) || !room || !ROOM.test(room) || !reason || to === null) return null;
  return { stay, room, name: str(v.name) ?? room, reason, to, ...byDesk(v) };
}

function readStay(v: unknown): RoomStay | null {
  if (!isObj(v)) return null;
  const stay = str(v.stay);
  const room = str(v.room);
  const from = nat(v.from);
  const until = nat(v.until);
  if (!stay || !STAY.test(stay) || !room || !ROOM.test(room) || from === null || until === null) return null;
  const inBed: Record<string, number> = {};
  if (isObj(v.inBed)) for (const [k, t] of Object.entries(v.inBed)) if (typeof t === "number" && Number.isSafeInteger(t)) inBed[k] = t;
  const gap = Array.isArray(v.gap) && nat(v.gap[0]) !== null && nat(v.gap[1]) !== null ? ([v.gap[0], v.gap[1]] as [number, number]) : null;
  return {
    stay,
    room,
    name: str(v.name) ?? room,
    tz: str(v.tz),
    sides: sidesOf(v.sides),
    from,
    until,
    to: nat(v.to),
    reason: oneOf(REASONS, v.reason),
    after: nat(v.after) ?? 0,
    doneTo: nat(v.doneTo) ?? from,
    reach: nat(v.reach) ?? from,
    pulled: nat(v.pulled),
    winTo: nat(v.winTo),
    seen: nat(v.seen),
    gap,
    gapShown: v.gapShown === true,
    endShown: v.endShown === true,
    inBed,
    settle: nat(v.settle),
    finished: v.finished === true,
    voided: v.voided === true,
    movedTo: str(v.movedTo),
    erased: v.erased === true,
  };
}

function readKept(v: unknown): Kept {
  const gen = isObj(v) ? (nat(v.gen) ?? 0) : 0;
  const stays: Record<string, RoomStay> = {};
  if (isObj(v) && isObj(v.stays))
    for (const e of Object.values(v.stays)) {
      const s = readStay(e);
      if (s) stays[s.stay] = s;
    }
  return { gen, stays, tried: isObj(v) ? nat(v.tried) : null };
}

export function createRoomSelf(d: RoomDeps): RoomSelf {
  let chain: Promise<unknown> = Promise.resolve();
  const kept = async (unreadable: (e: unknown) => unknown): Promise<Kept> => {
    const raw = await d.scratch.get(K);
    return readKept(raw === undefined || raw === null ? null : await d.box.open(raw).catch(unreadable));
  };
  const opened = () => kept((e) => Promise.reject(e));
  const load = () => kept(() => null);
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of listeners)
      try {
        l();
      } catch {}
  };
  const misses = new Set<string>();
  const mark = (stay: string, missed: boolean) => {
    if (misses.has(stay) === missed) return;
    if (missed) misses.add(stay);
    else misses.delete(stay);
    notify();
  };
  const update = <T>(fn: (k: Kept) => T, from = opened): Promise<T> => {
    const change = async () => {
      const k = await from();
      const out = fn(k);
      await d.scratch.set(K, await d.box.seal(k));
      return out;
    };
    const run = chain.then(async () => {
      const out = await (d.locks ? d.locks.request("physimind:room", { waitMs: LOCK_WAIT_MS }, change) : change());
      notify();
      return out;
    });
    chain = run.catch(() => {});
    return run;
  };
  const read = (from = load): Promise<Kept> => {
    const run = chain.then(from);
    chain = run.catch(() => {});
    return run;
  };
  const asked = new Set<string>();
  const flights = new Map<string, Promise<RoomPull>>();
  const voidIds = new Set<string>();
  const settleVoids = async () => {
    const ids = new Set(voidIds);
    for (const s of Object.values((await read()).stays)) {
      if (s.erased) ids.delete(s.stay);
      else if (s.voided) ids.add(s.stay);
    }
    if (!ids.size) return 0;
    const run = async () => {
      let erased = 0;
      const done = new Set<string>();
      for (const id of ids) {
        await flights.get(id)?.catch(() => null);
        const r = await d.eraseRoomStay(id).catch(() => null);
        if (!r) continue;
        erased += r.erased;
        done.add(id);
      }
      await update((k) => {
        for (const id of done) {
          const s = k.stays[id];
          if (s?.voided) s.erased = true;
        }
      });
      return erased;
    };
    return d.locks
      ? await d.locks.request("physimind:room-pull", { ifAvailable: true }, (got) => (got ? run() : Promise.resolve(0)))
      : await run();
  };
  const timed = async <T>(p: Promise<T>, late: T): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([p, new Promise<T>((ok) => (timer = setTimeout(() => ok(late), WAIT_MS)))]);
    } finally {
      clearTimeout(timer);
    }
  };
  const post = (body: Record<string, unknown>) =>
    timed<{ ok: true; body: Record<string, unknown> } | Failure>(
      d.keys.post<Record<string, unknown>>("/h/1/room", "health/room", body, { retryOn: ["unknown"] }),
      {
        ok: false,
        code: "network",
      },
    );

  const tzMin = (s: Pick<RoomStay, "tz">, at: number): number => offsetIn(s.tz, at) ?? d.tz(at);

  const markEnded = (k: Kept, e: Ended) => {
    const s = k.stays[e.stay];
    if (!s) return;
    s.to = e.to;
    s.reason = e.reason;
    if (e.movedTo) s.movedTo = e.movedTo;
    if (e.voided) {
      s.voided = true;
      s.finished = true;
    }
  };

  const fresh = (stay: string, room: string, name: string, from: number, until: number, place: RoomPlace | null): RoomStay => ({
    stay,
    room,
    name,
    tz: place?.tz ?? null,
    sides: place?.sides ?? [],
    from,
    until,
    to: null,
    reason: null,
    after: 0,
    doneTo: from,
    reach: from,
    pulled: null,
    winTo: null,
    seen: null,
    gap: null,
    gapShown: false,
    endShown: false,
    inBed: {},
    settle: null,
    finished: false,
    voided: false,
    movedTo: null,
    erased: false,
  });

  const close = async (s: RoomStay, to: number) => {
    await d.importRoom({ room: s.room, name: s.name, stay: s.stay, rows: [], end: { ms: to, tz_min: tzMin(s, to) } });
  };

  const self: RoomSelf = {
    async place(room) {
      if (!ROOM.test(room)) return { ok: false, code: "gone" };
      let r: Awaited<ReturnType<typeof readReply<Record<string, unknown>>>>;
      try {
        const res = await timed(
          d.net.fetch(`${d.net.base}/h/1/dev/${room}`).then((got) => readReply<Record<string, unknown>>(got)),
          null,
        );
        if (!res) return { ok: false, code: "network" };
        r = res;
      } catch {
        return { ok: false, code: "network" };
      }
      if (!r.ok) return r;
      if (r.body.kind !== "room") return { ok: false, code: "gone" };
      const tz = str(r.body.tz);
      return {
        ok: true,
        place: { name: str(r.body.name) ?? room, tz: tz && offsetIn(tz, d.now()) !== null ? tz : null, sides: sidesOf(r.body.sides) },
      };
    },

    async checkIn(room, place) {
      if (!ROOM.test(room)) return { ok: false, code: "gone" };
      const gen = (await read(opened)).gen;
      const r = await post({ op: "in", room });
      if (!r.ok) {
        if (r.code === "network" || r.code === "server")
          await update((k) => {
            k.tried = d.now();
          }).catch(() => {});
        return r;
      }
      const stay = str(r.body.stay);
      const from = nat(r.body.from);
      const until = nat(r.body.until);
      if (!stay || !STAY.test(stay) || from === null || until === null || str(r.body.room) !== room) return { ok: false, code: "server" };
      const ended = readEnded(r.body.ended);
      const out = await update((k) => {
        if (k.gen !== gen) return null;
        if (ended) {
          markEnded(k, ended);
          const old = k.stays[ended.stay];
          if (old) old.endShown = true;
        }
        k.tried = null;
        const again = !!k.stays[stay];
        const s = k.stays[stay] ?? fresh(stay, room, str(r.body.name) ?? place?.name ?? room, from, until, place ?? null);
        if (place) {
          s.tz = place.tz;
          s.sides = place.sides;
        }
        k.stays[stay] = s;
        return { stay: { ...s }, again };
      });
      return out ? { ok: true, ...out } : { ok: false, code: "server" };
    },

    async leave(stay) {
      const s = (await read()).stays[stay];
      if (!s) return { ok: false, code: "none" };
      const r = await post({ op: "out", stay });
      if (!r.ok) return r;
      const to = nat(r.body.to);
      if (to === null) return { ok: false, code: "server" };
      await update((k) => {
        const cur = k.stays[stay];
        if (cur && cur.to === null) {
          cur.to = to;
          cur.reason = "left";
          cur.endShown = true;
        }
      });
      return { ok: true };
    },

    async refresh() {
      const gen = (await read()).gen;
      if (!d.net.base || !(await d.keys.registeredPk())) return { ok: true, current: null };
      const r = await post({ op: "now" });
      if (!r.ok) return r;
      const ended = readEnded(r.body.ended);
      const voided = readVoided(r.body.voided);
      for (const v of voided) voidIds.add(v.stay);
      if (ended?.voided) voidIds.add(ended.stay);
      const stay = str(r.body.stay);
      const now = readStay({ ...r.body, tz: null, sides: [] });
      let needPlace: string | null = null;
      const current = await update((k) => {
        if (k.gen !== gen) return null;
        k.tried = null;
        if (ended) markEnded(k, ended);
        for (const v of voided) {
          const s = k.stays[v.stay];
          if (s && !s.voided)
            markEnded(k, { stay: s.stay, room: s.room, name: s.name, reason: "moved", to: s.from, voided: true, movedTo: v.movedTo });
        }
        if (!stay || !now) return null;
        const s = k.stays[stay] ?? fresh(now.stay, now.room, now.name, now.from, now.until, null);
        s.until = now.until;
        s.winTo = nat(r.body.win_to) ?? s.winTo;
        s.seen = nat(r.body.seen) ?? s.seen;
        k.stays[stay] = s;
        if (s.tz === null) needPlace = s.room;
        return stay;
      });
      if (needPlace) {
        const p = await self.place(needPlace);
        if (p.ok)
          await update((k) => {
            const s = current ? k.stays[current] : undefined;
            if (s && s.tz === null) {
              s.tz = p.place.tz;
              s.sides = p.place.sides;
            }
          });
      }
      return { ok: true, current };
    },

    pull(stay) {
      const running = flights.get(stay);
      if (running) return running;
      const fetchAll = async (): Promise<RoomPull> => {
        const gen = (await read()).gen;
        const first = (await read()).stays[stay];
        if (first && first.tz === null && !asked.has(first.room)) {
          asked.add(first.room);
          const p = await self.place(first.room);
          if (!p.ok) asked.delete(first.room);
          else
            await update((k) => {
              const cur = k.stays[stay];
              if (cur && cur.tz === null && k.gen === gen) {
                cur.tz = p.place.tz;
                cur.sides = p.place.sides;
              }
            });
        }
        let written = 0;
        for (let page = 0; page < PAGES; page++) {
          const k = await read();
          const s = k.stays[stay];
          if (!s || k.gen !== gen) return { ok: false, code: "none" };
          if (s.finished || s.voided) return { ok: true, written, finished: true, more: false };
          if (s.settle !== null && d.now() < s.settle + SETTLE_MS) return { ok: true, written, finished: false, more: false };
          const r = await post({ op: "data", stay, after: s.after });
          if ((await read()).gen !== gen) return { ok: false, code: "none" };
          if (!r.ok) {
            if (r.code !== "gone") return r;
            await close(s, s.to ?? Math.min(s.until, d.now()));
            await update((kk) => {
              if (kk.gen === gen) delete kk.stays[stay];
            });
            return r;
          }
          const b = r.body;
          const desk = isObj(b.ended) ? byDesk(b.ended) : null;
          if (desk?.voided) {
            const to = nat(isObj(b.ended) ? b.ended.to : null) ?? s.from;
            await update((kk) => {
              const cur = kk.stays[stay];
              if (cur && kk.gen === gen) markEnded(kk, { stay, room: cur.room, name: cur.name, reason: "moved", to, ...desk });
            });
            return { ok: true, written, finished: true, more: false };
          }
          const next = nat(b.next);
          if (next === null || !Array.isArray(b.points)) return { ok: false, code: "server" };
          let reach = s.reach;
          const inBed = { ...s.inBed };
          for (const p of b.points) {
            if (!isObj(p)) continue;
            const t = nat(p.t);
            const code = str(p.code);
            const bed = oneOf(SIDES, p.side) ?? "";
            if (t !== null && code && showsInBed(code, p.v, t, s.from)) inBed[bed] = Math.min(inBed[bed] ?? t, t);
          }
          const rows: RoomImport["rows"][number][] = [];
          for (const p of b.points) {
            if (!isObj(p)) continue;
            const code = str(p.code);
            const t = nat(p.t);
            const src = str(p.s);
            const v = p.v === null ? null : typeof p.v === "number" && Number.isFinite(p.v) ? p.v : undefined;
            if (!code || !CODE.test(code) || t === null || !src || v === undefined) continue;
            const side = oneOf(SIDES, p.side);
            if (!guestsOwn(code, t, s.from, inBed[side ?? ""] ?? null)) continue;
            reach = Math.max(reach, t);
            const unit = str(p.u);
            rows.push({
              metric: code,
              start_ms: t,
              end_ms: null,
              tz_min: tzMin(s, t),
              value: v,
              ...(unit && v !== null ? { unit } : {}),
              ...(side ? { side } : {}),
              detail: { s: src },
            });
          }
          const ended = isObj(b.ended) ? { reason: oneOf(REASONS, b.ended.reason), to: nat(b.ended.to) } : null;
          const to = ended?.to ?? s.to;
          const more = b.more === true;
          const winTo = nat(b.win_to);
          const keptFrom = nat(b.kept_from);
          const res = await d.importRoom({
            room: s.room,
            name: s.name,
            stay,
            rows,
            ...(to !== null ? { end: { ms: to, tz_min: tzMin(s, to) } } : {}),
            ...(winTo !== null ? { upTo: winTo } : {}),
          });
          written += res.written;
          const done = await update((kk) => {
            const cur = kk.stays[stay];
            if (!cur || kk.gen !== gen) return null;
            if (more || cur.to !== null || (winTo !== null && winTo >= cur.from)) cur.after = Math.max(cur.after, next);
            cur.inBed = inBed;
            if (winTo !== null) cur.winTo = winTo;
            const seen = nat(b.seen);
            if (seen !== null) cur.seen = seen;
            if (to !== null && cur.to === null) {
              cur.to = to;
              cur.reason = ended?.reason ?? cur.reason ?? "expired";
              if (desk?.movedTo) cur.movedTo = desk.movedTo;
            }
            const had = Math.max(cur.doneTo, cur.reach);
            if (keptFrom !== null && keptFrom > had && !cur.gap) cur.gap = [had, keptFrom];
            cur.reach = Math.max(cur.reach, winTo !== null ? Math.min(reach, winTo) : reach);
            cur.pulled = d.now();
            if (!more && winTo !== null) cur.doneTo = Math.max(cur.doneTo, Math.min(winTo, cur.to ?? winTo));
            const reached = cur.to !== null && !more && winTo !== null && winTo >= cur.to;
            if (reached && cur.settle !== null && d.now() >= cur.settle + SETTLE_MS) cur.finished = true;
            else if (reached && cur.settle === null) cur.settle = d.now();
            return { finished: cur.finished };
          });
          if (!done) return { ok: false, code: "none" };
          if (done.finished || !more) return { ok: true, written, finished: done.finished, more: false };
        }
        return { ok: true, written, finished: false, more: true };
      };
      const elsewhere = async () => {
        await d.locks?.request("physimind:room-pull", {}, async () => {});
        const s = (await read()).stays[stay];
        if (s) mark(stay, s.pulled === null);
      };
      const asking = d.locks
        ? d.locks.request("physimind:room-pull", { ifAvailable: true }, (got) =>
            got ? fetchAll() : Promise.resolve<RoomPull>({ ok: true, written: 0, finished: false, more: false, skipped: true }),
          )
        : fetchAll();
      const run = asking.then(
        (r) => {
          if (r.ok && r.skipped) void elsewhere().catch(() => {});
          else mark(stay, !r.ok);
          return r;
        },
        (e: unknown) => {
          mark(stay, true);
          throw e;
        },
      );
      flights.set(stay, run);
      void run.finally(() => flights.delete(stay)).catch(() => {});
      return run;
    },

    async due(again) {
      const k = await read();
      const all = Object.values(k.stays);
      if (all.some((s) => !s.finished && !s.voided)) return true;
      if (k.tried !== null && d.now() - k.tried < TRIED_MS) return true;
      if (again) return false;
      return all.length > 0 || voidIds.size > 0 || ((await d.linked?.().catch(() => true)) ?? false);
    },

    async sync() {
      const now = await self.refresh().catch((): Failure => ({ ok: false, code: "network" }));
      if (!now.ok) for (const s of Object.values((await read()).stays)) if (s.pulled === null && !flights.has(s.stay)) mark(s.stay, true);
      if (!now.ok && now.code !== "network") {
        await settleVoids();
        return now;
      }
      let written = 0;
      const t = d.now();
      for (const s of Object.values((await read()).stays)) {
        if (s.voided) {
          if (s.erased && s.from + ROOM_KEEP_MS < t)
            await update((k) => {
              delete k.stays[s.stay];
            });
          continue;
        }
        const end = s.to ?? s.until;
        if (end + ROOM_KEEP_MS < t) {
          if (!s.finished) await close(s, Math.min(end, t));
          await update((k) => {
            delete k.stays[s.stay];
          });
          continue;
        }
        if (s.finished || !now.ok) continue;
        for (let round = 0; round < ROUNDS; round++) {
          const r = await self.pull(s.stay);
          if (!r.ok) break;
          written += r.written;
          if (!r.more) break;
        }
      }
      written += await settleVoids();
      return now.ok ? { ok: true, written } : now;
    },

    missed: (stay) => misses.has(stay),

    async stays() {
      return Object.values((await read()).stays)
        .filter((s) => !s.voided)
        .sort((a, b) => b.from - a.from);
    },

    async moves() {
      return Object.values((await read()).stays)
        .filter((s) => s.voided && s.erased && !s.endShown)
        .sort((a, b) => b.from - a.from);
    },

    async ack(stay, what) {
      await update((k) => {
        const s = k.stays[stay];
        if (!s) return;
        if (what === "gap") s.gapShown = true;
        else s.endShown = true;
      });
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    async forget() {
      voidIds.clear();
      misses.clear();
      await update((k) => {
        k.gen += 1;
        k.stays = {};
        k.tried = null;
      }, load);
    },
  };
  return self;
}
