import {
  type AppContext,
  assignable,
  type CityView,
  cell,
  deriveKept,
  GARDEN_REVOKE_TYPE,
  handlesOf,
  isSeatDid,
  LINK_TYPE,
  localReady,
  newInviteSecret,
  type PAGE_SERVICES,
  refusal,
  revokedAtOf,
  SEAT_ASSIGN_TYPE,
  SEAT_WITHDRAW_TYPE,
  type Seat,
  type Seats,
  SITE_NAME,
  seatDid,
  seatInviteKey,
  seatLinkKey,
  seatLock,
  seatOffice,
  seatPathOf,
  seatState,
  seatsOf,
} from "@pol/app-kit";
import { QUOTA_GRANT_TYPE } from "@pol/contract/svc/quota";
import { fromHex, INVITE_TYPE, recordCid, sha256, toHex } from "@pol/zu";
import { whoCommands } from "./commands.ts";
import type { WhoBoard, WhoGuest, WhoModel, WhoOld, WhoResident, WhoRole, WhoSeat, WhoSpace } from "./model.ts";
import { type WhoHeld, whoUnit } from "./units.ts";

export const QUOTA_SERVICE = "svc.quota";

export type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data" | "random", typeof QUOTA_SERVICE | "garden">;

export const SECRET_TYPE = "who/seat";
export const EMBASSY_SECRET_TYPE = "embassy/invite";
export const SEAT_SITE_TYPES = ["site/card", "site/page", "site/index"] as const;

const EMPTY: WhoBoard = { loaded: false, cityReady: false, can: false, closed: 0, me: "", residents: [], guests: [], seats: [], old: [] };
const ROLES: readonly WhoRole[] = ["coordinator", "curator", "inviter"];
const V02 = /^did:v02:[0-9a-f]{64}$/;
const TALK_GRANT_TYPE = "talk/grant";

interface QuotaVisitor {
  readonly did: string;
  readonly full: readonly string[];
  readonly grants: number;
  readonly monthMicros: number;
}

function seatOf(s: Seat, now: number, pending: ReadonlySet<string>, holders: CityView["holders"]): WhoSeat {
  const state = seatState(s, now);
  const claim = s.claim ? { by: s.claim.by, at: s.claim.at, ...(s.claim.assigned ? { assigned: s.claim.assigned } : {}) } : undefined;
  const standIn = seatDid(s.cid);
  const roles = state === "open" ? ROLES.filter((r) => holders[r].includes(standIn)) : [];
  return {
    cid: s.cid,
    name: s.name,
    by: s.by,
    at: s.at,
    until: s.until,
    state,
    ...(roles.length > 0 ? { roles } : {}),
    ...(claim ? { claim } : {}),
    pending: pending.has(s.cid),
  };
}

