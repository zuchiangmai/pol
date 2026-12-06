import {
  type CardAvatar,
  Cards,
  isReading,
  isStandIn,
  LINK_TYPE,
  Names,
  NO_LINKS,
  oldIdOf,
  parseHeld,
  retractPath,
  sameData,
  standIn,
  type V02Links,
  v02FromHeld,
} from "@pol/app-kit";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, type ProjectionSource, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import type { CityService, ProjectionService, RecordClient } from "@pol/device";
import {
  cityState,
  type Departure,
  type GovernanceRecord,
  INVITE_TYPE,
  type Invitation,
  orderChain,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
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

/** The names and avatars on the city's cards and garden handles: each DID's own, V0.2 cards, and claimed `@name` handles. */
export interface Cardbook {
  readonly own: ReadonlyMap<string, string>;
  readonly old: ReadonlyMap<string, string>;
  readonly avatars: ReadonlyMap<string, CardAvatar>;
  readonly signed: ReadonlySet<string>;
  readonly handles: ReadonlyMap<string, string>;
  readonly byHandle: ReadonlyMap<string, string>;
  readonly links: V02Links;
}
const NO_CARDS: Cardbook = {
  own: new Map(),
  old: new Map(),
  avatars: new Map(),
  signed: new Set(),
  handles: new Map(),
  byHandle: new Map(),
  links: NO_LINKS,
};

const NAMED_BY = ["site/card", LINK_TYPE, "garden/name", ROLE_TYPE, INVITE_TYPE];

/** When each person last left the city, from its governance records here: a handle claimed before that is let go. */
function departures(held: readonly HeldRecord[], city: string): ReadonlyMap<string, Departure> {
  const governance: GovernanceRecord[] = [];
  const invitations: Invitation[] = [];
  for (const r of held) {
    if (r.header.to !== city) continue;
    if (r.header.type === ROLE_TYPE) governance.push({ cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) });
    const hash = r.header.type === INVITE_TYPE && r.body ? parseInviteBody(r.body) : undefined;
    if (hash) invitations.push({ cid: r.cid, header: r.header, hash });
  }
  if (governance.length === 0) return new Map();
  return cityState(city, orderChain(governance).chain, invitations).left;
}

function foldCardbook(held: readonly HeldRecord[], city: string): Cardbook {
  const real = parseHeld(held, Cards, city).filter((c) => c.key === "card");
  const v02 = v02FromHeld(held, city);
  const own = new Map<string, string>();
  const avatars = new Map<string, CardAvatar>();
  const signed = new Set<string>();
  for (const c of real) {
    if (isReading(c, city) || signed.has(c.by)) continue;
    signed.add(c.by);
    if (c.body.name.trim() !== "") own.set(c.by, c.body.name.trim());
    if (c.body.avatar) avatars.set(c.by, c.body.avatar);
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
  const gardenNames = v02.with(Names, parseHeld(held, Names, city)).sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
  const left = departures(held, city);
  const taken = new Map<string, string>();
  const handles = new Map<string, string>();
  for (const n of gardenNames) {
    const key = n.key.trim().toLowerCase();
    if (key === "") continue;
    const holder = v02.links.did(n.by);
    if (n.at <= (left.get(holder)?.at ?? Number.NEGATIVE_INFINITY)) continue;
    const prev = taken.get(key);
    if (prev !== undefined && prev !== holder) continue;
    const before = handles.get(holder);
    if (before !== undefined && before !== key) taken.delete(before);
    taken.set(key, holder);
    handles.set(holder, key);
  }
  return { own, old, avatars, signed, handles, byHandle: taken, links: v02.links };
}

/** Pure order-invariant fold unit for the city's card names, avatars, and garden handles. */
export function namesUnit(city: string): Unit<Paths<HeldRecord>, Cardbook> {
  return {
    key: "names.cards",
    reads: NAMED_BY.map((type) => ({ type })),
    version: 3,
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
  const now = book.links.did(did);
  const own = book.own.get(now) ?? book.own.get(did);
  if (own) return own;
  if (book.signed.has(now) || book.signed.has(did)) return null;
  const old = oldIdOf(did) ?? book.links.old(did);
  return (old === undefined ? undefined : book.old.get(standIn(old))) ?? null;
}

function avatarFromBook(book: Cardbook, did: string): CardAvatar | null {
  const now = book.links.did(did);
  return book.avatars.get(now) ?? book.avatars.get(did) ?? null;
}

/** How a person is shown when no name is known: the last six characters of their DID. */
export { shortName } from "@pol/contract/names";

export class NameService extends Service {
  static readonly about = { title: "名字", summary: "本机知道的每个人叫什么", version: VERSION };

  private readonly m: {
    /** Each DID asked for, and its name once known; null while it is looked up or when none is known. */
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
    /** Grows with each time every name is asked again: a lookup from before it answers nothing. */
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
    round: 0,
    watching: false,
  };

  private readonly home: Context;

  constructor(ctx: Context) {
    super(ctx, "names");
    this.home = ctx;
  }

  /**
   * The name this device knows for `did` now; undefined while it is being looked up, and when none is known. The
   * first ask for a person looks the name up; `names/changed` says when it is known. The city signs too (an
   * admission in an open city, its appointments): it is called by its own name.
   */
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

  /** The display nickname on `did`'s `site/card` in this city (never falling back to their `@handle`). */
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

  /** The avatar on `did`'s `site/card` in this city, when known on this device. */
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

  /** The claimed garden handle (`name` in `/@name`) of `did` in this city, when known on this device. */
  handle(did: string): string | undefined {
    if (!did.startsWith("did:") || isStandIn(did)) return undefined;
    const { handles } = this.m;
    this.watch();
    const city = this.city()?.did ?? "";
    if (this.m.unit && this.m.unitCity === city) {
      const snap = this.m.unit.getSnapshot();
      const now = snap.links.did(did);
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

  /** The canonical DID that holds `@handle` in this city, when known on this device. */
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

  /** Whether the current city's local cardbook has completed at least one lookup pass. */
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

  /** Every real DID known from cards or garden names in this city, including visitors. */
  known(): readonly string[] {
    this.watch();
    if (this.m.knownRound !== this.m.round) {
      this.m.knownRound = this.m.round;
      this.refreshKnown(this.m.round);
    }
    return this.m.known;
  }

  private watch(): void {
    const projections = this.home.get("projections") as ProjectionService | undefined;
    const city = this.city()?.did ?? "";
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
        const now = book.links.did(did);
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
        const next = [...new Set([...book.own.keys(), ...book.signed, ...book.handles.keys()])]
          .map((d) => book.links.did(d))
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
    const now = book.links.did(did);
    if (isStandIn(now)) return null;
    const localHandle = book.handles.get(now) ?? book.handles.get(did);
    if (localHandle) return localHandle;
    const spaces = this.home.get("garden") as Spaces | undefined;
    return (await spaces?.of(now))?.name ?? null;
  }

  private cardbook(): Promise<Cardbook> {
    const { m } = this;
    const store = this.home.get("store") as RecordClient | undefined;
    const city = this.city()?.did ?? "";
    if (!store || city === "") return Promise.resolve(NO_CARDS);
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
