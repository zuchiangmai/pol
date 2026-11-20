// 广场: what the city's events left behind. Each event that is on and has
// begun is a section with the archive's notes and links that name it.
//
//   plaza/show  by a curator or coordinator, to the city; key: the event's
//               ref; body {}. Removing it un-shows the event.
//
// It reads ev/* and arc/* through the shared kinds and signs only plaza/show.
// Offices are judged where records are read: a plaza/show counts only from
// someone in office now. While none counts, every event with material is
// presented; once one does, only the shown events are. Curators and
// coordinators also see what is not presented, and choose.

import {
  type AppContext,
  day,
  definePage,
  type Grants,
  type Happening,
  type Item,
  type Material,
  PAGE_SERVICES,
  type Page,
  readArchive,
  readCalendar,
  readV02,
  record,
  s,
  safeUrl,
  ui,
  v,
} from "@pol/app-kit";
import { plazaOf } from "./feed.ts";

export const name = "plaza";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["plaza/show"] } };

export const Shows = record("plaza/show", s.object({}));

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

interface State {
  /** Events that are on and have begun, newest first. */
  events: Happening[];
  /** The archive's items by the ref of the event they name. */
  materials: Record<string, Item<Material>[]>;
  /** The refs shown by someone in office, with who showed each. */
  shown: Record<string, string[]>;
}

export function apply(ctx: Ctx): void {
  // Where the page draws views (packages/ui), 广场 is V0.2's wall; elsewhere it is the page below.
  ctx.views.show("plaza", plazaOf(ctx, Shows));

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    const now = ctx.clock.now();
    // What the city keeps from V0.2 is read once, for the calendar and the archive both (kinds/v02.ts).
    const v02 = await readV02(ctx.store, city.did, ["ev/*", "arc/item"]);
    const [calendar, archive, shows] = await Promise.all([
      readCalendar(ctx.store, city, v02),
      readArchive(ctx.store, city, v02),
      Shows.list(ctx.store, { to: city.did }),
    ]);
    const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
    const materials: State["materials"] = {};
    for (const item of archive) {
      const of = item.body.event;
      if (of !== undefined) materials[of] = [...(materials[of] ?? []), item];
    }
    const shown: State["shown"] = {};
    for (const show of shows) {
      if (inOffice.has(show.by)) shown[show.key] = [...(shown[show.key] ?? []), show.by];
    }
    page.set({
      events: calendar.filter((e) => e.standing === "on" && e.body.start <= now).sort((a, b) => b.body.start - a.body.start),
      materials,
      shown,
    });
  };

  const setShown = (page: Page<State>, event: Happening, show: boolean): void =>
    page.run(async () => {
      const input = { key: event.ref, to: ctx.city.now().did };
      await (show ? Shows.put(ctx.store, { ...input, body: {} }) : Shows.remove(ctx.store, input));
      await load(page);
    });

  const material = (item: Item<Material>): ui.View => {
    const href = item.body.kind === "link" && item.body.url !== undefined ? safeUrl(item.body.url) : undefined;
    const text = item.body.text ?? "";
    return ui.card({
      meta: item.body.kind === "link" ? "链接" : "笔记",
      title: href === undefined ? item.body.title : v("a", { href }, item.body.title),
      body: text.trim() !== "" && ui.prose(text),
      foot: ui.who(item.by),
    });
  };

  definePage<State>(ctx, {
    state: { events: [], materials: {}, shown: {} },
    load,
    render: (page) => {
      const city = ctx.city.now();
      const zone = ctx.clock.zone();
      const { events, materials, shown } = page.state;
      const mayChoose = city.roles.includes("curator") || city.roles.includes("coordinator");
      const chosen = Object.keys(shown).length > 0;
      const presented = (e: Happening): boolean => (chosen ? e.ref in shown : (materials[e.ref] ?? []).length > 0);
      const visible = events.filter((e) => mayChoose || presented(e));
      return ui.page(
        { title: "广场", sub: `${city.label} · 活动留下的素材` },
        mayChoose && !chosen && events.length > 0 && ui.note("还没有选定：有素材的活动都呈现。"),
        visible.length === 0 && ui.empty(page.busy ? "正在读取…" : "还没有活动留下素材。"),
        ...visible.map((e) => {
          const items = materials[e.ref] ?? [];
          const mine = (shown[e.ref] ?? []).some((by) => by === city.me);
          return ui.section(
            e.body.title,
            v("p", {}, v("small", {}, day(e.body.start, zone), e.body.place !== "" && ` · ${e.body.place}`)),
            mayChoose &&
              ui.actions(
                ui.chip(presented(e) ? "呈现中" : "未呈现", presented(e) ? "ok" : "plain"),
                mine
                  ? ui.button("不呈现", () => setShown(page, e, false), { tone: "ghost", small: true, disabled: page.busy })
                  : !(e.ref in shown) && ui.button("呈现", () => setShown(page, e, true), { small: true, disabled: page.busy }),
              ),
            items.length === 0 ? ui.note("还没有素材。") : ui.grid(...items.map(material)),
          );
        }),
      );
    },
  });
}
