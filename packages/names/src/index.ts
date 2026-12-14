import {
  type CardAvatar,
  Cards,
  isReading,
  isSeatDid,
  isStandIn,
  LINK_TYPE,
  Names,
  NO_LINKS,
  NO_SEATS,
  oldIdOf,
  parseHeld,
  retractPath,
  revokedAtOf,
  type SeatOffice,
  type Seats,
  sameData,
  seatDid,
  seatsOf,
  standIn,
  type V02Links,
  v02FromHeld,
} from "@pol/app-kit";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, type ProjectionSource, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import type { CityService, ProjectionService, RecordClient } from "@pol/device";
import {
  cityState,
  type GovernanceRecord,
  heldAt,
  INVITE_TYPE,
  type Invitation,
  officeTerms,
  orderChain,
  parseInvitation,
  parseRoleBody,
  ROLE_TYPE,
  SEAT_STEP_TYPES,
  type SeatStep,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    names: NameService;
  }
  interface Events {
    "names/changed"(did: string): void;
  }
}

interface Spaces {
  of(did: string): Promise<{ readonly name: string | null }>;
}

export interface Cardbook {
  readonly own: ReadonlyMap<string, string>;
  readonly old: ReadonlyMap<string, string>;
  readonly avatars: ReadonlyMap<string, CardAvatar>;
  readonly signed: ReadonlySet<string>;
  readonly handles: ReadonlyMap<string, string>;
  readonly byHandle: ReadonlyMap<string, string>;
  readonly links: V02Links;
  readonly seats: Seats;
}
const NO_CARDS: Cardbook = {
  own: new Map(),
  old: new Map(),
  avatars: new Map(),
  signed: new Set(),
  handles: new Map(),
  byHandle: new Map(),
  links: NO_LINKS,
  seats: NO_SEATS,
};

const NAMED_BY = ["site/card", LINK_TYPE, "garden/name", ROLE_TYPE, INVITE_TYPE, ...SEAT_STEP_TYPES];
const SEAT_STEP_SET: ReadonlySet<string> = new Set(SEAT_STEP_TYPES);

function resolveBookDid(book: Cardbook, did: string): string {
  return book.links.did(book.seats.did(book.links.did(did)));
}

function foldCardbook(held: readonly HeldRecord[], city: string): Cardbook {
  const governance: GovernanceRecord[] = [];
  const invitations: Invitation[] = [];
  const seatSteps: SeatStep[] = [];
  for (const r of held) {
    if (r.header.to !== city) continue;
    if (r.header.type === ROLE_TYPE) {
      governance.push({ cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) });
    } else if (r.header.type === INVITE_TYPE) {
      const inv = parseInvitation(r.cid, r.header, r.body);
      if (inv) invitations.push(inv);
    } else if (SEAT_STEP_SET.has(r.header.type)) {
      seatSteps.push({ cid: r.cid, header: r.header, body: r.body });
    }
  }
  const { chain } = orderChain(governance);
  const state = cityState(city, chain, invitations, seatSteps);
  const terms = officeTerms(city, chain, invitations, seatSteps);
  const office: SeatOffice = (did, at) => heldAt(terms, did, "coordinator", at) || did === city;
  const seats = seatsOf(held, city, office);

  const real = seats
    .with(parseHeld(held, Cards, city))
    .filter((c) => c.key === "card")
    .sort((a, b) => Number(isSeatDid(a.by)) - Number(isSeatDid(b.by)) || b.at - a.at || compareCid(b.cid, a.cid));
  const v02 = v02FromHeld(held, city);
  const own = new Map<string, string>();
  const avatars = new Map<string, CardAvatar>();
  const signed = new Set<string>();
  const chosen = new Set<string>();
  for (const c of real) {
    if (isReading(c, city)) continue;
    const target = seats.did(c.by);
    if (!isSeatDid(c.by)) signed.add(target);
    if (chosen.has(target)) continue;
    chosen.add(target);
    if (c.body.name.trim() !== "") own.set(target, c.body.name.trim());
    if (c.body.avatar) avatars.set(target, c.body.avatar);
  }
  const old = new Map<string, string>();
  for (const c of v02.of(Cards).sort((a, b) => b.at - a.at)) {
    if (!old.has(c.by) && c.body.name.trim() !== "") old.set(c.by, c.body.name.trim());
    const linked = v02.links.did(c.by);
    if (!signed.has(linked) && !avatars.has(linked) && c.body.avatar) {
      avatars.set(linked, c.body.avatar);
      if (linked !== c.by) avatars.set(c.by, c.body.avatar);
    }
  }
  const revoked = revokedAtOf(held, city, office);
  const gardenNames = v02.with(Names, parseHeld(held, Names, city)).sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
  const left = state.left;
  const taken = new Map<string, string>();
  const handles = new Map<string, string>();
  for (const n of gardenNames) {
    const key = n.key.trim().toLowerCase();
    if (key === "") continue;
    const holder = seats.did(v02.links.did(n.by));
    const rev = Math.max(revoked.get(holder) ?? -1, revoked.get(n.by) ?? -1);
    if (rev >= 0 && n.at <= rev) continue;
    if (n.at <= (left.get(holder)?.at ?? Number.NEGATIVE_INFINITY)) continue;
    const prev = taken.get(key);
    if (prev !== undefined && prev !== holder) continue;
    const before = handles.get(holder);
    if (before !== undefined && before !== key) taken.delete(before);
    taken.set(key, holder);
    handles.set(holder, key);
  }
  for (const seat of seats.list) {
    if (seat.released) continue;
    const key = seat.name.trim().toLowerCase();
    if (key === "") continue;
    const holder = seats.did(v02.links.did(seatDid(seat.cid)));
    const effectiveAt = seat.claim ? seat.claim.at : seat.at;
    if (effectiveAt <= (left.get(holder)?.at ?? Number.NEGATIVE_INFINITY)) continue;
    if (handles.has(holder) || taken.has(key)) continue;
    taken.set(key, holder);
    handles.set(holder, key);
  }
  return { own, old, avatars, signed, handles, byHandle: taken, links: v02.links, seats };
}

