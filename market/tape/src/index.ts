// 录制: takes of the city's events. The record types are in records.ts.
// Where the page draws views (packages/ui), 录制 is V0.2's recorder, handed
// what deck.ts reads; elsewhere it is the page below.

import {
  type AppContext,
  definePage,
  type Grants,
  type Happening,
  Materials,
  moment,
  newKey,
  PAGE_SERVICES,
  type Page,
  readCalendar,
  readV02,
  ref,
  ui,
} from "@pol/app-kit";
import { deckOf, SETTING } from "./deck.ts";
import { archiveKey, type Mark, Marks, mmss, type Take, Takes } from "./records.ts";

export { Marks, Parts, Takes, Texts } from "./records.ts";

export const name = "tape";
// The city's speech-to-text service is optional: without it the recorder records, and says transcription is off.
export const inject = { required: [...PAGE_SERVICES, "data", "files"], optional: ["svc.stt"] } as const;
export const grants: Grants = {
  keys: { types: ["tape/take", "tape/mark", "tape/part", "tape/text", "arc/item", "arc/file"] },
  data: { read: [SETTING], write: [SETTING] },
  files: { write: ["audio/*", "image/*"] },
};

type Ctx = AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>;

interface State {
  takes: Take[];
  marks: Mark[];
  events: Happening[];
  /** Keys of this person's archive items: which of their takes are already there. */
  archived: Set<string>;
  draft: { event: string; title: string };
  mark: string;
}

const takeRef = (take: Take): string => ref(take.by, take.key);

/** Said on a take the city keeps from V0.2 for a recorder who has not signed it again. */
export const ARCHIVED = "这次录制来自旧版，录制的人还没有升级，暂时不能修改";

