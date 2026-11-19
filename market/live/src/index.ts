// 现场: what the room thinks while an event runs. The record types are in
// records.ts. Where the page draws views (packages/ui), 现场 is V0.2's live
// page, handed what it reads by room.ts; elsewhere it is the page below.

import {
  type AppContext,
  ago,
  definePage,
  type Grants,
  type Happening,
  type Item,
  newKey,
  PAGE_SERVICES,
  type Page,
  readCalendar,
  ref,
  span,
  ui,
} from "@pol/app-kit";
import { Hides, Leans, type Say, Says } from "./records.ts";
import { roomOf } from "./room.ts";

export { Hides, Leans, type Say, Says } from "./records.ts";

export const name = "live";
// The city's AI summarises the room; without it the room works and says the summary is off.
export const inject = { required: PAGE_SERVICES, optional: ["svc.ai"] } as const;
// arc/item: a host puts the room's thoughts into the archive under the event (V0.2's 收入档案馆).
// live/view: the room's views, signed by the moderator whose device asked the city's AI.
export const grants: Grants = { keys: { types: ["live/say", "live/lean", "live/hide", "live/view", "arc/item"] } };

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], "svc.ai">;
type Sort = "new" | "top";

interface State {
  events: Happening[];
  says: Item<Say>[];
  leans: Item<object>[];
  hides: Item<object>[];
  draft: string;
  sort: Sort;
}

export function apply(ctx: Ctx): void {
  const live = roomOf(ctx);
  // What V0.2's live put into other apps' pages: the event page's 想法 and 现场 (after it ends), and a line in 策展's review.
  ctx.slots.show("live.says", live);
  ctx.slots.show("live.recap", live);
  ctx.slots.show("live.review", live);
  ctx.slots.show("live", live);

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    const to = city.did;
    const [events, says, leans, hides] = await Promise.all([
      readCalendar(ctx.store, city),
      Says.list(ctx.store, { to }),
      Leans.list(ctx.store, { to }),
      Hides.list(ctx.store, { to }),
    ]);
    const residents = new Set(city.residents);
    page.set({ events, says: says.filter((say) => residents.has(say.by)), leans, hides });
  };

  const write = (page: Page<State>, work: () => Promise<void>): void =>
    page.run(async () => {
      await work();
      await load(page);
    });

  /** Who may hide in this event: its host, and whoever reviews the calendar now. */
  const mayHide = (event: Happening): Set<string> => {
    const { holders } = ctx.city.now();
    return new Set([event.host, ...holders.curator, ...holders.coordinator]);
  };

  const say = (page: Page<State>, event: Happening): void => {
    const text = page.state.draft.trim();
    write(page, async () => {
      await Says.put(ctx.store, { key: newKey(ctx.clock.now(), text), to: ctx.city.now().did, body: { event: event.ref, text } });
      page.set({ draft: "" });
    });
  };

  const room = (page: Page<State>, event: Happening): ui.View => {
    const city = ctx.city.now();
    const now = ctx.clock.now();
    const zone = ctx.clock.zone();
    const to = city.did;
    const { state } = page;
    const me = city.me ?? "";
    const moderators = mayHide(event);
    const moderating = moderators.has(me);
    const said = state.says
      .filter((item) => item.body.event === event.ref)
      .map((item) => {
        const id = ref(item.by, item.key);
        const leaned = state.leans.filter((lean) => lean.key === id).map((lean) => lean.by);
        const hiders = state.hides.filter((hide) => hide.key === id && moderators.has(hide.by)).map((hide) => hide.by);
        return { item, id, leaned, hidden: hiders.length > 0, hiddenByMe: hiders.includes(me) };
      })
      // A hidden thought stays on the page only for those who can restore it and for its writer.
      .filter((x) => !x.hidden || moderating || x.item.by === me)
      .sort((a, b) => (state.sort === "top" ? b.leaned.length - a.leaned.length : 0) || b.item.at - a.item.at);
    const draft = state.draft.trim();

    return ui.page(
      { title: event.body.title, sub: span(event.body.start, event.body.end, zone), back: () => page.go("") },
      ui.section("全场观点", ui.needs("AI")),
      city.resident
        ? ui.form(
            ui.field(
              "想法",
              ui.textarea(state.draft, (text) => page.set({ draft: text }), "此刻在想什么"),
              `${state.draft.length} / 280`,
            ),
            ui.actions(
              ui.button("发表", () => say(page, event), {
                tone: "accent",
                disabled: page.busy || draft === "" || state.draft.length > 280,
              }),
            ),
          )
        : ui.note("本城居民才能发表。"),
      said.length === 0
        ? ui.empty(page.busy ? "正在读取…" : "还没有人发表。")
        : [
            ui.choice(
              [
                ["new", "最新"],
                ["top", "最多赞同"],
              ] as const,
              state.sort,
              (sort) => page.set({ sort }),
            ),
            ui.grid(
              ...said.map(({ item, id, leaned, hidden, hiddenByMe }) => {
                const mine = leaned.includes(me);
                return ui.card({
                  meta: [hidden && ui.chip("已隐藏", "warn"), " ", ago(item.at, now, zone)],
                  body: ui.prose(item.body.text),
                  foot: [
                    ui.who(item.by),
                    ui.button(
                      `${mine ? "已赞同" : "赞同"} ${leaned.length}`,
                      () =>
                        write(page, () =>
                          mine ? Leans.remove(ctx.store, { key: id, to }) : Leans.put(ctx.store, { key: id, to, body: {} }),
                        ),
                      { tone: mine ? "accent" : "plain", small: true, disabled: page.busy },
                    ),
                    item.by === me &&
                      ui.button("撤下", () => write(page, () => Says.remove(ctx.store, { key: item.key, to })), {
                        tone: "ghost",
                        small: true,
                      }),
                    // Someone else's hide is theirs to remove; mine I can take back.
                    moderating &&
                      !hidden &&
                      ui.button("隐藏", () => write(page, () => Hides.put(ctx.store, { key: id, to, body: {} })), {
                        tone: "ghost",
                        small: true,
                      }),
                    hiddenByMe &&
                      ui.button("恢复", () => write(page, () => Hides.remove(ctx.store, { key: id, to })), { tone: "ghost", small: true }),
                  ],
                });
              }),
            ),
          ],
    );
  };

  const events = (page: Page<State>): ui.View => {
    const now = ctx.clock.now();
    const zone = ctx.clock.zone();
    const open = page.state.events.filter((event) => event.standing === "on" && event.body.end > now);
    return ui.page(
      { title: "现场", sub: "进行中和将开始的活动" },
      open.length === 0
        ? ui.empty(page.busy ? "正在读取…" : "现在没有活动。")
        : ui.list(
            ...open.map((event) =>
              ui.row({
                title: event.body.title,
                sub: [span(event.body.start, event.body.end, zone), event.body.place !== "" && ` · ${event.body.place}`],
                end: event.body.start <= now && ui.chip("进行中", "ok"),
                onClick: () => page.go(`e/${event.ref}`),
              }),
            ),
          ),
    );
  };

  definePage<State>(ctx, {
    state: { events: [], says: [], leans: [], hides: [], draft: "", sort: "new" },
    load,
    render: (page) => {
      if (page.path[0] !== "e") return events(page);
      const id = page.path.slice(1).join("/");
      const event = page.state.events.find((e) => e.ref === id && e.standing === "on");
      return event
        ? room(page, event)
        : ui.page({ title: "现场", back: () => page.go("") }, ui.empty(page.busy ? "正在读取…" : "没有这个活动。"));
    },
  });
}
