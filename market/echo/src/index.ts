// 回声: what came of the city's events, for its coordinators: how many signed
// up, how many the host saw there, how many archive items an event has. The
// page below signs nothing: it reads the shared calendar (ev/*) and archive
// (arc/*), whose offices are judged there. The
// page itself is drawn only for someone who holds the coordinator office now.
// Where the page draws views (packages/ui), 回声 is V0.2's echo (echo.ts),
// which also keeps the app's own records (echo/cat, echo/plan).

import {
  type AppContext,
  definePage,
  type Grants,
  type Happening,
  type Item,
  type Material,
  moment,
  PAGE_SERVICES,
  type Page,
  readArchive,
  readCalendar,
  readV02,
  ui,
} from "@pol/app-kit";
import { echoOf } from "./echo.ts";

export const name = "echo";
// The city's AI writes the web queries a coordinator previews; without it the rest works and says so.
export const inject = { required: [...PAGE_SERVICES, "data"], optional: ["svc.ai"] } as const;
export const grants: Grants = {
  keys: { types: ["echo/cat", "echo/plan", "arc/item", "arc/hide"] },
  data: { read: ["echo/pref", "echo/note"], write: ["echo/pref", "echo/note"] },
};

type Ctx = AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>;

interface State {
  events: Happening[];
  items: Item<Material>[];
}

/** Who the host saw at an event, each once. */
const came = (event: Happening): string[] => [...new Set(event.seen)];

/** The share of those signed up who came; undefined when nobody signed up. */
export const rate = (event: Happening): number | undefined =>
  event.joined.length === 0 ? undefined : Math.min(1, came(event).length / event.joined.length);

const percent = (share: number | undefined): string => (share === undefined ? "—" : `${Math.round(share * 100)}%`);

export function apply(ctx: Ctx): void {
  // Where the page draws views (packages/ui), 回声 is V0.2's echo; elsewhere it is the page below. The same api
  // draws its block on an event's page (echo.event, the place events.echo).
  const api = echoOf(ctx);
  ctx.views.show("echo.event", api);
  ctx.views.show("echo", api);

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    if (!city.roles.includes("coordinator")) return;
    // What the city keeps from V0.2 is read once, for the calendar and the archive both (kinds/v02.ts).
    const v02 = await readV02(ctx.store, city.did, ["ev/*", "arc/item"]);
    const [events, items] = await Promise.all([readCalendar(ctx.store, city, v02), readArchive(ctx.store, city, v02)]);
    page.set({ events: events.filter((e) => e.standing === "on").reverse(), items });
  };

  const itemsOf = (page: Page<State>, event: Happening): number => page.state.items.filter((i) => i.body.event === event.ref).length;

  const detail = (page: Page<State>, event: Happening | undefined): ui.View => {
    const back = (): void => page.go("");
    if (!event) return ui.page({ title: "回声", back }, ui.empty(page.busy ? "正在读取…" : "没有这场活动。"));
    const seen = came(event);
    const joined = new Set(event.joined);
    return ui.page(
      { title: event.body.title, sub: moment(event.body.start, ctx.clock.zone()), back },
      ui.stats(
        ui.stat(event.joined.length, "报名"),
        ui.stat(seen.length, "到场"),
        ui.stat(percent(rate(event)), "到场率"),
        ui.stat(itemsOf(page, event), "素材"),
      ),
      ui.section(
        "到场",
        seen.length === 0
          ? ui.empty("还没有人到场。")
          : ui.list(...seen.map((did) => ui.row({ title: ui.who(did), end: !joined.has(did) && ui.chip("未报名") }))),
      ),
      ui.section("传播", ui.needs("传播追踪")),
    );
  };

  const overview = (page: Page<State>): ui.View => {
    const { events } = page.state;
    const zone = ctx.clock.zone();
    const sum = (count: (event: Happening) => number): number => events.reduce((n, e) => n + count(e), 0);
    return ui.page(
      { title: "回声", sub: ctx.city.now().label },
      ui.stats(
        ui.stat(events.length, "活动"),
        ui.stat(
          sum((e) => e.joined.length),
          "报名",
        ),
        ui.stat(
          sum((e) => came(e).length),
          "到场",
        ),
        ui.stat(
          sum((e) => itemsOf(page, e)),
          "素材",
        ),
      ),
      events.length === 0
        ? ui.empty(page.busy ? "正在读取…" : "还没有通过的活动。")
        : ui.list(
            ...events.map((e) =>
              ui.row({
                title: e.body.title,
                sub: [moment(e.body.start, zone), ` · 到场 ${came(e).length} / 报名 ${e.joined.length}`, ui.meter(rate(e) ?? 0)],
                onClick: () => page.go(`e/${e.ref}`),
              }),
            ),
          ),
    );
  };

  definePage<State>(ctx, {
    state: { events: [], items: [] },
    load,
    render: (page) => {
      if (!ctx.city.now().roles.includes("coordinator")) return ui.page({ title: "回声" }, ui.empty("只有协调者能看活动统计。"));
      if (page.path[0] !== "e") return overview(page);
      const id = page.path.slice(1).join("/");
      return detail(
        page,
        page.state.events.find((e) => e.ref === id),
      );
    },
  });
}