export function namesUnit(city: string): Unit<Paths<HeldRecord>, Cardbook> {
  return {
    key: "names.cards",
    reads: NAMED_BY.map((type) => ({ type })),
    version: 4,
    localOnly: true,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (!NAMED_BY.includes(record.header.type)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract(state, path, draft) {
      return retractPath(state, path, draft);
    },

    view(state): Cardbook {
      if (city === "") return NO_CARDS;
      const held = entriesOf(state)
        .map((e) => e.value)
        .filter((r) => r.header.to === city);
      return foldCardbook(held, city);
    },
  };
}

async function readCardbook(store: RecordClient, city: string): Promise<Cardbook> {
  const lists = await Promise.all(NAMED_BY.map((type) => store.query({ to: city, type })));
  return foldCardbook(lists.flat(), city);
}

function nicknameFromBook(book: Cardbook, did: string): string | null {
  const now = resolveBookDid(book, did);
  const own = book.own.get(now) ?? book.own.get(did);
  if (own) return own;
  if (book.signed.has(now) || book.signed.has(did)) return null;
  const old = oldIdOf(did) ?? book.links.old(now) ?? book.links.old(did);
  return (old === undefined ? undefined : book.old.get(standIn(old))) ?? null;
}

function avatarFromBook(book: Cardbook, did: string): CardAvatar | null {
  const now = resolveBookDid(book, did);
  return book.avatars.get(now) ?? book.avatars.get(did) ?? null;
}

export { shortName } from "@pol/contract/names";

export class NameService extends Service {
  static readonly about = { title: "Names", summary: "Display names this device knows for people", version: VERSION };

  private readonly m: {
    readonly names: Map<string, string | null>;
    readonly nicknames: Map<string, string | null>;
    readonly avatars: Map<string, CardAvatar | null>;
    readonly handles: Map<string, string | null>;
    readonly byHandle: Map<string, string | null>;
    known: readonly string[];
    knownRound: number;
    book: Cardbook | undefined;
    bookCity: string;
    settledRound: number;
    cards: Promise<Cardbook> | undefined;
    cardsFor: string;
    unit: ProjectionSource<Cardbook> | undefined;
    unitCity: string;
    wantedCity: string;
    round: number;
    watching: boolean;
  } = {
    names: new Map(),
    nicknames: new Map(),
    avatars: new Map(),
    handles: new Map(),
    byHandle: new Map(),
    known: [],
    knownRound: -1,
    book: undefined,
    bookCity: "",
    settledRound: -1,
    cards: undefined,
    cardsFor: "",
    unit: undefined,
    unitCity: "",
    wantedCity: "",
    round: 0,
    watching: false,
  };

  private readonly home: Context;

  constructor(ctx: Context) {
    super(ctx, "names");
    this.home = ctx;
  }

  of(did: string): string | undefined {
    if (did !== "" && !did.startsWith("did:")) return did;
    const here = this.city();
    if (here && did !== "" && did === here.did && here.label !== "") return here.label;
    const { names } = this.m;
    this.watch();
    if (!names.has(did)) {
      names.set(did, null);
      this.lookUp(did, this.m.round);
    }
    return names.get(did) ?? undefined;
  }

  nickname(did: string): string | undefined {
    if (!did.startsWith("did:")) return undefined;
    const { nicknames } = this.m;
    this.watch();
    if (!nicknames.has(did)) {
      const city = this.city()?.did ?? "";
      const warm = this.m.book && this.m.bookCity === city ? nicknameFromBook(this.m.book, did) : null;
      nicknames.set(did, warm);
      this.lookUpNickname(did, this.m.round);
    }
    return nicknames.get(did) ?? undefined;
  }

  avatar(did: string): CardAvatar | undefined {
    if (!did.startsWith("did:")) return undefined;
    const { avatars } = this.m;
    this.watch();
    if (!avatars.has(did)) {
      const city = this.city()?.did ?? "";
      const warm = this.m.book && this.m.bookCity === city ? avatarFromBook(this.m.book, did) : null;
      avatars.set(did, warm);
      this.lookUpAvatar(did, this.m.round);
    }
    return avatars.get(did) ?? undefined;
  }

  handle(did: string): string | undefined {
    if (!did.startsWith("did:") || isStandIn(did)) return undefined;
    const { handles } = this.m;
    this.watch();
    const city = this.city()?.did ?? "";
    if (this.m.unit && this.m.unitCity === city) {
      const snap = this.m.unit.getSnapshot();
      const now = resolveBookDid(snap, did);
      const sync = snap.handles.get(now) ?? snap.handles.get(did);
      if (sync !== undefined) {
        handles.set(did, sync);
        return sync;
      }
    }
    if (!handles.has(did)) {
      handles.set(did, null);
      this.lookUpHandle(did, this.m.round);
    }
    return handles.get(did) ?? undefined;
  }

  didOfHandle(handle: string): string | undefined {
    const clean = handle.trim().replace(/^@+/, "").toLowerCase();
    if (clean === "") return undefined;
    const { byHandle } = this.m;
    this.watch();
    const city = this.city()?.did ?? "";
    if (this.m.unit && this.m.unitCity === city) {
      const sync = this.m.unit.getSnapshot().byHandle.get(clean);
      if (sync !== undefined) {
        byHandle.set(clean, sync);
        return sync;
      }
    }
    if (!byHandle.has(clean)) {
      byHandle.set(clean, null);
      this.lookUpByHandle(clean, this.m.round);
    }
    return byHandle.get(clean) ?? undefined;
  }

  settled(): boolean {
    this.watch();
    if (this.m.settledRound < 0) {
      const round = this.m.round;
      void this.cardbook().then(() => {
        if (this.m.settledRound < round) {
          this.m.settledRound = round;
          this.home.emit("names/changed", "");
        }
      });
    }
    return this.m.settledRound >= 0;
  }

  known(): readonly string[] {
    this.watch();
    if (this.m.knownRound !== this.m.round) {
      this.m.knownRound = this.m.round;
      this.refreshKnown(this.m.round);
    }
    return this.m.known;
  }

  private wantCityNames(city: string): void {
    if (city === "" || this.m.wantedCity === city) return;
    const store = this.home.get("store") as Partial<RecordClient> | undefined;
    if (!store || typeof store.want !== "function") return;
    this.m.wantedCity = city;
    for (const type of NAMED_BY) void store.want({ to: city, type }).catch(() => undefined);
  }

  private watch(): void {
    const projections = this.home.get("projections") as ProjectionService | undefined;
    const city = this.city()?.did ?? "";
    this.wantCityNames(city);
    if (!projections || (this.m.watching && this.m.unitCity === city)) return;
    this.m.watching = true;
    this.m.unit?.dispose();
    this.m.unitCity = city;
    const watched = projections.register(namesUnit(city));
    this.m.unit = watched;
    let ready = false;
    this.home.effect(
      () =>
        watched.subscribe(() => {
          if (!ready) {
            ready = true;
            return;
          }
          this.again();
        }),
      "names.watch",
    );
  }

  private again(): void {
    const { m } = this;
    m.cards = undefined;
    m.round += 1;
    for (const did of m.names.keys()) this.lookUp(did, m.round);
    for (const did of m.nicknames.keys()) this.lookUpNickname(did, m.round);
    for (const did of m.avatars.keys()) this.lookUpAvatar(did, m.round);
    for (const did of m.handles.keys()) this.lookUpHandle(did, m.round);
    for (const handle of m.byHandle.keys()) this.lookUpByHandle(handle, m.round);
    if (m.knownRound >= 0) {
      m.knownRound = m.round;
      this.refreshKnown(m.round);
    }
  }

  private emitChanged(did: string, round: number): void {
    if (round !== this.m.round) return;
    this.home.emit("names/changed", did);
  }

  private lookUp(did: string, round: number): void {
    this.find(did).then(
      (name) => {
        const { names } = this.m;
        if (round !== this.m.round || !names.has(did) || names.get(did) === name) return;
        names.set(did, name);
        this.emitChanged(did, round);
      },
      () => undefined,
    );
  }

  private lookUpNickname(did: string, round: number): void {
    this.cardbook().then(
      (book) => {
        const { nicknames } = this.m;
        const found = nicknameFromBook(book, did);
        if (round !== this.m.round || !nicknames.has(did) || nicknames.get(did) === found) return;
        nicknames.set(did, found);
        this.emitChanged(did, round);
      },
      () => undefined,
    );
  }

  private lookUpAvatar(did: string, round: number): void {
    this.cardbook().then(
      (book) => {
        const { avatars } = this.m;
        const found = avatarFromBook(book, did);
        if (round !== this.m.round || !avatars.has(did) || sameData(avatars.get(did), found)) return;
        avatars.set(did, found);
        this.emitChanged(did, round);
      },
      () => undefined,
    );
  }

  private lookUpHandle(did: string, round: number): void {
    this.cardbook().then(
      (book) => {
        if (this.m.settledRound < round) this.m.settledRound = round;
        const { handles } = this.m;
        const now = resolveBookDid(book, did);
        const found = book.handles.get(now) ?? book.handles.get(did) ?? null;
        if (round !== this.m.round || !handles.has(did) || handles.get(did) === found) return;
        handles.set(did, found);
        this.emitChanged(did, round);
      },
      () => undefined,
    );
  }

  private lookUpByHandle(handle: string, round: number): void {
    this.cardbook().then(
      (book) => {
        if (this.m.settledRound < round) this.m.settledRound = round;
        const { byHandle } = this.m;
        const found = book.byHandle.get(handle) ?? null;
        if (round !== this.m.round || !byHandle.has(handle) || byHandle.get(handle) === found) return;
        byHandle.set(handle, found);
        this.home.emit("names/changed", found ?? "");
      },
      () => undefined,
    );
  }

  private refreshKnown(round: number): void {
    this.cardbook().then(
      (book) => {
        if (round !== this.m.round) return;
        const openSeatDids = book.seats.list.filter((s) => !s.claim).map((s) => seatDid(s.cid));
        const settledSeatDids = book.seats.list.flatMap((s) => (s.claim ? [s.claim.by] : []));
        const next = [...new Set([...book.own.keys(), ...book.signed, ...book.handles.keys(), ...openSeatDids, ...settledSeatDids])]
          .map((d) => resolveBookDid(book, d))
          .filter((d) => d.startsWith("did:") && !isStandIn(d))
          .sort();
        if (next.length === this.m.known.length && next.every((d, i) => d === this.m.known[i])) return;
        this.m.known = next;
        this.home.emit("names/changed", "");
      },
      () => undefined,
    );
  }

  private async find(did: string): Promise<string | null> {
    const book = await this.cardbook();
    const nick = nicknameFromBook(book, did);
    if (nick) return nick;
    const now = resolveBookDid(book, did);
    if (isStandIn(now)) return null;
    const localHandle = book.handles.get(now) ?? book.handles.get(did);
    if (localHandle) return localHandle;
    if (isSeatDid(now)) return null;
    const spaces = this.home.get("garden") as Spaces | undefined;
    return (await spaces?.of(now))?.name ?? null;
  }

  private cardbook(): Promise<Cardbook> {
    const { m } = this;
    const store = this.home.get("store") as RecordClient | undefined;
    const city = this.city()?.did ?? "";
    if (!store || city === "") return Promise.resolve(NO_CARDS);
    this.wantCityNames(city);
    const remember = (promise: Promise<Cardbook>): Promise<Cardbook> =>
      promise.then((book) => {
        if (this.city()?.did === city) {
          m.book = book;
          m.bookCity = city;
        }
        return book;
      });
    if (m.unit && m.unitCity === city) return remember(m.unit.settled().catch(() => NO_CARDS));
    if (m.cards && m.cardsFor === city) return m.cards;
    m.cardsFor = city;
    m.cards = remember(readCardbook(store, city).catch(() => NO_CARDS));
    return m.cards;
  }

  private city(): { readonly did: string; readonly label: string } | undefined {
    return (this.home.get("city") as CityService | undefined)?.now();
  }
}
