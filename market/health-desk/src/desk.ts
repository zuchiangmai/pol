// What 健康服务台 hands to the view that came with pol (V0.2's desk): who may
// use the desk, the test room's devices and rooms with the sessions holding
// them, and the actions V0.2's backend took, done here with records. The
// compartment has no clock, no timer and no network; time is ctx.clock's.
//
// Records, all but the last written to the city:
// - desk/place (key: the place's id) by a coordinator: a device or a room.
// - desk/staff (key: the person's DID) by a coordinator: { who, ok }; the
//   latest from anyone in office counts. Coordinators are always staff (V0.2's
//   admins); those a coordinator let in are staff too.
// - desk/session by staff: a test on a device or a stay in a room. It names
//   the place and the times, never the person: it carries a mark only the
//   holder of the person's code can match (code.ts).
// - desk/stop (key: the session's signer~key) by staff: the session ended.
// - health/result (key: the submission's id) by staff, addressed to the
//   person's DID: { ct }, the HPKE-sealed submission as base64url, and nothing
//   else. Sealing happens in the page; no measurement reaches this code.
// Offices are judged where they are read: a record counts only when its
// signer holds the office now.
//
// Kept on this device only (ctx.data), as V0.2 kept them only on the staff's
// device: desk/note (a staff's own name for a person) and desk/recent (the
// codes read in the last 24 hours).

import { type AppContext, type Infer, type Item, local, newKey, notYet, type PAGE_SERVICES, record, s } from "@pol/app-kit";
import {
  type DeskBoard,
  type DeskCode,
  type DeskGate,
  type DeskLine,
  type DeskResult,
  type DeskSeen,
  type DeskSession,
  type DeskStaff,
  type DeskWho,
  type HealthDeskApi,
  NOTE_MAX,
  RECENT_MAX,
  RECENT_MS,
} from "@pol/app-kit/views/health-desk";
import { base64urlEncode, isKey, sha256, toHex, utf8 } from "@pol/zu";
import { codeOf, dayOf, decodeIdentity, markOf, uidOf } from "./code.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data">;

/** How long a test on a device runs before it ends by itself (pol's default; V0.2's backend set its own). */
export const DEVICE_MS = 2 * 3_600_000;
/**
 * The largest sealed submission, decoded. V0.2 allowed 8 MiB to its backend; a
 * record body here is kept by the city's host up to 1 MiB, and base64url
 * grows the bytes by a third.
 */
export const MAX_CT = 512 * 1024;

const PlaceBody = s.object({ kind: s.oneOf("device", "room"), name: s.text(80), self: s.optional(s.boolean()) });
const StaffBody = s.object({ who: s.text(2048), ok: s.boolean() });
const SessionBody = s.object({
  place: s.text(512),
  from: s.int(),
  until: s.int(),
  mark: s.text(64),
  code: s.optional(s.string(6)),
});
const StopBody = s.object({ session: s.text(1100) });
const ResultBody = s.object({ ct: s.text(Math.ceil((MAX_CT * 4) / 3)) });

export const Places = record("desk/place", PlaceBody);
export const StaffGrants = record("desk/staff", StaffBody);
export const Sessions = record("desk/session", SessionBody);
export const Stops = record("desk/stop", StopBody);
export const Results = record("health/result", ResultBody);

export const Notes = local("desk/note", s.object({ uid: s.text(64), text: s.text(NOTE_MAX) }));
const SeenValue = s.object({ uid: s.text(64), qr: s.text(200), at: s.int() });
export const Recent = local("desk/recent", s.object({ list: s.array(SeenValue, RECENT_MAX) }));
const RECENT_KEY = "recent";

type Place = Infer<typeof PlaceBody>;
type SessionItem = Item<Infer<typeof SessionBody>>;

interface Read {
  readonly city: string;
  readonly me: string | undefined;
  readonly coordinators: ReadonlySet<string>;
  /** Let in by a coordinator, not themselves coordinators. */
  readonly granted: readonly string[];
  readonly places: readonly { readonly id: string; readonly body: Place }[];
  readonly sessions: readonly SessionItem[];
  /** The sessions someone on staff ended. */
  readonly stopped: ReadonlySet<string>;
  readonly residents: readonly string[];
  readonly at: number;
}

