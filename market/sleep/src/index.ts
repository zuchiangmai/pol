// 睡眠: a person's nights. A night (sleep/night: bed, wake, quality, note) is
// kept on this device only, through ctx.data, and is never signed. What can
// leave the device is a night's index, 0 to 100: a sleep/share record written
// to the city under the night's date, holding { index } and nothing else;
// removing it takes it back. Anyone can sign a sleep/share, so the city tab
// counts only those signed by residents: judged where the shares are read.
//
// Where the page draws views (packages/ui), 睡眠 is V0.2's sleep page
// (nights.ts): nights read from a health export, kept sealed on this device
// (sleep/import), shares that also carry V0.2's numbers, and comments on
// them (sleep/say). Elsewhere it is the page below.

import {
  type AppContext,
  clock,
  day,
  definePage,
  fromInput,
  type Grants,
  type Infer,
  local,
  PAGE_SERVICES,
  type Page,
  record,
  s,
  toInput,
  ui,
} from "@pol/app-kit";
import { SAY_MAX } from "@pol/app-kit/views/sleep";
import { type Imported, type KeptNight, type SayRecord, type ShareRecord, sleepOf } from "./nights.ts";

export const name = "sleep";
export const inject = [...PAGE_SERVICES, "data"] as const;
export const grants: Grants = {
  keys: { types: ["sleep/share", "sleep/say"] },
  data: { read: ["sleep/night", "sleep/import"], write: ["sleep/night", "sleep/import"] },
};

const NightValue = s.object({ bed: s.int(), wake: s.int(), quality: s.int(), note: s.optional(s.string(500)) });
export type Night = Infer<typeof NightValue>;
/** Kept under the date of the morning, such as "2026-11-18". */
export const Nights = local("sleep/night", NightValue);

// The index is all this page shares; V0.2's page also says the span, the day, the hours (as minutes) and regularity.
const ShareBody = s.object({
  index: s.int(),
  span: s.optional(s.oneOf("night", "week")),
  day: s.optional(s.string(10)),
  minutes: s.optional(s.int()),
  regular: s.optional(s.int()),
  nights: s.optional(s.int()),
});
export const Shares = record<ShareRecord>("sleep/share", ShareBody);

/** A comment on a share, to the city. */
export const Says = record<SayRecord>("sleep/say", s.object({ on: s.string(1200), text: s.text(SAY_MAX * 2) }));

const KeptNightValue = s.object({
  day: s.string(10),
  s: s.int(),
  e: s.int(),
  off: s.int(),
  src: s.string(500),
  asleep: s.int(),
  awake: s.int(),
  light: s.int(),
  deep: s.int(),
  rem: s.int(),
  eff: s.optional(s.int()),
  mid: s.int(),
  segs: s.array(s.array(s.int(), 3), 10_000),
});
/** The nights read from a health export, all under one key, sealed on this device like the rest of ctx.data. */
export const Imports = local<Imported>(
  "sleep/import",
  s.object({
    at: s.optional(s.int()),
    kind: s.optional(s.string(10)),
    n: s.optional(s.int()),
    nights: s.array<KeptNight>(KeptNightValue, 100_000),
  }),
);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const QUALITIES = [
  ["1", "1"],
  ["2", "2"],
  ["3", "3"],
  ["4", "4"],
  ["5", "5"],
] as const;

/** A night's index, 0 to 100: 70 for its length against 8 hours, 30 for its quality (1 to 5). */
export function sleepIndex(bed: number, wake: number, quality: number): number {
  const hours = Math.max(0, wake - bed) / HOUR;
  const q = Math.max(1, Math.min(5, quality));
  return Math.round(Math.min(1, hours / 8) * 70 + (q / 5) * 30);
}

const indexOf = (n: Night): number => sleepIndex(n.bed, n.wake, n.quality);

/** 7 小时 30 分, 7 小时, 45 分: as the view that came with pol writes a night's length. */
function length(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? (m ? `${h} 小时 ${m} 分` : `${h} 小时`) : `${m} 分`;
}

const mean = (values: readonly number[]): number => values.reduce((sum, x) => sum + x, 0) / values.length;

type Ctx = AppContext<(typeof inject)[number]>;

