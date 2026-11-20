// 策展: where curators and coordinators review the city's events and keep its
// list of usual places.
//
//   ev/review, ev/hosts, ev/trash  shared (kinds/events.ts): reviews, host
//              lists, and taking an event off every app or putting it back
//   ev/places  策展's own (records.ts): the city's usual places
//
// Offices are judged where records are read: readCalendar counts a review only
// from someone in office now, and the places shown are the newest ev/places
// signed by someone in office now. Anyone else sees one line and no records.
//
// Where the page draws views (packages/ui), 策展 is V0.2's curate, fed by
// desk.ts; elsewhere it is the page below.

import {
  type AppContext,
  definePage,
  type Grants,
  type Happening,
  PAGE_SERVICES,
  type Page,
  Reviews,
  readCalendar,
  span,
  ui,
} from "@pol/app-kit";
import { deskOf } from "./desk.ts";
import { Places } from "./records.ts";

export const name = "curate";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["ev/review", "ev/places", "ev/trash", "ev/hosts"] } };

export { Places } from "./records.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;
type Tab = "pending" | "on" | "declined";

interface State {
  events: Happening[];
  places: readonly string[];
  tab: Tab;
  /** The ref of the event whose decline form is open. */
  declining: string | undefined;
  why: string;
  place: string;
}

const TABS = [
  ["pending", "待审"],
  ["on", "日历"],
  ["declined", "已退回"],
] as const;

const EMPTY: Record<Tab, string> = { pending: "没有待审的活动。", on: "日历上还没有活动。", declined: "没有退回的活动。" };

export function apply(ctx: Ctx): void {
  const desk = deskOf(ctx);
  // The tile's count (V0.2's os.waiting), then the page (the shell draws the first in its overlay, so it counts on every page).
  ctx.views.show("curate.tile", desk);
  ctx.views.show("curate.links", desk);
  ctx.views.show("curate.today", desk);
  ctx.views.show("curate", desk);

  const inOffice = (): boolean => {
    const { roles } = ctx.city.now();
    return roles.includes("curator") || roles.includes("coordinator");
  };

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    if (!inOffice()) return;
    const holders = new Set([...city.holders.curator, ...city.holders.coordinator]);
    const [events, lists] = await Promise.all([readCalendar(ctx.store, city), Places.list(ctx.store, { to: city.did, key: "list" })]);
    page.set({ events, places: lists.find((l) => holders.has(l.by))?.body.places ?? [] });
  };

  const review = (page: Page<State>, event: Happening, ok: boolean): void => {
    const why = page.state.why.trim();
    page.run(async () => {
      await Reviews.put(ctx.store, {
        key: event.ref,
        to: ctx.city.now().did,
        body: ok || why === "" ? { ok } : { ok, why },
      });
      page.set({ declining: undefined, why: "" });
      await load(page);
    });
  };

  const savePlaces = (page: Page<State>, places: readonly string[]): void =>
    page.run(async () => {
      await Places.put(ctx.store, { key: "list", to: ctx.city.now().did, body: { places } });
      page.set({ place: "" });
      await load(page);
    });

  const eventCard = (page: Page<State>, event: Happening): ui.View => {
    const { body } = event;
    const open = page.state.declining === event.ref;
    const approve = ui.button("通过", () => review(page, event, true), { tone: "accent", small: true, disabled: page.busy });
    const decline = ui.button("退回", () => page.set({ declining: event.ref, why: "" }), { tone: "ghost", small: true });
    return ui.card({
      meta: [span(body.start, body.end, ctx.clock.zone()), body.place !== "" && ` · ${body.place}`],
      title: body.title,
      body: [
        body.about !== "" && ui.prose(body.about),
        event.standing === "declined" && ui.note(event.why ? `退回理由：${event.why}` : "退回时没有写理由。", "warn"),
        open &&
          ui.form(
            ui.field(
              "理由",
              ui.textarea(page.state.why, (why) => page.set({ why }), "可不填"),
            ),
            ui.actions(
              ui.button("取消", () => page.set({ declining: undefined, why: "" }), { tone: "ghost", small: true }),
              ui.button("确认退回", () => review(page, event, false), { tone: "bad", small: true, disabled: page.busy }),
            ),
          ),
      ],
      foot: [ui.who(event.host), !open && ui.actions(event.standing !== "declined" && decline, event.standing !== "on" && approve)],
    });
  };

  const board = (page: Page<State>): ui.View => {
    const now = ctx.clock.now();
    const { tab, events } = page.state;
    const on = events.filter((e) => e.standing === "on");
    const shown: Record<Tab, Happening[]> = {
      pending: events.filter((e) => e.standing === "pending"),
      // Upcoming first, soonest at the top; then what has ended, latest first.
      on: [...on.filter((e) => e.body.end >= now), ...on.filter((e) => e.body.end < now).reverse()],
      declined: events.filter((e) => e.standing === "declined"),
    };
    return ui.page(
      {
        title: "策展",
        sub: `待审 ${shown.pending.length} · 日历 ${on.length} · 已退回 ${shown.declined.length}`,
        actions: ui.button("地点", () => page.go("places"), { icon: "a-pin" }),
      },
      ui.tabs(TABS, tab, (key) => page.set({ tab: key, declining: undefined, why: "" })),
      shown[tab].length === 0
        ? ui.empty(page.busy ? "正在读取…" : EMPTY[tab])
        : ui.grid(...shown[tab].map((event) => eventCard(page, event))),
    );
  };

  const places = (page: Page<State>): ui.View => {
    const { places: kept, place } = page.state;
    const next = place.trim();
    return ui.page(
      { title: "地点", sub: "办活动时常用的地点", back: () => page.go("") },
      ui.form(
        ui.field(
          "新地点",
          ui.input(place, (value) => page.set({ place: value }), { placeholder: "如：一楼客厅" }),
        ),
        ui.actions(
          ui.button("添加", () => savePlaces(page, [...kept, next]), {
            tone: "accent",
            disabled: page.busy || next === "" || next.length > 120 || kept.includes(next),
          }),
        ),
      ),
      kept.length === 0
        ? ui.empty(page.busy ? "正在读取…" : "还没有常用地点。")
        : ui.list(
            ...kept.map((p) =>
              ui.row({
                lead: ui.icon("a-pin"),
                title: p,
                end: ui.button(
                  "移除",
                  () =>
                    savePlaces(
                      page,
                      kept.filter((x) => x !== p),
                    ),
                  { tone: "ghost", small: true, disabled: page.busy },
                ),
              }),
            ),
          ),
    );
  };

  definePage<State>(ctx, {
    state: { events: [], places: [], tab: "pending", declining: undefined, why: "", place: "" },
    load,
    render: (page) => {
      if (!inOffice()) return ui.page({ title: "策展" }, ui.empty("只有策展人和协调者能用。"));
      return page.path[0] === "places" ? places(page) : board(page);
    },
  });
}
