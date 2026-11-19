// What 友人 hands to the view that came with pol (V0.2's friends): the people
// around me, by which halves are signed, read from the records on this device
// and kept in memory, so the view never waits. The compartment has no clock,
// no timer and no network; the time is ctx.clock's.

import type { AppContext, Item, Local, RecordType } from "@pol/app-kit";
import {
  type FriendGroup,
  type FriendPerson,
  type FriendsApi,
  isDid,
  type MeetCard,
  type MeetResult,
  PET_MAX,
  WHERE_MAX,
} from "@pol/app-kit/views/friends";

type Ctx = AppContext<"slots" | "store" | "city" | "clock" | "data">;
type Held = Awaited<ReturnType<Ctx["store"]["query"]>>[number];

/** A half as 友人 keeps it: V0.2's halves also say where the two met. */
export interface KnowBody {
  readonly where?: string | undefined;
}

/** One half standing now: `by` knows `to`. */
export interface Half {
  readonly by: string;
  readonly to: string;
  readonly cid: string;
  /** When this half was first signed, since it was last taken back. */
  readonly since: number;
  readonly where: string;
  readonly pending: boolean;
}

/** A version of a record that takes the record away. */
const removal = (held: Held): boolean => held.header.body === null || (held.header.body === undefined && held.body === undefined);

/**
 * The halves standing now, from every version of every link/know at the city.
 * A record counts only as its signer's half, and only when it names someone
 * else by a DID. `since` is the first version after the last taking back, so
 * saying again where we met does not move when we met.
 */
export function halvesOf(rows: readonly Held[], Knows: RecordType<KnowBody>): Half[] {
  const paths = new Map<string, Held[]>();
  for (const held of rows) {
    if (held.header.type !== Knows.type) continue;
    const path = `${held.header.by}\u0000${held.header.key}`;
    paths.set(path, [...(paths.get(path) ?? []), held]);
  }
  const out: Half[] = [];
  for (const versions of paths.values()) {
    versions.sort((a, b) => Number(a.header.at) - Number(b.header.at));
    let since = 0;
    let item: Item<KnowBody> | undefined;
    for (const held of versions) {
      if (removal(held)) {
        since = 0;
        item = undefined;
        continue;
      }
      item = Knows.parse(held);
      if (item !== undefined && since === 0) since = item.at;
    }
    if (item === undefined || item.key === item.by || !isDid(item.key)) continue;
    out.push({
      by: item.by,
      to: item.key,
      cid: item.cid,
      since,
      where: (item.body.where ?? "").trim().slice(0, WHERE_MAX),
      pending: item.pending,
    });
  }
  return out;
}

/** Everyone with a half either way around `me` (V0.2's peopleOf). Where we met is as my half says it. */
export function peopleOf(halves: readonly Half[], me: string | undefined): FriendPerson[] {
  if (me === undefined) return [];
  const out = new Map<string, { -readonly [K in keyof FriendPerson]: FriendPerson[K] }>();
  const touch = (id: string) => {
    let p = out.get(id);
    if (p === undefined) {
      p = { id, mine: false, theirs: false, since: 0, where: "", ev: "", half: "", theirHalf: "", pending: false };
      out.set(id, p);
    }
    return p;
  };
  for (const h of halves) {
    if (h.by === me) {
      const p = touch(h.to);
      Object.assign(p, { mine: true, where: h.where, half: h.cid, pending: h.pending });
      p.since = p.since === 0 ? h.since : Math.min(p.since, h.since);
    } else if (h.to === me) {
      const p = touch(h.by);
      Object.assign(p, { theirs: true, theirHalf: h.cid });
      p.since = p.since === 0 ? h.since : Math.min(p.since, h.since);
    }
  }
  return [...out.values()];
}

/** Groups by where we met; those with no place go by `fallback`, then into the "" group, last (V0.2's groupsOf). */
export function groupsOf(people: readonly FriendPerson[], fallback: (p: FriendPerson) => string = () => ""): FriendGroup[] {
  const by = new Map<string, { label: string; at: number; people: FriendPerson[] }>();
  for (const p of people) {
    const label = p.where || fallback(p) || "";
    const g = by.get(label) ?? { label, at: 0, people: [] };
    g.people.push(p);
    g.at = Math.max(g.at, p.since);
    by.set(label, g);
  }
  for (const g of by.values()) g.people.sort((a, b) => b.since - a.since || (a.id < b.id ? -1 : 1));
  return [...by.values()].sort((a, b) => (a.label ? 0 : 1) - (b.label ? 0 : 1) || b.at - a.at);
}

interface Read {
  readonly city: { readonly id: string; readonly name: string };
  readonly residents: ReadonlySet<string>;
  readonly rows: readonly Held[];
  readonly halves: readonly Half[];
  readonly pets: ReadonlyMap<string, string>;
}

