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

import { type AppContext, type Cell, cell, type Item, type PAGE_SERVICES, readCalendar, type Source, sliceUnit } from "@pol/app-kit";
import type { OPTIONAL } from "./layer.ts";
import { NOT_IN_OFFICE, type SolaBoard, type SolaBoardRead, type SolaModel } from "./model.ts";
import { Binds, Picks } from "./records.ts";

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

/** What the page shows, from the records on this device; undefined for someone out of office. */
async function readBoard(ctx: Ctx, city: City): Promise<SolaBoardRead | undefined> {
  if (!mine(city)) return undefined;
  const [events, binds, picks] = await Promise.all([
    readCalendar(ctx.store, city),
    Binds.list(ctx.store, { to: city.did, key: "bind" }),
    Picks.list(ctx.store, { to: city.did }),
  ]);
  const office = inOffice(city);
  const bind = honoured(binds, office).get("bind");
  const picked = new Set([...honoured(picks, office)].filter(([, body]) => body.send).map(([key]) => key));
  const now = ctx.clock.now();
  return {
    group: bind?.group ?? "",
    on: bind?.on ?? false,
    events: events
      .filter((e) => e.standing === "on" && e.body.end > now)
      .map((e) => ({ id: e.ref, title: e.body.title, start: e.body.start, tz: e.body.tz ?? "", send: picked.has(e.ref) })),
  };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The page's source, its two actions, and a way to read again. */
export type BoardPart = Pick<SolaModel, "save" | "choose"> & { readonly board: Source<SolaBoard>; load(): Promise<void> };

export function boardOf(ctx: Ctx): BoardPart {
  const now = ctx.city.now();
  const board: Cell<SolaBoard> = cell({ may: mine(now), served: ctx["svc.sola"] !== undefined, read: null });
  let opened = false;
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;

  const runOnce = (): Promise<void> => {
    const p = (async () => {
      const city = opened ? await ctx.city.settled() : await ctx.city.refresh();
      opened = true;
      const next: SolaBoard = { may: mine(city), served: ctx["svc.sola"] !== undefined, read: (await readBoard(ctx, city)) ?? null };
      if (!same(board.getSnapshot(), next)) board.set(next);
    })().finally(() => {
      if (running === p) running = undefined;
    });
    running = p;
    return p;
  };
  const load = (): Promise<void> => {
    if (!running) return runOnce();
    queued ??= running.then(() => {
      queued = undefined;
      return runOnce();
    });
    return queued;
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the page: projection unit + city source drive reloads.
  const cityDid = ctx.city.now().did;
  const records = ctx.projections.register(
    sliceUnit("sola.board", [
      { to: cityDid, type: "ev/*" },
      { to: cityDid, type: "sola/*" },
      { to: cityDid, type: "v02/link" },
    ]),
  );
  const stopRecords = records.subscribe(reload);
  const stopCity = ctx.city.source.subscribe(reload);
  ctx.effect(
    () => () => {
      stopRecords();
      stopCity();
    },
    "sola.board",
  );
  reload();

  return {
    board,
    load,
    /** Sets the group the city sends to and whether sending is on, as a coordinator or a curator. */
    async save(group, on) {
      if (!mine(ctx.city.now())) throw new Error(NOT_IN_OFFICE);
      await Binds.put(ctx.store, { key: "bind", to: ctx.city.now().did, body: { group: group.trim(), on } });
      await load();
    },
    /** Says whether an event is sent, as a coordinator or a curator. */
    async choose(id, send) {
      if (!mine(ctx.city.now())) throw new Error(NOT_IN_OFFICE);
      await Picks.put(ctx.store, { key: id, to: ctx.city.now().did, body: { send } });
      await load();
    },
  };
}
