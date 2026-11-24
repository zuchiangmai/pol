// What a person is called on this device, `ctx.names` (ARCHITECTURE.md
// "UI slots and styles"): the name on their own card, the name the city keeps from
// their V0.2 identity, the name of their space in the city. Read from the
// records here (and the garden, for a space's name), asked once for each
// person, and asked again when a card, the city's reading of a V0.2 card, a
// link or a garden name changes. `names/changed` says whose name changed;
// the page's interface makes a keyed source of it (packages/ui standard.ts).

import {
  Cards,
  isReading,
  isStandIn,
  LINK_TYPE,
  NO_LINKS,
  oldIdOf,
  parseHeld,
  readV02,
  standIn,
  type V02Links,
  v02FromHeld,
} from "@pol/app-kit";
import { EMPTY_PATHS, entriesOf, latest, type Paths, type ProjectionSource, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import type { CityService, ProjectionService, RecordClient } from "@pol/device";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    names: NameService;
  }
  interface Events {
    /** A run event: the name this device knows for `did` became known or changed. */
    "names/changed"(did: string): void;
  }
}

/** The space a person keeps on the city's host (packages/garden), as far as a name goes. */
interface Spaces {
  of(did: string): Promise<{ readonly name: string | null }>;
}

/** The names on the city's cards: each DID's own, and those the city keeps from V0.2 by stand-in. */
export interface Cardbook {
  readonly own: ReadonlyMap<string, string>;
  readonly old: ReadonlyMap<string, string>;
  readonly links: V02Links;
}
const NO_CARDS: Cardbook = { own: new Map(), old: new Map(), links: NO_LINKS };

/** The record types a name is read from: when one of them changes, every name is asked again. */
const NAMED_BY = ["site/card", LINK_TYPE, "garden/name"];

/** Pure order-invariant fold unit for the city's card names (own cards, V0.2 cards, links, garden/name). */
export function namesUnit(city: string): Unit<Paths<HeldRecord>, Cardbook> {
  return {
    key: "names.cards",
    reads: NAMED_BY.map((type) => ({ type })),
    version: 1,
    localOnly: true,
    init: () => EMPTY_PATHS,
    apply(state, record) {
      if (!NAMED_BY.includes(record.header.type)) return state;
      return latest(state, record, (r) => r);
    },
    view(state): Cardbook {
      if (city === "") return NO_CARDS;
      const held = entriesOf(state)
        .map((e) => e.value)
        .filter((r) => r.header.to === city);
      const real = parseHeld(held, Cards, city).filter((c) => c.key === "card");
      const v02 = v02FromHeld(held, city);
      const own = new Map<string, string>();
      for (const c of real) if (!isReading(c, city) && !own.has(c.by) && c.body.name.trim() !== "") own.set(c.by, c.body.name.trim());
      const old = new Map<string, string>();
      for (const c of v02.of(Cards).sort((a, b) => b.at - a.at))
        if (!old.has(c.by) && c.body.name.trim() !== "") old.set(c.by, c.body.name.trim());
      return { own, old, links: v02.links };
    },
  };
}

async function readCardbook(store: RecordClient, city: string): Promise<Cardbook> {
  const [real, v02] = await Promise.all([Cards.list(store, { to: city, key: "card" }), readV02(store, city, ["site/card"])]);
  const own = new Map<string, string>();
  // Newest first: the first card of each DID is the one that stands. The city's readings of V0.2's cards are its
  // authors', not the city's: they are the old names below.
  for (const c of real) if (!isReading(c, city) && !own.has(c.by) && c.body.name.trim() !== "") own.set(c.by, c.body.name.trim());
  const old = new Map<string, string>();
  for (const c of v02.of(Cards).sort((a, b) => b.at - a.at))
    if (!old.has(c.by) && c.body.name.trim() !== "") old.set(c.by, c.body.name.trim());
  return { own, old, links: v02.links };
}

/** How a person is shown when no name is known: the last six characters of their DID. */
export { shortName } from "@pol/contract/names";

export class NameService extends Service {
  static readonly about = { title: "名字", summary: "本机知道的每个人叫什么", version: VERSION };

  // What changes is kept in one object: a service reached through another plugin's ctx is an object derived from
  // this one, and a field set there would not be set here.
  private readonly m: {
    /** Each DID asked for, and its name once known; null while it is looked up or when none is known. */
    readonly names: Map<string, string | null>;
    cards: Promise<Cardbook> | undefined;
    cardsFor: string;
    unit: ProjectionSource<Cardbook> | undefined;
    unitCity: string;
    /** Grows with each time every name is asked again: a lookup from before it answers nothing. */
    round: number;
    watching: boolean;
  } = { names: new Map(), cards: undefined, cardsFor: "", unit: undefined, unitCity: "", round: 0, watching: false };

  /** The context this service was made in: its events belong to it, not to a caller. */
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

  /** From the first ask on, a change to what names are read from asks every name again. A device with no records names nobody. */
  private watch(): void {
    const projections = this.home.get("projections") as ProjectionService | undefined;
    const city = this.city()?.did ?? "";
    if (!projections || (this.m.watching && this.m.unitCity === city)) return;
    this.m.watching = true;
    this.m.unit?.dispose();
    this.m.unitCity = city;
    // The unit is an effect of this service's own fiber (projections was reached through it), gone when it unloads.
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

  /** A card, a link or a garden name changed: every name asked for is looked up again, and keeps its old answer meanwhile. */
  private again(): void {
    const { m } = this;
    m.cards = undefined;
    m.round += 1;
    for (const did of m.names.keys()) this.lookUp(did, m.round);
  }

  private lookUp(did: string, round: number): void {
    this.find(did).then(
      (name) => {
        const { names } = this.m;
        if (round !== this.m.round || !names.has(did) || names.get(did) === name) return;
        names.set(did, name);
        this.home.emit("names/changed", did);
      },
      () => undefined,
    );
  }

  private async find(did: string): Promise<string | null> {
    const book = await this.cardbook();
    const now = book.links.did(did);
    const own = book.own.get(now) ?? book.own.get(did);
    if (own) return own;
    const old = oldIdOf(did) ?? book.links.old(did);
    const kept = old === undefined ? undefined : book.old.get(standIn(old));
    if (kept) return kept;
    if (isStandIn(now)) return null;
    const spaces = this.home.get("garden") as Spaces | undefined;
    return (await spaces?.of(now))?.name ?? null;
  }

  private cardbook(): Promise<Cardbook> {
    const { m } = this;
    const store = this.home.get("store") as RecordClient | undefined;
    const city = this.city()?.did ?? "";
    if (!store || city === "") return Promise.resolve(NO_CARDS);
    if (m.unit && m.unitCity === city) return m.unit.settled().catch(() => NO_CARDS);
    if (m.cards && m.cardsFor === city) return m.cards;
    m.cardsFor = city;
    m.cards = readCardbook(store, city).catch(() => NO_CARDS);
    return m.cards;
  }

  private city(): { readonly did: string; readonly label: string } | undefined {
    return (this.home.get("city") as CityService | undefined)?.now();
  }
}
