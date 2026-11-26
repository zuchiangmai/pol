// The part of Social Layer's model its own page reads (the source `board`,
// model.ts SolaBoard): the group the city sends to, whether sending is on,
// and which of its coming events go, set by a coordinator or a curator.
// Anyone can sign these records, so only those signed by someone who is a
// coordinator or a curator now are read, and the newest such record decides.
//
// It reads when the app comes up, and again whenever records change here;
// only the first reading asks the city's host for the city's chain
// (ctx.city.refresh), a reading again reads this device alone
// (ctx.city.settled).

import { type AppContext, derive, type Item, localReady, type PAGE_SERVICES, type Source } from "@pol/app-kit";
import type { OPTIONAL } from "./layer.ts";
import { NOT_IN_OFFICE, type SolaBoard, type SolaBoardRead, type SolaModel } from "./model.ts";
import { Binds, Picks } from "./records.ts";
import { type SolaBoardSlice, solaBoardUnit } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], (typeof OPTIONAL)[number]>;
type City = ReturnType<Ctx["city"]["now"]>;

const inOffice = (city: City): Set<string> => new Set([...city.holders.coordinator, ...city.holders.curator]);
/** Whether the person is a coordinator or a curator now. */
export const mine = (city: City): boolean => city.roles.includes("coordinator") || city.roles.includes("curator");

/** The newest record of each key among those signed by someone in office. `items` is newest first. */
function honoured<T>(items: readonly Item<T>[], office: ReadonlySet<string>): Map<string, T> {
  const out = new Map<string, T>();
  for (const item of items) if (office.has(item.by) && !out.has(item.key)) out.set(item.key, item.body);
  return out;
}

/** What the page shows, from the folded slice; undefined for someone out of office. */
function boardFrom(data: SolaBoardSlice, city: City, now: number): SolaBoardRead | undefined {
  if (!mine(city)) return undefined;
  const office = inOffice(city);
  const bind = honoured(data.binds, office).get("bind");
  const picked = new Set([...honoured(data.picks, office)].filter(([, body]) => body.send).map(([key]) => key));
  return {
    group: bind?.group ?? "",
    on: bind?.on ?? false,
    events: data
      .calendar(city)
      .filter((e) => e.standing === "on" && e.body.end > now)
      .map((e) => ({ id: e.ref, title: e.body.title, start: e.body.start, tz: e.body.tz ?? "", send: picked.has(e.ref) })),
  };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The page's source, its two actions, and a way to read again. */
export type BoardPart = Pick<SolaModel, "save" | "choose"> & { readonly board: Source<SolaBoard>; load(): Promise<void> };

export function boardOf(ctx: Ctx): BoardPart {
  const initialCity = ctx.city.now();
  const cityDid = initialCity.did;
  const slice = ctx.projections.register(solaBoardUnit(cityDid));
  // Ask the host for the city's governance chain once on open; afterwards ctx.city.source updates from store/batch.
  void ctx.city.refresh().catch(() => undefined);

  let last: SolaBoard = { may: mine(initialCity), served: ctx["svc.sola"] !== undefined, read: null };
  const board = derive([slice, slice.status, ctx.city.source], (data, status, city): SolaBoard => {
    if (!status.ready) return last;
    const next: SolaBoard = {
      may: mine(city),
      served: ctx["svc.sola"] !== undefined,
      read: boardFrom(data, city, ctx.clock.now()) ?? null,
    };
    if (!same(last, next)) last = next;
    return last;
  });

  const load = async (): Promise<void> => {
    await localReady(slice);
    board.getSnapshot();
  };

  return {
    board,
    load,
    /** Sets the group the city sends to and whether sending is on, as a coordinator or a curator. */
    async save(group, on) {
      if (!mine(ctx.city.source.getSnapshot())) throw new Error(NOT_IN_OFFICE);
      await Binds.put(ctx.store, { key: "bind", to: ctx.city.source.getSnapshot().did, body: { group: group.trim(), on } });
      await load();
    },
    /** Says whether an event is sent, as a coordinator or a curator. */
    async choose(id, send) {
      if (!mine(ctx.city.source.getSnapshot())) throw new Error(NOT_IN_OFFICE);
      await Picks.put(ctx.store, { key: id, to: ctx.city.source.getSnapshot().did, body: { send } });
      await load();
    },
  };
}
