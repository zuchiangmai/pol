// Social Layer: which of the city's approved events go to its Social Layer
// group, and which of the groups it follows it takes events in from. The
// record types are in records.ts; anyone can sign any of them, so only those
// signed by someone who is a coordinator or a curator now are read, and the
// newest such record decides.
//
// Where the page draws views (packages/ui), Social Layer is V0.2's: no page of
// its own, small parts in the places 活动, 策展 and 大使馆 leave for it, all
// handed one api (layer.ts). Elsewhere it is the page below. Sending goes
// through the city's Social Layer service (svc.sola), which the app can do
// without. The automatic intake is a grant (sola/auto) a reviewer signs for
// the city's host, which takes the group's events in as the city.

import {
  type AppContext,
  definePage,
  type Grants,
  type Happening,
  type Item,
  moment,
  PAGE_SERVICES,
  type Page,
  readCalendar,
  ui,
} from "@pol/app-kit";
import { layerOf, OPTIONAL } from "./layer.ts";
import { Binds, Picks, SIGNS } from "./records.ts";

export const name = "sola";
export const inject = { required: PAGE_SERVICES, optional: OPTIONAL } as const;
export const grants: Grants = { keys: { types: [...SIGNS] } };
export { Binds, Picks };

/** The views it shows, by name (packages/ui/src/views/sola), each into the place V0.2 filled. */
export const VIEWS = ["sola.out", "sola.new", "sola.review", "sola.row", "sola.place", "sola.section", "sola.today"] as const;

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], (typeof OPTIONAL)[number]>;
type City = ReturnType<Ctx["city"]["now"]>;

interface State {
  events: Happening[];
  /** The refs of the events picked to be sent. */
  picked: string[];
  draft: { group: string; on: boolean };
  saved: boolean;
}

const inOffice = (city: City): Set<string> => new Set([...city.holders.coordinator, ...city.holders.curator]);
const mine = (city: City): boolean => city.roles.includes("coordinator") || city.roles.includes("curator");

/** The newest record of each key among those signed by someone in office. `items` is newest first. */
function honoured<T>(items: readonly Item<T>[], office: ReadonlySet<string>): Map<string, T> {
  const out = new Map<string, T>();
  for (const item of items) if (office.has(item.by) && !out.has(item.key)) out.set(item.key, item.body);
  return out;
}

export function apply(ctx: Ctx): void {
  const layer = layerOf(ctx);
  for (const view of VIEWS) ctx.slots.show(view, layer);

  // `keepDraft`: after a pick, so that an unsaved connection form is not read over.
  const load = async (page: Page<State>, keepDraft = false): Promise<void> => {
    const city = await ctx.city.refresh();
    if (!mine(city)) return;
    const [events, binds, picks] = await Promise.all([
      readCalendar(ctx.store, city),
      Binds.list(ctx.store, { to: city.did, key: "bind" }),
      Picks.list(ctx.store, { to: city.did }),
    ]);
    const office = inOffice(city);
    const bind = honoured(binds, office).get("bind");
    const now = ctx.clock.now();
    page.set({
      events: events.filter((e) => e.standing === "on" && e.body.end > now),
      picked: [...honoured(picks, office)].filter(([, body]) => body.send).map(([key]) => key),
      ...(keepDraft ? {} : { draft: { group: bind?.group ?? "", on: bind?.on ?? false } }),
    });
  };

  const save = (page: Page<State>): void => {
    const { draft } = page.state;
    page.run(async () => {
      await Binds.put(ctx.store, { key: "bind", to: ctx.city.now().did, body: { group: draft.group.trim(), on: draft.on } });
      await load(page);
      page.set({ saved: true });
    });
  };

  const pick = (page: Page<State>, event: Happening, send: boolean): void =>
    page.run(async () => {
      await Picks.put(ctx.store, { key: event.ref, to: ctx.city.now().did, body: { send } });
      await load(page, true);
    });

  const board = (page: Page<State>): ui.View => {
    const { draft, events, picked } = page.state;
    const zone = ctx.clock.zone();
    const edit = (patch: Partial<State["draft"]>): void => page.set({ draft: { ...draft, ...patch }, saved: false });
    return ui.page(
      { title: "Social Layer", sub: ctx.city.now().label },
      ui.section(
        "连接",
        ui.form(
          ui.field(
            "群组",
            ui.input(draft.group, (group) => edit({ group })),
          ),
          ui.toggle("开启", draft.on, (on) => edit({ on })),
          ui.actions(
            page.state.saved && ui.note("已保存。", "ok"),
            ui.button("保存", () => save(page), { tone: "accent", disabled: page.busy || draft.group.trim() === "" }),
          ),
        ),
      ),
      ui.section(
        "活动",
        ctx["svc.sola"] === undefined && ui.needs("Social Layer"),
        events.length === 0
          ? ui.empty(page.busy ? "正在读取…" : "没有将要举行的活动。")
          : ui.list(
              ...events.map((e) => {
                const send = picked.includes(e.ref);
                return ui.row({
                  title: e.body.title,
                  sub: moment(e.body.start, zone),
                  end: [send ? ui.chip("等待发送", "warn") : ui.chip("不发送"), ui.toggle("发送", send, (next) => pick(page, e, next))],
                });
              }),
            ),
      ),
    );
  };

  definePage<State>(ctx, {
    state: { events: [], picked: [], draft: { group: "", on: false }, saved: false },
    load,
    render: (page) => (mine(ctx.city.now()) ? board(page) : ui.page({ title: "Social Layer" }, ui.empty("只有协调者和策展人能设置发送。"))),
  });
}
