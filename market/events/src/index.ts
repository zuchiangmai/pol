// 活动: the city's calendar. Record types (shared, packages/app-kit kinds/events.ts):
//   ev/event  by its host, to the city; key: the event's own key
//   ev/join   by who is coming, to the city; key: the event's ref
//   ev/seen   by the host, to the city; key: <event key>~<who>
// ev/review is only read: an event by someone not in office is pending until
// a curator or coordinator reviews it (in the 策展 app, or V0.2's view). Offices are judged
// where records are read: readCalendar counts a review only from someone in
// office now and a check-in only from the event's host; a pending or declined
// event is shown only to its host and to curators and coordinators.

import {
  type AppContext,
  definePage,
  type EventBody,
  Events,
  type Grants,
  type Happening,
  Joins,
  newKey,
  PAGE_SERVICES,
  type Page,
  readCalendar,
  ref,
  Seen,
  span,
  toInput,
  ui,
} from "@pol/app-kit";
import { eventsOf, MARKS, OPTIONAL, PREF } from "./api.ts";
import { check, type Draft, draftOf, emptyDraft } from "./draft.ts";

export const name = "events";
// Link cards, place suggestions and Social Layer are the city's, and only some of the page needs them.
// `keys` signs door tickets, which are never written (app-kit/ticket.ts).
export const inject = { required: [...PAGE_SERVICES, "data", "files", "keys"], optional: OPTIONAL } as const;
export const grants: Grants = {
  keys: { types: ["ev/event", "ev/edit", "ev/hosts", "ev/join", "ev/ok", "ev/seen", "ev/review", "ev/ticket"] },
  data: { read: [PREF, MARKS], write: [PREF, MARKS] },
  files: { write: ["image/*"] },
};

type Ctx = AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>;
type Tab = "soon" | "past" | "mine";

interface State {
  events: Happening[];
  tab: Tab;
  draft: Draft;
  /** The path the draft was started for: "new" or an event's ref. */
  draftFor: string | undefined;
  /** The ref of the event its host is being asked to confirm cancelling. */
  asking: string | undefined;
}

const TABS = [
  ["soon", "即将"],
  ["past", "已结束"],
  ["mine", "我的"],
] as const;
const NOTHING: Record<Tab, string> = { soon: "近期没有活动。", past: "还没有结束的活动。", mine: "你还没有主办或报名活动。" };
const STANDING = { pending: ["待审", "warn"], declined: ["已退回", "bad"], cancelled: ["已取消", "plain"] } as const;

const isFull = (e: Happening): boolean => e.body.cap !== undefined && e.joined.length >= e.body.cap;