interface Draft {
  /** The date in the path this draft was made for. */
  for: string;
  date: string;
  bed: string;
  wake: string;
  quality: (typeof QUALITIES)[number][0];
  note: string;
}

interface State {
  tab: "mine" | "city";
  /** Newest first. */
  nights: { key: string; value: Night }[];
  /** The dates whose index I have shared. */
  shared: Set<string>;
  /** Residents who shared in the last 7 days, highest average first. */
  city: { by: string; index: number; nights: number }[];
  draft: Draft | undefined;
}

export function apply(ctx: Ctx): void {
  ctx.slots.show("sleep", sleepOf(ctx, { Shares, Says, Imports }));

  const dateOf = (at: number): string => toInput(at, ctx.clock.zone()).slice(0, 10);
  /** The first of the last 7 dates, today included. */
  const since = (): string => dateOf(ctx.clock.now() - 6 * DAY);

  const load = async (page: Page<State>): Promise<void> => {
    const kept = await Nights.list(ctx.data);
    const nights = kept
      .filter((n) => DATE.test(n.key) && n.value.quality >= 1 && n.value.quality <= 5)
      .sort((a, b) => (a.key < b.key ? 1 : -1));
    const city = await ctx.city.refresh();
    const all = await Shares.list(ctx.store, { to: city.did });
    const shares = all.filter((x) => DATE.test(x.key) && x.body.index >= 0 && x.body.index <= 100);
    const residents = new Set(city.residents);
    const from = since();
    const byPerson = new Map<string, number[]>();
    for (const x of shares) {
      if (!residents.has(x.by) || x.key < from) continue;
      byPerson.set(x.by, [...(byPerson.get(x.by) ?? []), x.body.index]);
    }
    page.set({
      nights,
      shared: new Set(shares.filter((x) => x.by === city.me).map((x) => x.key)),
      city: [...byPerson]
        .map(([by, indexes]) => ({ by, index: Math.round(mean(indexes)), nights: indexes.length }))
        .sort((a, b) => b.index - a.index),
    });
  };

  /** The draft for the night at `date`: what is kept of it, or 23:00 the evening before to 07:00. */
  const draftFor = (page: Page<State>, date: string): Draft => {
    const { draft } = page.state;
    if (draft?.for === date) return draft;
    const zone = ctx.clock.zone();
    const night = page.state.nights.find((n) => n.key === date)?.value;
    const wake = night?.wake ?? fromInput(`${date}T07:00`, zone) ?? ctx.clock.now();
    const bed = night?.bed ?? wake - 8 * HOUR;
    const quality = QUALITIES.find(([key]) => key === String(night?.quality))?.[0] ?? "3";
    const fresh: Draft = { for: date, date, bed: toInput(bed, zone), wake: toInput(wake, zone), quality, note: night?.note ?? "" };
    page.set({ draft: fresh });
    return fresh;
  };

  /** What the draft says, when it says a night: a date, and waking after going to bed. */
  const read = (draft: Draft): { date: string; night: Night } | undefined => {
    const zone = ctx.clock.zone();
    const bed = fromInput(draft.bed, zone);
    const wake = fromInput(draft.wake, zone);
    if (!DATE.test(draft.date) || bed === undefined || wake === undefined || wake <= bed) return undefined;
    const note = draft.note.trim();
    return { date: draft.date, night: { bed, wake, quality: Number(draft.quality), ...(note === "" ? {} : { note }) } };
  };

  const share = (date: string, night: Night): Promise<void> =>
    Shares.put(ctx.store, { key: date, to: ctx.city.now().did, body: { index: indexOf(night) } });

  const save = (page: Page<State>, draft: Draft): void => {
    const said = read(draft);
    if (!said) return;
    page.run(async () => {
      await Nights.put(ctx.data, said.date, said.night);
      // A shared index follows the night it was computed from.
      if (page.state.shared.has(said.date)) await share(said.date, said.night);
      page.set({ draft: undefined });
      page.go("");
      await load(page);
    });
  };

  const night = (page: Page<State>, date: string): ui.View => {
    const draft = draftFor(page, date);
    const edit = (patch: Partial<Draft>): void => page.set({ draft: { ...draft, ...patch } });
    const saved = page.state.nights.find((n) => n.key === date)?.value;
    const shared = page.state.shared.has(date);
    return ui.page(
      {
        title: saved ? "这一晚" : "记录一晚",
        ...(saved ? { sub: `指数 ${indexOf(saved)}${shared ? " · 已分享" : ""}` } : {}),
        back: () => page.go(""),
      },
      ui.form(
        ui.field(
          "日期",
          ui.input(draft.date, (value) => edit({ date: value }), { type: "date" }),
          "醒来那天",
        ),
        ui.field(
          "入睡",
          ui.input(draft.bed, (bed) => edit({ bed }), { type: "datetime-local" }),
        ),
        ui.field(
          "醒来",
          ui.input(draft.wake, (wake) => edit({ wake }), { type: "datetime-local" }),
        ),
        ui.field(
          "质量",
          ui.choice(QUALITIES, draft.quality, (quality) => edit({ quality })),
          "1 差，5 好",
        ),
        ui.field(
          "备注",
          ui.textarea(draft.note, (note) => edit({ note })),
        ),
        ui.actions(
          saved &&
            (shared
              ? ui.button("取消分享", () =>
                  page.run(async () => {
                    await Shares.remove(ctx.store, { key: date, to: ctx.city.now().did });
                    await load(page);
                  }),
                )
              : ui.button("分享指数", () =>
                  page.run(async () => {
                    await share(date, saved);
                    await load(page);
                  }),
                )),
          ui.button("保存", () => save(page, draft), { tone: "accent", disabled: page.busy || !read(draft) }),
        ),
      ),
      saved && ui.note("分享只发出指数，时间和备注留在本机。"),
    );
  };

  const mine = (page: Page<State>): ui.View => {
    const zone = ctx.clock.zone();
    const { nights, shared } = page.state;
    const from = since();
    const week = nights.filter((n) => n.key >= from).map((n) => n.value);
    return [
      ui.stats(
        ui.stat(week.length === 0 ? "—" : Math.round(mean(week.map(indexOf))), "近 7 天平均指数"),
        ui.stat(week.length === 0 ? "—" : length(mean(week.map((n) => n.wake - n.bed))), "平均时长"),
      ),
      nights.length === 0
        ? ui.empty(page.busy ? "正在读取…" : "还没有记录。")
        : ui.list(
            ...nights.map((n) =>
              ui.row({
                title: day(fromInput(n.key, zone) ?? n.value.wake, zone),
                sub: `${length(n.value.wake - n.value.bed)} · ${clock(n.value.bed, zone)}–${clock(n.value.wake, zone)}`,
                end: [shared.has(n.key) && ui.chip("已分享", "ok"), ui.meter(indexOf(n.value) / 100), indexOf(n.value)],
                onClick: () => page.go(`n/${n.key}`),
              }),
            ),
          ),
      ui.note("从手表或指环导入，要等设备能力。"),
    ];
  };

  const city = (page: Page<State>): ui.View =>
    page.state.city.length === 0
      ? ui.empty(page.busy ? "正在读取…" : "近 7 天还没有人分享。")
      : ui.list(
          ...page.state.city.map((p) => ui.row({ title: ui.who(p.by), sub: `${p.nights} 晚`, end: [ui.meter(p.index / 100), p.index] })),
        );

  const home = (page: Page<State>): ui.View =>
    ui.page(
      {
        title: "睡眠",
        sub: "明细只在本机",
        actions: ui.button("记录一晚", () => page.go(`n/${dateOf(ctx.clock.now())}`), { tone: "accent", icon: "i-plus" }),
      },
      ui.tabs(
        [
          ["mine", "我的"],
          ["city", "本城"],
        ] as const,
        page.state.tab,
        (tab) => page.set({ tab }),
      ),
      page.state.tab === "mine" ? mine(page) : city(page),
    );

  definePage<State>(ctx, {
    state: { tab: "mine", nights: [], shared: new Set(), city: [], draft: undefined },
    load,
    render: (page) => (page.path[0] === "n" && DATE.test(page.path[1] ?? "") ? night(page, page.path[1] as string) : home(page)),
  });
}
