import {
  type AppContext,
  assignable,
  type CityView,
  deriveKept,
  handlesOf,
  localReady,
  type PAGE_SERVICES,
  refusal,
  SEAT_ASSIGN_TYPE,
  SEAT_WITHDRAW_TYPE,
  type Seat,
  type Seats,
  SITE_NAME,
  seatInviteKey,
  seatLock,
  seatOffice,
  seatPathOf,
  seatState,
  seatsOf,
} from "@pol/app-kit";
import { fromHex, INVITE_TYPE, recordCid, sha256, toHex } from "@pol/zu";
import type { WhoBoard, WhoModel, WhoOld, WhoResident, WhoRole, WhoSeat } from "./model.ts";
import { type WhoHeld, whoUnit } from "./units.ts";

export type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data" | "random">;

/** Where this device keeps the secret of each reserved visa it issued, by the visa's invitation CID. */
export const SECRET_TYPE = "who/seat";
/** Where 大使馆 kept the secrets of the reserved visas it issued before who did, keyed by the visa's invitation key. */
export const EMBASSY_SECRET_TYPE = "embassy/invite";
/** What a reserved visa writes and removes: its garden's records. */
export const SEAT_SITE_TYPES = ["site/card", "site/page", "site/index"] as const;

const EMPTY: WhoBoard = { loaded: false, cityReady: false, can: false, closed: 0, me: "", residents: [], seats: [], old: [] };
const ROLES: readonly WhoRole[] = ["coordinator", "curator", "inviter"];
const V02 = /^did:v02:[0-9a-f]{64}$/;

function seatOf(s: Seat, now: number, pending: ReadonlySet<string>): WhoSeat {
  const claim = s.claim ? { by: s.claim.by, at: s.claim.at, ...(s.claim.assigned ? { assigned: s.claim.assigned } : {}) } : undefined;
  return {
    cid: s.cid,
    name: s.name,
    by: s.by,
    at: s.at,
    until: s.until,
    state: seatState(s, now),
    ...(claim ? { claim } : {}),
    pending: pending.has(s.cid),
  };
}

/** The board and the actions of who, read from the records on this device. */
export function whoOf(ctx: Ctx): WhoModel {
  const city = ctx.city.now().did;
  const slice = ctx.projections.register(whoUnit(city));
  void ctx.city.refresh().catch(() => undefined);

  const seatsNow = (from: WhoHeld, view: CityView): Seats => seatsOf(from.held, city, seatOffice(view));

  const board = deriveKept(EMPTY, [slice, slice.status, ctx.city.source], (prev, from, status, view): WhoBoard => {
    if (!status.ready) return prev;
    const now = ctx.clock.now();
    const seats = seatsNow(from, view);
    const handles = handlesOf(from.held, city, seats);
    const pending = new Set(from.held.filter((r) => r.pending && r.header.type === INVITE_TYPE).map((r) => r.cid.toString()));
    const residents = view.residents.map((did): WhoResident => {
      const since = from.admitted.get(did);
      return {
        did,
        roles: ROLES.filter((r) => view.holders[r].includes(did)),
        ...(since === undefined ? {} : { since }),
        handle: handles.get(did) ?? "",
      };
    });
    const old: WhoOld[] = [...handles]
      .filter(([did]) => V02.test(did))
      .map(([did, handle]) => ({ did, handle }))
      .sort((a, b) => a.handle.localeCompare(b.handle));
    return {
      loaded: true,
      cityReady: view.loaded,
      can: view.me !== undefined && view.holders.coordinator.includes(view.me),
      closed: view.closed ?? 0,
      me: view.me ?? "",
      residents,
      seats: seats.list.map((s) => seatOf(s, now, pending)).reverse(),
      old,
    };
  });

  const coordinator = (): string => {
    const view = ctx.city.source.getSnapshot();
    const who = view.me ?? "";
    if (!view.holders.coordinator.includes(who)) throw refusal("Only coordinators can manage reserved visas.");
    return view.did;
  };

  const openSeat = async (cid: string): Promise<Seat> => {
    const from = await localReady(slice);
    const seat = seatsNow(from, ctx.city.source.getSnapshot()).seat(cid);
    if (!seat || seatState(seat, ctx.clock.now()) !== "open") throw refusal("This reserved visa is no longer open.");
    return seat;
  };

  return {
    sources: { board },
    async issue(name, until) {
      const to = coordinator();
      const handle = name.trim().toLowerCase();
      if (!SITE_NAME.test(handle)) throw refusal("A name is 2 to 32 lowercase letters, numbers or hyphens.");
      const now = ctx.clock.now();
      if (!Number.isSafeInteger(until) || until <= now) throw refusal("Choose how long the visa is valid.");
      const from = await localReady(slice);
      const held = seatsNow(from, ctx.city.source.getSnapshot()).list.some((s) => s.name === handle && seatState(s, now) === "open");
      if (held) throw refusal("This name is already reserved.");
      const secret = ctx.random.bytes(32);
      const header = await ctx.store.write({
        type: INVITE_TYPE,
        key: seatInviteKey(handle),
        to,
        body: { hash: sha256(secret), seat: seatLock(secret), until },
        confirmed: true,
      });
      const kept = await ctx.store.query({ type: INVITE_TYPE, by: header.by, to, key: header.key });
      const cid = (kept.find((r) => r.header.at === header.at)?.cid ?? recordCid(header)).toString();
      await ctx.data.write(SECRET_TYPE, cid, { secret: toHex(secret) });
      return { cid, code: `${cid}.${toHex(secret)}` };
    },
    async codeOf(cid) {
      const own = (await ctx.data.read(SECRET_TYPE)).find((item) => item.key === cid)?.value.secret;
      const kept = own ?? (await ctx.data.read(EMBASSY_SECRET_TYPE)).find((item) => item.value.cid === cid)?.value.secret;
      if (typeof kept !== "string" || !/^[0-9a-f]{64}$/.test(kept)) return undefined;
      return `${cid}.${toHex(fromHex(kept))}`;
    },
    async assign(cid, did) {
      const to = coordinator();
      const person = did.trim();
      if (!assignable(person)) throw refusal("This is not someone's identity.");
      await openSeat(cid);
      await ctx.store.write({ type: SEAT_ASSIGN_TYPE, key: cid, to, body: { did: person }, confirmed: true });
    },
    async withdraw(cid) {
      const to = coordinator();
      const seat = await openSeat(cid);
      await ctx.store.write({ type: SEAT_WITHDRAW_TYPE, key: cid, to, body: {}, confirmed: true });
      const me = ctx.city.source.getSnapshot().me;
      if (me === undefined) return;
      for (const type of SEAT_SITE_TYPES) {
        for (const r of await ctx.store.query({ type, by: me, to })) {
          if (r.header.body !== null && seatPathOf(r.header.key)?.seat === cid) await ctx.store.remove({ type, key: r.header.key, to });
        }
      }
      if (seat.by === me) await ctx.store.remove({ type: INVITE_TYPE, key: seatInviteKey(seat.name), to });
      await ctx.data.remove(SECRET_TYPE, cid);
    },
  };
}
