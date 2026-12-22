import { type AppContext, createServiceClient, derive, type Item, localReady, type PAGE_SERVICES, type Source } from "@pol/app-kit";
import type { SolaCommandOps } from "./commands.ts";
import type { OPTIONAL } from "./layer.ts";
import { NOT_IN_OFFICE, type SolaBoard, type SolaBoardRead } from "./model.ts";
import { Binds, Picks } from "./records.ts";
import { type SolaBoardSlice, solaBoardUnit } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], (typeof OPTIONAL)[number]>;
type City = ReturnType<Ctx["city"]["now"]>;

const inOffice = (city: City): Set<string> => new Set([...city.holders.coordinator, ...city.holders.curator]);
const mine = (city: City): boolean => city.roles.includes("coordinator") || city.roles.includes("curator");

function honoured<T>(items: readonly Item<T>[], office: ReadonlySet<string>): Map<string, T> {
  const out = new Map<string, T>();
  for (const item of items) if (office.has(item.by) && !out.has(item.key)) out.set(item.key, item.body);
  return out;
}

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

type BoardPart = Pick<SolaCommandOps, "save" | "choose"> & {
  readonly board: Source<SolaBoard>;
  load(): Promise<void>;
  readBoard(): Promise<SolaBoard>;
};

export function boardOf(ctx: Ctx): BoardPart {
  const initialCity = ctx.city.now();
  const cityDid = initialCity.did;
  const slice = ctx.projections.register(solaBoardUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const solaClient = createServiceClient(ctx, "svc.sola");
  let last: SolaBoard = { may: mine(initialCity), served: solaClient.status().ready, read: null };
  const board = derive([slice, slice.status, ctx.city.source, solaClient.source], (data, status, city, solaAccess): SolaBoard => {
    if (!status.ready) return last;
    const next: SolaBoard = {
      may: mine(city),
      served: solaAccess.ready,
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
    async readBoard() {
      await localReady(slice);
      return board.getSnapshot();
    },
    async save(group, on) {
      if (!mine(ctx.city.source.getSnapshot())) throw new Error(NOT_IN_OFFICE);
      await Binds.put(ctx.store, { key: "bind", to: ctx.city.source.getSnapshot().did, body: { group: group.trim(), on } });
      await load();
    },
    async choose(id, send) {
      if (!mine(ctx.city.source.getSnapshot())) throw new Error(NOT_IN_OFFICE);
      await Picks.put(ctx.store, { key: id, to: ctx.city.source.getSnapshot().did, body: { send } });
      await load();
    },
  };
}
