// Social Layer's own page (SolaBoard, @pol/app-kit/views/sola): the group the
// city sends to, whether sending is on, and which of its coming events go.
// Anyone can sign these records, so only those signed by someone who is a
// coordinator or a curator now are read, and the newest such record decides.
// Where the page draws views (packages/ui) it draws this in the person's
// words; elsewhere index.ts draws the same reading as the kit's page.

import { type AppContext, type Item, type PAGE_SERVICES, readCalendar } from "@pol/app-kit";
import { NOT_IN_OFFICE, type SolaBoard, type SolaBoardRead } from "@pol/app-kit/views/sola";
import type { OPTIONAL } from "./layer.ts";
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

/** What the page shows, from the records; undefined for someone out of office. */
export async function readBoard(ctx: Ctx): Promise<SolaBoardRead | undefined> {
  const city = await ctx.city.refresh();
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

/** Sets the group the city sends to and whether sending is on, as a coordinator or a curator. */
export async function saveBind(ctx: Ctx, group: string, on: boolean): Promise<void> {
  if (!mine(ctx.city.now())) throw new Error(NOT_IN_OFFICE);
  await Binds.put(ctx.store, { key: "bind", to: ctx.city.now().did, body: { group: group.trim(), on } });
}

/** Says whether an event is sent, as a coordinator or a curator. */
export async function pickEvent(ctx: Ctx, id: string, send: boolean): Promise<void> {
  if (!mine(ctx.city.now())) throw new Error(NOT_IN_OFFICE);
  await Picks.put(ctx.store, { key: id, to: ctx.city.now().did, body: { send } });
}

/** The page's board: read once, kept in memory, read again when records change. */
export function boardOf(ctx: Ctx): SolaBoard {
  const listeners = new Set<() => void>();
  let read: SolaBoardRead | null = null;
  let reading = false;
  let again = false;

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      read = (await readBoard(ctx)) ?? null;
    } finally {
      reading = false;
    }
    say();
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);

  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "sola.board");

  return {
    may: () => mine(ctx.city.now()),
    served: () => ctx["svc.sola"] !== undefined,
    read: () => (mine(ctx.city.now()) ? read : null),
    load: reload,
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async save(group, on) {
      await saveBind(ctx, group, on);
      await load();
    },
    async pick(id, send) {
      await pickEvent(ctx, id, send);
      await load();
    },
  };
}