export function apply(ctx: Ctx): void {
  // Where the page draws views (packages/ui), 活动 is V0.2's events; elsewhere it is the page below.
  const api = eventsOf(ctx);
  // The tile's count and dot, then the page (the shell draws the first in its overlay, so it counts on every page).
  ctx.views.show("events.tile", api);
  ctx.views.show("events", api);

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    page.set({ events: await readCalendar(ctx.store, city) });
  };

  /** Writes, then reads the calendar again. */
  const act = (page: Page<State>, work: (to: string) => Promise<void>): void =>
    page.run(async () => {
      await work(ctx.city.now().did);
      await load(page);
    });

  /** An event not yet on the calendar is its host's and the reviewers' to see. */
  const visible = (e: Happening): boolean => {
    const city = ctx.city.now();
    if (e.standing === "on" || e.standing === "cancelled" || e.host === city.me) return true;
    return city.me !== undefined && (city.holders.curator.includes(city.me) || city.holders.coordinator.includes(city.me));
  };

  const marks = (e: Happening): ui.View => {
    const standing = e.standing === "on" ? undefined : STANDING[e.standing];
    return [
      standing && ui.chip(standing[0], standing[1]),
      e.joined.includes(ctx.city.now().me ?? "") && ui.chip("已报名", "ok"),
      isFull(e) && ui.chip("已满"),
    ];
  };

  const calendar = (page: Page<State>): ui.View => {
    const city = ctx.city.now();
    const now = ctx.clock.now();
    const zone = ctx.clock.zone();
    const { tab } = page.state;
    const seen = page.state.events.filter(visible);
    const shown =
      tab === "soon"
        ? seen.filter((e) => e.body.end > now)
        : tab === "past"
          ? seen.filter((e) => e.body.end <= now).reverse()
          : seen.filter((e) => e.host === city.me || e.joined.includes(city.me ?? ""));
    return ui.page(
      {
        title: "活动",
        sub: city.label,
        actions: city.resident && ui.button("新建活动", () => page.go("new"), { tone: "accent", icon: "i-plus" }),
      },
      ui.tabs(TABS, tab, (key) => page.set({ tab: key })),
      shown.length === 0
        ? ui.empty(page.busy ? "正在读取…" : NOTHING[tab])
        : ui.list(
            ...shown.map((e) => {
              const date = toInput(e.body.start, zone);
              const when = span(e.body.start, e.body.end, zone);
              return ui.row({
                lead: ui.dateBlock(Number(date.slice(5, 7)), Number(date.slice(8, 10))),
                title: e.body.title,
                sub: e.body.place === "" ? when : `${e.body.place} · ${when}`,
                end: marks(e),
                onClick: () => page.go(`e/${e.ref}`),
              });
            }),
          ),
    );
  };

  const detail = (page: Page<State>, id: string): ui.View => {
    const city = ctx.city.now();
    const now = ctx.clock.now();
    const back = (): void => page.go("");
    const e = page.state.events.find((x) => x.ref === id && visible(x));
    if (!e) return ui.page({ title: "活动", back }, ui.empty(page.busy ? "正在读取…" : "没有这场活动。"));
    const { body } = e;
    const host = e.host === city.me;
    const live = e.standing !== "cancelled" && body.end > now;
    const open = e.standing === "on" && live;
    const joined = e.joined.includes(city.me ?? "");

    const signUp = !open
      ? null
      : joined
        ? ui.button("取消报名", () => act(page, (to) => Joins.remove(ctx.store, { key: e.ref, to })), { disabled: page.busy })
        : !city.resident
          ? ui.note("居民才能报名。")
          : isFull(e)
            ? ui.note("人数已满。")
            : ui.button("报名", () => act(page, (to) => Joins.put(ctx.store, { key: e.ref, to, body: {} })), {
                tone: "accent",
                disabled: page.busy,
              });

    const checkIn = (who: string): ui.View => {
      const came = e.seen.includes(who);
      const key = `${e.key}~${who}`;
      if (!host || e.standing !== "on") return came && ui.chip("已到场", "ok");
      return came
        ? [
            ui.chip("已到场", "ok"),
            ui.button("撤销", () => act(page, (to) => Seen.remove(ctx.store, { key, to })), { tone: "ghost", small: true }),
          ]
        : ui.button("签到", () => act(page, (to) => Seen.put(ctx.store, { key, to, body: { who } })), { small: true });
    };

    const cancel = (): void => {
      page.set({ asking: undefined });
      act(page, (to) => Events.put(ctx.store, { key: e.key, to, body: { ...body, cancelled: true } }));
    };

    return ui.page(
      {
        title: body.title,
        back,
        actions: host && live && ui.button("编辑", () => page.go(`edit/${e.ref}`)),
      },
      e.standing === "pending" && ui.note("等待审核，通过后公开。", "warn"),
      e.standing === "declined" && ui.note(e.why ? `已退回：${e.why}` : "已退回。", "bad"),
      e.standing === "cancelled" && ui.note("活动已取消。"),
      e.standing === "on" && !live && ui.note("活动已结束。"),
      ui.facts(
        ["时间", span(body.start, body.end, ctx.clock.zone())],
        body.place !== "" && ["地点", body.place],
        ["主办", ui.who(e.host)],
        ["人数", body.cap === undefined ? `${e.joined.length}` : `${e.joined.length}/${body.cap}`],
      ),
      body.about !== "" && ui.prose(body.about),
      signUp && ui.actions(signUp),
      ui.section(
        "名单",
        e.joined.length === 0
          ? ui.empty("还没有人报名。")
          : ui.list(...e.joined.map((who) => ui.row({ title: ui.who(who), end: checkIn(who) }))),
      ),
      host &&
        live &&
        (page.state.asking === e.ref
          ? ui.section(
              undefined,
              ui.note("取消后不能恢复。", "warn"),
              ui.actions(
                ui.button("不取消", () => page.set({ asking: undefined })),
                ui.button("确认取消", cancel, { tone: "bad", disabled: page.busy }),
              ),
            )
          : ui.actions(ui.button("取消活动", () => page.set({ asking: e.ref }), { tone: "ghost" }))),
    );
  };

  const form = (page: Page<State>, id: string | undefined): ui.View => {
    const city = ctx.city.now();
    const me = city.me;
    const zone = ctx.clock.zone();
    const title = id === undefined ? "新建活动" : "编辑活动";
    const back = (): void => page.go(id === undefined ? "" : `e/${id}`);
    const old = id === undefined ? undefined : page.state.events.find((x) => x.ref === id);
    if (!city.resident || me === undefined) return ui.page({ title, back }, ui.empty("居民才能新建活动。"));
    if (id !== undefined && (!old || old.host !== me || old.standing === "cancelled")) {
      return ui.page({ title, back }, ui.empty(page.busy ? "正在读取…" : "只有主办人能编辑。"));
    }
    // A draft belongs to the path it was started on; another path starts its own.
    if (page.state.draftFor !== (id ?? "new")) {
      page.set({ draft: old ? draftOf(old.body, zone) : emptyDraft(), draftFor: id ?? "new" });
    }
    const { draft } = page.state;
    const edit = (patch: Partial<Draft>): void => page.set({ draft: { ...draft, ...patch } });
    const checked = check(draft, zone);
    const save = (): void => {
      if (!("body" in checked)) return;
      const key = old?.key ?? newKey(ctx.clock.now(), checked.body.title);
      page.run(async () => {
        // What this form does not show (V0.2's run sheet, scope, list…) stays as it was.
        const body: Record<string, unknown> = { ...(old?.body ?? {}), ...checked.body };
        if (checked.body.cap === undefined) delete body.cap;
        await Events.put(ctx.store, { key, to: city.did, body: body as EventBody });
        page.set({ draftFor: undefined });
        page.go(`e/${ref(me, key)}`);
        await load(page);
      });
    };
    return ui.page(
      { title, back },
      ui.form(
        ui.field(
          "标题",
          ui.input(draft.title, (x) => edit({ title: x })),
        ),
        ui.field(
          "开始",
          ui.input(draft.start, (x) => edit({ start: x }), { type: "datetime-local" }),
        ),
        ui.field(
          "结束",
          ui.input(draft.end, (x) => edit({ end: x }), { type: "datetime-local" }),
        ),
        ui.field(
          "地点",
          ui.input(draft.place, (x) => edit({ place: x })),
        ),
        ui.field(
          "介绍",
          ui.textarea(draft.about, (x) => edit({ about: x })),
        ),
        ui.field(
          "人数上限",
          ui.input(draft.cap, (x) => edit({ cap: x }), { type: "number", placeholder: "不限" }),
        ),
        "error" in checked && checked.error !== undefined && ui.note(checked.error, "warn"),
        ui.actions(ui.button(id === undefined ? "发布" : "保存", save, { tone: "accent", disabled: page.busy || !("body" in checked) })),
      ),
    );
  };

  definePage<State>(ctx, {
    state: { events: [], tab: "soon", draft: emptyDraft(), draftFor: undefined, asking: undefined },
    load,
    render: (page) => {
      const [at, ...rest] = page.path;
      const id = rest.join("/");
      if (at === "new") return form(page, undefined);
      if (at === "edit" && id !== "") return form(page, id);
      if (at === "e" && id !== "") return detail(page, id);
      return calendar(page);
    },
  });
}