const refOf = (item: { readonly by: string; readonly key: string }): string => `${item.by}~${item.key}`;
const noteKey = (uid: string): string => toHex(sha256(utf8(`health-desk-note\u0000${uid}`))).slice(0, 32);
const ok = <T>(body: T): DeskResult<T> => ({ ok: true, body });
const fail = (code: DeskCode): { readonly ok: false; readonly code: DeskCode } => ({ ok: false, code });
const EMPTY: Record<string, never> = {};

export function deskOf(ctx: Ctx): HealthDeskApi {
  const listeners = new Set<() => void>();
  let read: Read | undefined;
  let notes = new Map<string, string>();
  let seen: DeskSeen[] = [];
  let running: Promise<void> | undefined;
  let again = false;

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };

  /** The codes read lately that still hold: in the last 24 hours, and whose UID is what the code says. */
  const fresh = (list: readonly DeskSeen[]): DeskSeen[] => {
    const now = ctx.clock.now();
    return list
      .filter((x) => x.at <= now + 60_000 && now - x.at < RECENT_MS && decodeIdentity(x.qr)?.uid === x.uid)
      .slice()
      .sort((a, b) => b.at - a.at)
      .slice(0, RECENT_MAX);
  };

  const readOnce = async (): Promise<void> => {
    const view = await ctx.city.refresh();
    const to = view.did;
    const coordinators = new Set(view.holders.coordinator);
    const [places, grants, sessions, stops, kept, recent] = await Promise.all([
      Places.list(ctx.store, { to }),
      StaffGrants.list(ctx.store, { to }),
      Sessions.list(ctx.store, { to }),
      Stops.list(ctx.store, { to }),
      Notes.list(ctx.data),
      Recent.list(ctx.data),
    ]);
    // The latest word of anyone in office, for each person (lists come newest first).
    const said = new Map<string, boolean>();
    for (const g of grants) if (coordinators.has(g.by) && !said.has(g.body.who)) said.set(g.body.who, g.body.ok);
    const granted = [...said].filter(([who, yes]) => yes && !coordinators.has(who)).map(([who]) => who);
    const staff = new Set([...coordinators, ...granted]);
    const byId = new Map<string, Place>();
    for (const p of places) if (coordinators.has(p.by) && !byId.has(p.key)) byId.set(p.key, p.body);
    read = {
      city: to,
      me: view.me,
      coordinators,
      granted,
      places: [...byId].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, body]) => ({ id, body })),
      sessions: sessions.filter((x) => staff.has(x.by)),
      stopped: new Set(stops.filter((x) => staff.has(x.by)).map((x) => x.body.session)),
      residents: [...new Set([...view.residents, ...Object.values(view.holders).flat()])],
      at: ctx.clock.now(),
    };
    notes = new Map(kept.filter((n) => noteKey(n.value.uid) === n.key).map((n) => [n.value.uid, n.value.text]));
    seen = fresh(recent.find((r) => r.key === RECENT_KEY)?.value.list ?? []);
    say();
  };

  /** One reading at a time; a change that comes meanwhile is read once more after it. Resolves when all is read. */
  const load = (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await readOnce();
        } while (again);
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the view: read again.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "health-desk.desk");

  const staffNow = (r: Read): boolean => r.me !== undefined && (r.coordinators.has(r.me) || r.granted.includes(r.me));
  const isOpen = (x: SessionItem, now: number): boolean => x.body.until > now && !read?.stopped.has(refOf(x));

  /** Whose session this is, as far as this device can tell: a UID from a code read here, else a stand-in made of the mark. */
  const uidFor = (x: SessionItem, also: readonly { uid: string; pk: Uint8Array }[]): string => {
    for (const p of also) if (markOf(x.key, p.uid, p.pk) === x.body.mark) return p.uid;
    return x.body.mark;
  };

  const known = (): { uid: string; pk: Uint8Array }[] =>
    seen.flatMap((x) => {
      const id = decodeIdentity(x.qr);
      return id ? [id] : [];
    });

  const sessionOf = (x: SessionItem, uid: string, kind: Place["kind"]): DeskSession => ({
    session: refOf(x),
    ...(kind === "device" ? { device: x.body.place } : { room: x.body.place }),
    uid,
    from: x.body.from,
    until: x.body.until,
    ...(x.body.code === undefined ? {} : { code: x.body.code }),
    pending: x.pending,
  });

  const board = (): DeskBoard | null => {
    if (!read) return null;
    const r = read;
    const now = ctx.clock.now();
    const people = known();
    const line = (p: Read["places"][number]): DeskLine => {
      const open = r.sessions.find((x) => x.body.place === p.id && isOpen(x, now));
      return {
        id: p.id,
        name: p.body.name,
        ...(open ? { open: sessionOf(open, uidFor(open, people), p.body.kind) } : {}),
        ...(p.body.self === undefined ? {} : { self: p.body.self }),
      };
    };
    return {
      devices: r.places.filter((p) => p.body.kind === "device").map(line),
      rooms: r.places.filter((p) => p.body.kind === "room").map(line),
      // Results a device made and no one claimed come from the city's lab service, which is not here yet.
      pending: [],
    };
  };

  /** The DID behind a UID, among the people of the city. */
  const didOf = (r: Read, uid: string): string | undefined => r.residents.find((did) => uidOf(did) === uid);

  /** Reads, and answers `auth` unless the person is on staff now: the office is judged in the operation. */
  const asStaff = async (): Promise<Read | undefined> => {
    await load();
    return read && staffNow(read) ? read : undefined;
  };

  const kindOf = (r: Read, id: string): Place["kind"] | undefined => r.places.find((p) => p.id === id)?.body.kind;

  const writeSession = async (
    r: Read,
    salt: string,
    place: string,
    from: number,
    until: number,
    uid: string,
    pk: Uint8Array,
    code?: string,
  ) => {
    const key = newKey(ctx.clock.now(), `${salt} ${place} ${from} ${uid}`);
    await Sessions.put(ctx.store, {
      key,
      to: r.city,
      body: { place, from, until, mark: markOf(key, uid, pk), ...(code === undefined ? {} : { code }) },
    });
    return key;
  };

  const staffList = (r: Read): DeskStaff => ({ admins: [...r.coordinators], staff: [...r.granted] });

  const grant = async (who: string, yes: boolean): Promise<DeskResult<DeskStaff>> => {
    const r = await asStaff();
    if (!r || r.me === undefined || !r.coordinators.has(r.me)) return fail("auth");
    if (!who.startsWith("did:") || !isKey(who) || who === r.me) return fail("bad");
    await StaffGrants.put(ctx.store, { key: who, to: r.city, body: { who, ok: yes } });
    await load();
    return read ? ok(staffList(read)) : fail("server");
  };

  const writeSeen = async (list: DeskSeen[]): Promise<void> => {
    const keep = list
      .slice()
      .sort((a, b) => b.at - a.at)
      .slice(0, RECENT_MAX);
    if (keep.length === 0) await ctx.data.remove(Recent.type, RECENT_KEY);
    else await Recent.put(ctx.data, RECENT_KEY, { list: keep.map((x) => ({ uid: x.uid, qr: x.qr, at: x.at })) });
    seen = keep;
    say();
  };

  reload();

  return {
    get me() {
      return ctx.city.now().me;
    },
    gate(): DeskGate {
      if (!read) return { k: "loading" };
      if (!staffNow(read)) return { k: "noaccess" };
      return { k: "ready", admin: read.me !== undefined && read.coordinators.has(read.me) };
    },
    board,
    boardAt: () => read?.at ?? 0,
    maxCt: MAX_CT,
    load: reload,
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    async who(qr) {
      const r = await asStaff();
      if (!r) return fail("auth");
      const id = decodeIdentity(qr);
      if (!id) return fail("bad");
      if (didOf(r, id.uid) === undefined) return fail("unknown");
      const now = ctx.clock.now();
      const zone = ctx.clock.zone();
      const theirs = r.sessions.filter((x) => markOf(x.key, id.uid, id.pk) === x.body.mark);
      const history = new Map<string, { device: string; day: string }>();
      for (const x of theirs) {
        if (kindOf(r, x.body.place) !== "device") continue;
        const day = dayOf(x.body.from, zone).name;
        history.set(`${x.body.place} ${day}`, { device: x.body.place, day });
      }
      const open = theirs.flatMap((x) => {
        const kind = kindOf(r, x.body.place);
        return kind && isOpen(x, now) ? [sessionOf(x, id.uid, kind)] : [];
      });
      return ok<DeskWho>({ uid: id.uid, history: [...history.values()], open });
    },

    async start(qr, target) {
      const r = await asStaff();
      if (!r) return fail("auth");
      const id = decodeIdentity(qr);
      if (!id) return fail("bad");
      if (didOf(r, id.uid) === undefined) return fail("unknown");
      const place = "device" in target ? target.device : target.room;
      const kind = kindOf(r, place);
      if (kind !== ("device" in target ? "device" : "room")) return fail("bad");
      const now = ctx.clock.now();
      const open = r.sessions.find((x) => x.body.place === place && isOpen(x, now));
      // The same person in the same place again (a retry after the network failed): the session they have.
      if (open) return open.body.mark === markOf(open.key, id.uid, id.pk) ? ok(sessionOf(open, id.uid, kind)) : fail("busy");
      let until: number;
      let code: string | undefined;
      if ("device" in target) {
        until = now + DEVICE_MS;
        const day = dayOf(now, ctx.clock.zone());
        // The day's serials go up from the highest given today; a session moved to a new code keeps its own.
        const today = r.sessions.filter((x) => x.body.code !== undefined && x.body.from >= day.from && x.body.from < day.from + 86_400_000);
        const serial = Math.max(0, ...today.map((x) => Number(x.body.code?.slice(2, 5)))) + 1;
        if (serial > 999) return fail("busy");
        code = codeOf(day.date, serial);
      } else {
        until = target.until;
        if (!Number.isSafeInteger(until) || until <= now) return fail("bad");
      }
      const key = await writeSession(r, "start", place, now, until, id.uid, id.pk, code);
      await load();
      const made = read?.sessions.find((x) => x.by === r.me && x.key === key);
      return made ? ok(sessionOf(made, id.uid, kind)) : fail("server");
    },

    async stop(session) {
      const r = await asStaff();
      if (!r) return fail("auth");
      const x = r.sessions.find((y) => refOf(y) === session);
      if (!x || !isOpen(x, ctx.clock.now()) || !isKey(session)) return fail("gone");
      await Stops.put(ctx.store, { key: session, to: r.city, body: { session } });
      await load();
      return ok(EMPTY);
    },

    async submit(sub) {
      const r = await asStaff();
      if (!r) return fail("auth");
      const id = decodeIdentity(sub.qr);
      if (!id) return fail("bad");
      const did = didOf(r, id.uid);
      if (did === undefined) return fail("unknown");
      if (kindOf(r, sub.device) !== "device" || !isKey(sub.id)) return fail("bad");
      if (!ArrayBuffer.isView(sub.ct) || sub.ct.length <= 48) return fail("bad");
      if (sub.ct.length > MAX_CT) return fail("toobig");
      // The record holds the sealed bytes and nothing else; it is addressed to the person, not the city.
      await Results.put(ctx.store, { key: sub.id, to: did, body: { ct: base64urlEncode(sub.ct) } });
      return ok(EMPTY);
    },

    async claim() {
      throw notYet("results from the test room's devices wait on the city's lab service");
    },

    async reissue(qr) {
      const r = await asStaff();
      if (!r) return fail("auth");
      const id = decodeIdentity(qr);
      if (!id) return fail("bad");
      if (didOf(r, id.uid) === undefined) return fail("unknown");
      // The open sessions under a code of this person read here before move to the new code.
      const now = ctx.clock.now();
      const before = known().filter((p) => p.uid === id.uid);
      for (const x of r.sessions) {
        if (!isOpen(x, now) || !before.some((p) => markOf(x.key, p.uid, p.pk) === x.body.mark)) continue;
        await writeSession(r, `moved ${refOf(x)}`, x.body.place, x.body.from, x.body.until, id.uid, id.pk, x.body.code);
        await Stops.put(ctx.store, { key: refOf(x), to: r.city, body: { session: refOf(x) } });
      }
      await load();
      return ok(EMPTY);
    },

    async staff() {
      const r = await asStaff();
      return r ? ok(staffList(r)) : fail("auth");
    },
    staffAdd: (who) => grant(who, true),
    staffRemove: (who) => grant(who, false),

    note: (uid) => notes.get(uid) ?? "",
    async setNote(uid, text) {
      const clean = [...text.trim()].slice(0, NOTE_MAX).join("");
      const key = noteKey(uid);
      if (clean === "") {
        await ctx.data.remove(Notes.type, key);
        notes.delete(uid);
      } else {
        await Notes.put(ctx.data, key, { uid, text: clean });
        notes.set(uid, clean);
      }
      say();
    },
    recent: () => fresh(seen),
    async addRecent(qr) {
      const id = decodeIdentity(qr);
      if (!id) return;
      await writeSeen([{ uid: id.uid, qr, at: ctx.clock.now() }, ...fresh(seen).filter((x) => x.uid !== id.uid)]);
    },
    async dropRecent(uid) {
      await writeSeen(fresh(seen).filter((x) => x.uid !== uid));
    },
  };
}