const said = (err: string): Error => new Error(err);

export function circleOf(ctx: Ctx, Knows: RecordType<KnowBody>, PetNames: Local<{ name: string }>): FriendsApi {
  const listeners = new Set<() => void>();
  const metListeners = new Set<(who: string) => void>();
  let read: Read | undefined;
  let reading = false;
  let again = false;

  const me = (): string | undefined => ctx.city.now().me;
  const people = (): FriendPerson[] => peopleOf(read?.halves ?? [], me());
  const mutual = (): Set<string> =>
    new Set(
      people()
        .filter((p) => p.mine && p.theirs)
        .map((p) => p.id),
    );
  const mineFor = (id: string): Half | undefined => read?.halves.find((h) => h.by === me() && h.to === id);

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    const before = read === undefined ? undefined : mutual();
    try {
      const view = await ctx.city.refresh();
      const [rows, pets] = await Promise.all([ctx.store.query({ type: Knows.type, to: view.did, all: true }), PetNames.list(ctx.data)]);
      read = {
        city: { id: view.did, name: view.label },
        residents: new Set(view.residents),
        rows,
        halves: halvesOf(rows, Knows),
        pets: new Map(pets.filter((p) => p.value.name !== "").map((p) => [p.key, p.value.name])),
      };
    } finally {
      reading = false;
    }
    for (const listener of [...listeners]) listener();
    // Both halves have just come to stand: whoever watches for that is told.
    if (before !== undefined) for (const who of mutual()) if (!before.has(who)) for (const met of [...metListeners]) met(who);
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the view: read again.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "friends.circle");

  const cityDid = (): string => ctx.city.now().did;

  const know = async (id: string): Promise<boolean> => {
    const self = me();
    if (self === undefined) throw said("这台设备上还没有身份。");
    if (!isDid(id) || id === self) throw said("要以 did: 开头。");
    if (mineFor(id) !== undefined) return false;
    // As in V0.2, a half says where it was signed: the city, by its name.
    const place = ctx.city.now().label.trim().slice(0, WHERE_MAX);
    await Knows.put(ctx.store, { key: id, to: cityDid(), body: place === "" ? {} : { where: place } });
    await load();
    return true;
  };

  return {
    get me() {
      return me();
    },
    city: () => read?.city ?? null,
    load: reload,
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    people,
    groups: (list) => groupsOf(list, (p) => (read?.residents.has(p.id) ? read.city.name : "")),
    inCity: (id) => read?.residents.has(id) ?? false,
    // pol carries no profile records yet: a person says nothing of themselves here.
    profile: () => ({}),
    myName: () => "",
    petOf: (id) => read?.pets.get(id) ?? "",
    relation: (id) => ({ cities: read !== undefined && read.residents.has(id) ? [read.city] : [] }),
    waiting: () => false,
    onMet(listener) {
      metListeners.add(listener);
      return () => void metListeners.delete(listener);
    },
    card(them) {
      const self = me();
      if (self === undefined) return null;
      const city = cityDid();
      const half = them === undefined || them === "" ? undefined : mineFor(them)?.cid;
      return { did: self, ...(city === "" ? {} : { city }), ...(half === undefined ? {} : { half }) };
    },
    async meet(card: MeetCard): Promise<MeetResult> {
      const self = me();
      if (self === undefined) throw said("这台设备上还没有身份。");
      if (!isDid(card.did)) return { err: "read" };
      if (card.did === self) return { err: "self" };
      // Halves are written to the city: one shown in another city would never meet mine here.
      if (card.city !== undefined && card.city !== cityDid()) return { err: "elsewhere" };
      // A receipt names the half its owner signed for me. When that record is held here, it must be theirs and name me.
      if (card.half !== undefined) {
        const named = read?.rows.find((held) => held.cid.toString() === card.half);
        if (named !== undefined && (named.header.by !== card.did || named.header.key !== self)) return { err: "bad" };
      }
      await know(card.did);
      return { them: card.did };
    },
    know,
    async forget(id) {
      if (mineFor(id) === undefined) return;
      await Knows.remove(ctx.store, { key: id, to: cityDid() });
      await load();
    },
    async pet(id, name) {
      const text = name.trim();
      if (text.length > PET_MAX) throw said(`名字最长 ${PET_MAX} 个字`);
      await PetNames.put(ctx.data, id, { name: text });
      await load();
    },
    async where(id, where) {
      // Only on my own half: saying where would otherwise sign a half I never chose to.
      if (mineFor(id) === undefined) throw said("还没有确认认识这个人");
      const text = where.trim().slice(0, WHERE_MAX);
      await Knows.put(ctx.store, { key: id, to: cityDid(), body: text === "" ? {} : { where: text } });
      await load();
    },
    handOver: async () => {
      throw new Error("handing over is not carried yet");
    },
  };
}