export function whoOf(ctx: Ctx): WhoModel {
  const city = ctx.city.now().did;
  const slice = ctx.projections.register(whoUnit(city));
  void ctx.city.refresh().catch(() => undefined);

  const quotaVisitors = cell<readonly QuotaVisitor[]>([]);
  let quotaLoadedFor = "";
  const loadQuota = (): void => {
    const view = ctx.city.source.getSnapshot();
    const bridge = ctx[QUOTA_SERVICE];
    const me = view.me ?? "";
    const isCoord = view.loaded && me !== "" && view.holders.coordinator.includes(me);
    if (!isCoord || !bridge) return;
    const key = `${view.did}:${me}`;
    if (quotaLoadedFor === key) return;
    quotaLoadedFor = key;
    void bridge
      .call("people", {})
      .then((res) => {
        const rows = res.people
          .filter((p) => !p.resident && assignable(p.did) && p.did !== city)
          .map(
            (p): QuotaVisitor => ({
              did: p.did,
              full: p.full,
              grants: Number(p.grants),
              monthMicros: Number(p.monthMicros),
            }),
          );
        quotaVisitors.set(rows);
      })
      .catch(() => undefined);
  };
  ctx.effect(() => ctx.city.source.subscribe(loadQuota), "who.quota");
  loadQuota();

  const seatsNow = (from: WhoHeld, view: CityView): Seats => seatsOf(from.held, city, seatOffice(view));

  const board = deriveKept(
    EMPTY,
    [slice, slice.status, ctx.city.source, quotaVisitors],
    (prev, from, status, view, qVisitors): WhoBoard => {
      if (!status.ready) return prev;
      const now = ctx.clock.now();
      const office = seatOffice(view);
      const seats = seatsNow(from, view);
      const handles = handlesOf(from.held, city, seats, office);
      const revoked = revokedAtOf(from.held, city, office);
      const residentSet = new Set(view.residents);
      const pending = new Set(from.held.filter((r) => r.pending && r.header.type === INVITE_TYPE).map((r) => r.cid.toString()));
      const residents = view.residents
        .filter((did) => !isSeatDid(did))
        .map((did): WhoResident => {
          const since = from.admitted.get(did);
          return {
            did,
            roles: ROLES.filter((r) => view.holders[r].includes(did)),
            ...(since === undefined ? {} : { since }),
            handle: handles.get(did) ?? "",
          };
        });

      interface BuildingGuest {
        garden: boolean;
        services: Set<string>;
        full: readonly string[];
        monthMicros: number;
        at?: number;
      }
      const guestMap = new Map<string, BuildingGuest>();
      const touchGuest = (did: string, at?: number): BuildingGuest => {
        const had = guestMap.get(did);
        if (had) {
          if (at !== undefined && (had.at === undefined || at > had.at)) had.at = at;
          return had;
        }
        const made: BuildingGuest = { garden: false, services: new Set(), full: [], monthMicros: 0, ...(at === undefined ? {} : { at }) };
        guestMap.set(did, made);
        return made;
      };

      for (const r of from.held) {
        const { type, by, key, to } = r.header;
        if (to !== city || r.header.body === null) continue;
        const at = Number(r.header.at);
        if (type === "garden/name" || (type === "site/card" && key === "card") || (type === "site/index" && key === "site")) {
          if (!assignable(by) || by === city || residentSet.has(by)) continue;
          const rev = revoked.get(by);
          if (rev !== undefined && at <= rev) continue;
          const g = touchGuest(by, at);
          g.services.add("garden");
          g.services.add("storage");
          if (type === "garden/name" || (type === "site/index" && r.body?.off !== true)) g.garden = true;
        } else if (type === QUOTA_GRANT_TYPE || type === TALK_GRANT_TYPE) {
          const target = r.body?.to;
          if (typeof target !== "string" || !assignable(target) || target === city || residentSet.has(target)) continue;
          const g = touchGuest(target, at);
          const svc = type === TALK_GRANT_TYPE ? "zutalk" : typeof r.body?.service === "string" ? r.body.service : "quota";
          g.services.add(svc);
        }
      }

      for (const qv of qVisitors) {
        if (residentSet.has(qv.did) || !assignable(qv.did) || qv.did === city) continue;
        const g = touchGuest(qv.did);
        g.full = qv.full;
        g.monthMicros = qv.monthMicros;
        for (const meterKey of qv.full) {
          const svc = meterKey.split(".")[0];
          if (svc) g.services.add(svc);
        }
        if (qv.monthMicros > 0 || qv.grants > 0) g.services.add("services");
        if (g.services.size === 0) g.services.add("storage");
      }

      const guests: WhoGuest[] = [...guestMap.entries()]
        .map(
          ([did, g]): WhoGuest => ({
            did,
            handle: handles.get(did) ?? "",
            garden: g.garden,
            services: [...g.services].sort(),
            full: g.full,
            monthMicros: g.monthMicros,
            ...(g.at === undefined ? {} : { at: g.at }),
          }),
        )
        .sort(
          (a, b) =>
            Number(b.garden) - Number(a.garden) || b.monthMicros - a.monthMicros || (a.handle || a.did).localeCompare(b.handle || b.did),
        );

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
        guests,
        seats: seats.list.map((s) => seatOf(s, now, pending, view.holders)).reverse(),
        old,
      };
    },
  );

  const EMPTY_NAMES: ReadonlyMap<string, string> = new Map();
  const names = deriveKept(EMPTY_NAMES, [slice, slice.status, ctx.city.source], (prev, from, status, view): ReadonlyMap<string, string> => {
    if (!status.ready) return prev;
    const office = seatOffice(view);
    const revoked = revokedAtOf(from.held, city, office);
    const residentSet = new Set(view.residents);
    const out = new Map<string, string>();
    for (const r of from.held) {
      if (r.header.to !== city || r.header.type !== "site/card" || r.header.key !== "card" || r.header.body === null) continue;
      if (!residentSet.has(r.header.by)) {
        const rev = revoked.get(r.header.by);
        if (rev !== undefined && Number(r.header.at) <= rev) continue;
      }
      const rawName = r.body?.name;
      if (typeof rawName === "string" && rawName.trim() !== "") {
        out.set(r.header.by, rawName.trim());
      }
    }
    if (out.size === prev.size) {
      let same = true;
      for (const [k, v] of out) {
        if (prev.get(k) !== v) {
          same = false;
          break;
        }
      }
      if (same) return prev;
    }
    return out;
  });

  const spaces = cell<ReadonlyMap<string, WhoSpace>>(new Map());
  const askedSpaces = new Set<string>();
  const waitingSpaces: string[] = [];
  let runningSpaces = 0;
  let spacesDisposed = false;
  const nextSpace = (): void => {
    const garden = ctx.garden;
    while (!spacesDisposed && garden && runningSpaces < 4 && waitingSpaces.length > 0) {
      const did = waitingSpaces.shift() as string;
      runningSpaces += 1;
      garden
        .of(did)
        .then(
          ({ used, quota }) => {
            if (!spacesDisposed) spaces.set(new Map([...spaces.getSnapshot(), [did, { used, quota }]]));
          },
          () => undefined,
        )
        .finally(() => {
          runningSpaces -= 1;
          nextSpace();
        });
    }
  };
  const askSpaces = (): void => {
    if (spacesDisposed) return;
    const b = board.getSnapshot();
    for (const did of [...b.residents.map((r) => r.did), ...b.guests.map((g) => g.did), ...b.old.map((o) => o.did)]) {
      if (askedSpaces.has(did)) continue;
      askedSpaces.add(did);
      waitingSpaces.push(did);
    }
    nextSpace();
  };
  ctx.effect(() => {
    const off = board.subscribe(askSpaces);
    askSpaces();
    return () => {
      spacesDisposed = true;
      off();
    };
  }, "who.spaces");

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

  const SECRET_HEX = /^(?:[0-9a-f]{32}|[0-9a-f]{64})$/;

  const savedCode = async (cid: string): Promise<string | undefined> => {
    const own = (await ctx.data.read(SECRET_TYPE)).find((item) => item.key === cid)?.value;
    if (typeof own?.secret === "string" && SECRET_HEX.test(own.secret)) {
      const linkCid = typeof own.cid === "string" && own.cid !== "" ? own.cid : cid;
      return `${linkCid}.${toHex(fromHex(own.secret))}`;
    }
    const linkKey = seatLinkKey(cid);
    const fromEmbassy = (await ctx.data.read(EMBASSY_SECRET_TYPE)).find((item) => item.value.cid === cid || item.key === linkKey)?.value;
    if (typeof fromEmbassy?.secret === "string" && SECRET_HEX.test(fromEmbassy.secret)) {
      const linkCid = typeof fromEmbassy.cid === "string" && fromEmbassy.cid !== "" ? fromEmbassy.cid : cid;
      return `${linkCid}.${toHex(fromHex(fromEmbassy.secret))}`;
    }
    return undefined;
  };

  const issue = async (name: string, until: number): Promise<{ readonly cid: string; readonly code: string }> => {
    const to = coordinator();
    const handle = name.trim().toLowerCase();
    if (!SITE_NAME.test(handle)) throw refusal("A name is 2 to 32 lowercase letters, numbers or hyphens.");
    const now = ctx.clock.now();
    if (!Number.isSafeInteger(until) || until <= now) throw refusal("Choose how long the visa is valid.");
    const from = await localReady(slice);
    const held = seatsNow(from, ctx.city.source.getSnapshot()).list.some((s) => s.name === handle && seatState(s, now) === "open");
    if (held) throw refusal("This name is already reserved.");
    const secret = newInviteSecret((n) => ctx.random.bytes(n));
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
  };

  const linkOf = async (cid: string): Promise<string> => {
    const existing = await savedCode(cid);
    if (existing !== undefined) return existing;
    const to = coordinator();
    const seat = await openSeat(cid);
    const secret = newInviteSecret((n) => ctx.random.bytes(n));
    const key = seatLinkKey(seat.cid);
    const header = await ctx.store.write({
      type: INVITE_TYPE,
      key,
      to,
      body: { hash: sha256(secret), seat: seatLock(secret), for: seat.cid, until: seat.until },
      confirmed: true,
    });
    const kept = await ctx.store.query({ type: INVITE_TYPE, by: header.by, to, key });
    const linkCid = (kept.find((r) => r.header.at === header.at)?.cid ?? recordCid(header)).toString();
    const hex = toHex(secret);
    await ctx.data.write(SECRET_TYPE, seat.cid, { cid: linkCid, secret: hex });
    return `${linkCid}.${hex}`;
  };

  const assign = async (cid: string, did: string): Promise<void> => {
    const to = coordinator();
    const person = did.trim();
    if (!assignable(person)) throw refusal("This is not someone's identity.");
    await openSeat(cid);
    await ctx.store.write({ type: SEAT_ASSIGN_TYPE, key: cid, to, body: { did: person }, confirmed: true });
  };

  const withdraw = async (cid: string): Promise<void> => {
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
    const ownLinks = await ctx.store.query({ type: INVITE_TYPE, by: me, to, key: seatLinkKey(cid) });
    if (ownLinks.some((r) => r.header.body !== null)) await ctx.store.remove({ type: INVITE_TYPE, key: seatLinkKey(cid), to });
    await ctx.data.remove(SECRET_TYPE, cid);
  };

  const revokeGarden = async (did: string, reason?: string): Promise<void> => {
    const to = coordinator();
    const target = did.trim();
    if (!assignable(target) && !V02.test(target)) throw refusal("This is not someone's identity.");
    if (ctx.city.source.getSnapshot().residents.includes(target))
      throw refusal("Residents cannot be revoked here; remove them from the city in Embassy.");
    if (V02.test(target)) {
      const oldId = target.slice("did:v02:".length);
      const from = await localReady(slice);
      const claimed = from.held.some(
        (r) => r.header.type === LINK_TYPE && r.header.by === to && r.header.key === oldId && r.header.body !== null,
      );
      if (claimed) throw refusal("This person has already claimed their identity.");
    }
    const trimmed = (reason ?? "").trim().slice(0, 160);
    await ctx.store.write({
      type: GARDEN_REVOKE_TYPE,
      key: target,
      to,
      body: trimmed === "" ? {} : { reason: trimmed },
      confirmed: true,
    });
  };

  const commands = whoCommands({
    async readBoard(): Promise<WhoBoard> {
      await localReady(slice);
      return board.getSnapshot();
    },
    readNames: () => names.getSnapshot(),
    readSpaces: () => spaces.getSnapshot(),
    now: () => ctx.clock.now(),
    issue,
    codeOf: savedCode,
    linkOf,
    assign,
    withdraw,
    revokeGarden,
  });

  return {
    sources: { board, names, spaces },
    commands,
  };
}