export function apply(ctx: Ctx): void {
  ctx.slots.show("tape", deckOf(ctx));

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    const to = city.did;
    // What the city keeps from V0.2 (kinds/v02.ts): takes of recorders who have not signed theirs again, read-only.
    const v02 = await readV02(ctx.store, to, ["ev/*", "tape/take", "tape/mark"]);
    const [takes, marks, events, mine] = await Promise.all([
      Takes.list(ctx.store, { to }),
      Marks.list(ctx.store, { to }),
      readCalendar(ctx.store, city, v02),
      city.me === undefined ? [] : Materials.list(ctx.store, { to, by: city.me }),
    ]);
    // A take counts from a resident; one the city keeps from V0.2 stands as V0.2 showed it. Its event is where it is now.
    const counted = v02
      .with(Takes, takes)
      .filter((t) => t.archived === true || city.residents.includes(t.by))
      .map((t) => ({ ...t, body: { ...t.body, event: v02.here(t.body.event) } }));
    const recorder = new Map(counted.map((t) => [takeRef(t), v02.links.did(t.by)]));
    page.set({
      takes: counted,
      marks: v02
        .with(Marks, marks)
        .map((m) => ({ ...m, body: { ...m.body, take: v02.here(m.body.take) } }))
        .filter((m) => recorder.get(m.body.take) === v02.links.did(m.by))
        .sort((a, b) => a.body.at - b.body.at),
      events,
      archived: new Set(mine.map((i) => i.key)),
    });
  };

  /** Writes, then reads again. */
  const act = (page: Page<State>, work: (to: string, now: number) => Promise<void>): void =>
    page.run(async () => {
      await work(ctx.city.now().did, ctx.clock.now());
      await load(page);
    });

  const on = (page: Page<State>): Happening[] => page.state.events.filter((e) => e.standing === "on");
  const eventName = (page: Page<State>, take: Take): string =>
    page.state.events.find((e) => e.ref === take.body.event)?.body.title ?? "已不在日历上的活动";
  const length = (take: Take): number => (take.body.end ?? ctx.clock.now()) - take.body.start;

  const begin = (page: Page<State>, event: Happening): void => {
    const title = page.state.draft.title.trim() || event.body.title;
    act(page, async (to, now) => {
      const key = newKey(now, title);
      await Takes.put(ctx.store, { key, to, body: { event: event.ref, title, start: now } });
      page.set({ draft: { event: "", title: "" } });
      page.go(`t/${ref(ctx.city.now().me ?? "", key)}`);
    });
  };

  const addMark = (page: Page<State>, take: Take): void => {
    const text = page.state.mark.trim();
    act(page, async (to, now) => {
      await Marks.put(ctx.store, { key: newKey(now, text), to, body: { take: takeRef(take), at: now - take.body.start, text } });
      page.set({ mark: "" });
    });
  };

  const toArchive = (page: Page<State>, take: Take, marks: readonly Mark[]): void =>
    act(page, (to) =>
      Materials.put(ctx.store, {
        key: archiveKey(take.key),
        to,
        body: {
          kind: "note",
          title: take.body.title,
          text: [
            `${moment(take.body.start, ctx.clock.zone())} · 时长 ${mmss(length(take))}`,
            ...marks.map((m) => `${mmss(m.body.at)} ${m.body.text ?? "重点"}`),
          ].join("\n\n"),
          event: take.body.event,
          tags: ["录制"],
        },
      }),
    );

  const fresh = (page: Page<State>): ui.View => {
    const { draft } = page.state;
    const events = on(page);
    const event = events.find((e) => e.ref === draft.event) ?? events[0];
    return ui.page(
      { title: "新录制", back: () => page.go("") },
      event === undefined
        ? ui.empty(page.busy ? "正在读取…" : "日历上没有可录的活动。")
        : ui.form(
            ui.field(
              "活动",
              ui.select(
                events.map((e) => [e.ref, e.body.title] as const),
                event.ref,
                (picked) => page.set({ draft: { ...draft, event: picked } }),
              ),
            ),
            ui.field(
              "标题",
              ui.input(draft.title, (title) => page.set({ draft: { ...draft, title } }), { placeholder: event.body.title }),
            ),
            ui.actions(ui.button("开始", () => begin(page, event), { tone: "accent", disabled: page.busy })),
          ),
    );
  };

  const one = (page: Page<State>, id: string): ui.View => {
    const take = page.state.takes.find((t) => takeRef(t) === id);
    if (!take) return ui.page({ title: "录制", back: () => page.go("") }, ui.empty(page.busy ? "正在读取…" : "这次录制不在了。"));
    const mine = take.by === ctx.city.now().me;
    const running = take.body.end === undefined;
    const marks = page.state.marks.filter((m) => m.body.take === id);
    const archived = page.state.archived.has(archiveKey(take.key));
    return ui.page(
      {
        title: take.body.title,
        sub: eventName(page, take),
        back: () => page.go(""),
        actions:
          mine &&
          running &&
          ui.button("结束", () => act(page, (to, now) => Takes.put(ctx.store, { key: take.key, to, body: { ...take.body, end: now } })), {
            tone: "ghost",
            disabled: page.busy,
          }),
      },
      take.archived === true && ui.note(`${ARCHIVED}。`),
      ui.stats(ui.stat(mmss(length(take)), running ? "进行中" : "时长"), ui.stat(marks.length, "标记")),
      ui.facts(["录制", ui.who(take.by)], ["开始", moment(take.body.start, ctx.clock.zone())]),
      mine &&
        running &&
        ui.section("录音", ui.actions(ui.button("录音", () => {}, { disabled: true, icon: "a-wave" })), ui.needs("录音与文件")),
      ui.section(
        "标记",
        mine &&
          running &&
          ui.form(
            ui.input(page.state.mark, (mark) => page.set({ mark }), { placeholder: "此刻的重点" }),
            ui.actions(
              ui.button("标记", () => addMark(page, take), { tone: "accent", disabled: page.busy || page.state.mark.trim() === "" }),
            ),
          ),
        marks.length === 0
          ? ui.empty("还没有标记。")
          : ui.list(...marks.map((m) => ui.row({ lead: ui.chip(mmss(m.body.at)), title: m.body.text ?? "重点" }))),
      ),
      ui.section("转写", ui.needs("转写")),
      mine &&
        !running &&
        (archived
          ? ui.note("已收入档案馆。", "ok")
          : ui.actions(
              ui.button("收入档案馆", () => toArchive(page, take, marks), { tone: "accent", disabled: page.busy, icon: "a-book" }),
            )),
    );
  };

  const rows = (page: Page<State>, takes: readonly Take[]): ui.View =>
    ui.list(
      ...takes.map((t) =>
        ui.row({
          title: t.body.title,
          sub: [eventName(page, t), " · ", ui.who(t.by)],
          end:
            t.archived === true
              ? [ui.chip("旧版"), " ", mmss(length(t))]
              : t.body.end === undefined
                ? ui.chip("进行中", "accent")
                : mmss(length(t)),
          onClick: () => page.go(`t/${takeRef(t)}`),
        }),
      ),
    );

  const home = (page: Page<State>): ui.View => {
    const city = ctx.city.now();
    const mine = page.state.takes.filter((t) => t.by === city.me);
    const others = page.state.takes.filter((t) => t.by !== city.me);
    return ui.page(
      {
        title: "录制",
        sub: `${city.label} · ${page.state.takes.length} 次录制`,
        actions: city.resident && ui.button("新录制", () => page.go("new"), { tone: "accent", icon: "i-plus" }),
      },
      page.state.takes.length === 0 && ui.empty(page.busy ? "正在读取…" : "还没有录制。"),
      mine.length > 0 && ui.section("我的", rows(page, mine)),
      others.length > 0 && ui.section("其他人的", rows(page, others)),
    );
  };

  definePage<State>(ctx, {
    state: { takes: [], marks: [], events: [], archived: new Set(), draft: { event: "", title: "" }, mark: "" },
    load,
    render: (page) => (page.path[0] === "new" ? fresh(page) : page.path[0] === "t" ? one(page, page.path.slice(1).join("/")) : home(page)),
  });
}
