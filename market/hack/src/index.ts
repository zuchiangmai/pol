// 黑客松: an event's projects, the judges' scores and the ranking. Four record
// types, all written to the city:
//
//   hack/setup    key: the event's ref; criteria, judges, open. Counts only
//                 when signed by that event's host.
//   hack/project  by someone who joined the event (or its host); key: its own
//   hack/score    key: the project's ref; one 0-10 number per criterion.
//                 Counts only from a judge named in the host's setup.
//   hack/rank     key: the event's ref; the published order. Counts only
//                 from the host.
//
// Anyone can sign any of these, so every one is filtered where it is read.

import {
  type AppContext,
  definePage,
  type Grants,
  type Happening,
  type Infer,
  type Item,
  newKey,
  PAGE_SERVICES,
  type Page,
  readCalendar,
  record,
  ref,
  s,
  safeUrl,
  span,
  ui,
} from "@pol/app-kit";

export const name = "hack";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["hack/setup", "hack/project", "hack/score", "hack/rank"] } };

const Did = s.text(512);
const SetupBody = s.object({ criteria: s.array(s.text(40), 6), judges: s.array(Did, 50), open: s.boolean() });
const ProjectBody = s.object({
  event: s.string(600),
  title: s.text(80),
  about: s.string(4000),
  link: s.optional(s.string(2000)),
  members: s.array(Did, 20),
});
export type Setup = Infer<typeof SetupBody>;
export type Project = Infer<typeof ProjectBody>;
export const Setups = record("hack/setup", SetupBody);
export const Projects = record("hack/project", ProjectBody);
export const Scores = record("hack/score", s.object({ scores: s.array(s.number(), 6) }));
export const Ranks = record("hack/rank", s.object({ order: s.array(s.string(600), 500) }));

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;
type Tab = "projects" | "scores" | "result";

interface State {
  events: Happening[];
  setups: Item<Setup>[];
  projects: Item<Project>[];
  scores: Item<{ readonly scores: readonly number[] }>[];
  ranks: Item<{ readonly order: readonly string[] }>[];
  tab: Tab;
  /** The setup form, for the event named by `ref`. */
  setup: { ref: string; criteria: string[]; judges: string; open: boolean } | undefined;
  draft: { title: string; about: string; link: string; members: string };
  /** What a judge has typed, by project ref. */
  marks: Record<string, string[]>;
}

/** One hackathon as its records, each already judged for standing. */
interface Hack {
  readonly event: Happening;
  readonly setup: Setup;
  readonly projects: { readonly id: string; readonly item: Item<Project>; readonly mean: number | undefined }[];
  /** The host's published order; undefined before it is published. */
  readonly published: readonly string[] | undefined;
}

const EMPTY_DRAFT: State["draft"] = { title: "", about: "", link: "", members: "" };
const lines = (text: string): string[] => [...new Set(text.split("\n").map((line) => line.trim()))].filter((line) => line !== "");
const mark = (text: string): number | undefined => {
  const n = text.trim() === "" ? Number.NaN : Number(text);
  return n >= 0 && n <= 10 ? n : undefined;
};

function hackOf(state: State, event: Happening): Hack | undefined {
  const setup = state.setups.find((x) => x.key === event.ref && x.by === event.host && x.body.criteria.length > 0)?.body;
  if (!setup) return undefined;
  const may = new Set([event.host, ...event.joined]);
  const projects = state.projects
    .filter((p) => p.body.event === event.ref && may.has(p.by))
    .map((item) => {
      const id = ref(item.by, item.key);
      const totals = state.scores
        .filter((x) => x.key === id && setup.judges.includes(x.by))
        .filter((x) => x.body.scores.length === setup.criteria.length && x.body.scores.every((n) => n >= 0 && n <= 10))
        .map((x) => x.body.scores.reduce((sum, n) => sum + n, 0));
      return { id, item, mean: totals.length > 0 ? totals.reduce((sum, n) => sum + n, 0) / totals.length : undefined };
    })
    .sort((a, b) => (b.mean ?? -1) - (a.mean ?? -1) || a.item.at - b.item.at);
  return { event, setup, projects, published: state.ranks.find((x) => x.key === event.ref && x.by === event.host)?.body.order };
}

export function apply(ctx: Ctx): void {
  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    const to = city.did;
    const [events, setups, projects, scores, ranks] = await Promise.all([
      readCalendar(ctx.store, city),
      Setups.list(ctx.store, { to }),
      Projects.list(ctx.store, { to }),
      Scores.list(ctx.store, { to }),
      Ranks.list(ctx.store, { to }),
    ]);
    page.set({ events: events.filter((e) => e.standing === "on"), setups, projects, scores, ranks });
  };

  const write = (page: Page<State>, work: () => Promise<void>): void =>
    page.run(async () => {
      await work();
      await load(page);
    });
  const lost = (page: Page<State>, text: string): ui.View =>
    ui.page({ title: "黑客松", back: () => page.go("") }, ui.empty(page.busy ? "正在读取…" : text));

  const home = (page: Page<State>): ui.View => {
    const me = ctx.city.now().me ?? "";
    const zone = ctx.clock.zone();
    const hacks = page.state.events.map((e) => hackOf(page.state, e)).filter((h): h is Hack => h !== undefined);
    const mine = page.state.events.filter((e) => e.host === me && !hacks.some((h) => h.event.ref === e.ref));
    return ui.page(
      { title: "黑客松", sub: "项目、评分与名次" },
      hacks.length === 0
        ? ui.empty(page.busy ? "正在读取…" : "还没有黑客松。")
        : ui.list(
            ...hacks.map((h) =>
              ui.row({
                title: h.event.body.title,
                sub: `${span(h.event.body.start, h.event.body.end, zone)} · ${h.projects.length} 个项目`,
                end: h.published ? ui.chip("已公布", "ok") : h.setup.open ? ui.chip("开放提交", "accent") : ui.chip("提交已关闭"),
                onClick: () => page.go(`h/${h.event.ref}`),
              }),
            ),
          ),
      mine.length > 0 &&
        ui.section(
          "我主办的活动",
          ui.list(
            ...mine.map((e) =>
              ui.row({
                title: e.body.title,
                sub: span(e.body.start, e.body.end, zone),
                end: ui.button("开设", () => page.go(`setup/${e.ref}`), { small: true }),
              }),
            ),
          ),
        ),
    );
  };

  const setupForm = (page: Page<State>, event: Happening): ui.View => {
    if (event.host !== ctx.city.now().me) return lost(page, "只有主办能设置。");
    const had = hackOf(page.state, event)?.setup;
    const draft =
      page.state.setup?.ref === event.ref
        ? page.state.setup
        : { ref: event.ref, criteria: [...(had?.criteria ?? [""])], judges: (had?.judges ?? []).join("\n"), open: had?.open ?? true };
    const edit = (patch: Partial<typeof draft>): void => page.set({ setup: { ...draft, ...patch } });
    const criteria = draft.criteria.map((c) => c.trim()).filter((c) => c !== "");
    const save = (): void =>
      write(page, async () => {
        await Setups.put(ctx.store, {
          key: event.ref,
          to: ctx.city.now().did,
          body: { criteria, judges: lines(draft.judges), open: draft.open },
        });
        page.set({ setup: undefined });
        page.go(`h/${event.ref}`);
      });
    return ui.page(
      { title: "开设黑客松", sub: event.body.title, back: () => page.go(had ? `h/${event.ref}` : "") },
      ui.form(
        ui.section(
          "评分项",
          ui.list(
            ...draft.criteria.map((value, i) =>
              ui.row({
                title: ui.input(value, (text) => edit({ criteria: draft.criteria.map((c, j) => (j === i ? text : c)) }), {
                  placeholder: `评分项 ${i + 1}`,
                }),
                end:
                  draft.criteria.length > 1 &&
                  ui.button("移除", () => edit({ criteria: draft.criteria.filter((_, j) => j !== i) }), { tone: "ghost", small: true }),
              }),
            ),
          ),
          draft.criteria.length < 6 && ui.button("添加评分项", () => edit({ criteria: [...draft.criteria, ""] }), { small: true }),
        ),
        ui.field(
          "评委",
          ui.textarea(draft.judges, (judges) => edit({ judges })),
          "每行一个 DID",
        ),
        ui.toggle("开放提交", draft.open, (open) => edit({ open })),
        ui.actions(ui.button("保存", save, { tone: "accent", disabled: page.busy || criteria.length === 0 })),
      ),
    );
  };

  const projectForm = (page: Page<State>, hack: Hack): ui.View => {
    const { event } = hack;
    const me = ctx.city.now().me ?? "";
    const back = (): void => page.go(`h/${event.ref}`);
    if (!hack.setup.open) return lost(page, "提交已关闭。");
    if (event.host !== me && !event.joined.includes(me)) return lost(page, "报名这场活动后才能提交。");
    const { draft } = page.state;
    const edit = (patch: Partial<State["draft"]>): void => page.set({ draft: { ...draft, ...patch } });
    const link = draft.link.trim() === "" ? undefined : safeUrl(draft.link);
    const linkOk = draft.link.trim() === "" || link !== undefined;
    const submit = (): void =>
      write(page, async () => {
        await Projects.put(ctx.store, {
          key: newKey(ctx.clock.now(), draft.title),
          to: ctx.city.now().did,
          body: {
            event: event.ref,
            title: draft.title.trim(),
            about: draft.about.trim(),
            ...(link === undefined ? {} : { link }),
            members: [...new Set([me, ...lines(draft.members)])],
          },
        });
        page.set({ draft: { ...EMPTY_DRAFT }, tab: "projects" });
        back();
      });
    return ui.page(
      { title: "提交项目", sub: event.body.title, back },
      ui.form(
        ui.field(
          "项目名",
          ui.input(draft.title, (title) => edit({ title })),
        ),
        ui.field(
          "介绍",
          ui.textarea(draft.about, (about) => edit({ about })),
        ),
        ui.field(
          "链接",
          ui.input(draft.link, (text) => edit({ link: text }), { placeholder: "https://" }),
          linkOk ? undefined : "要以 http:// 或 https:// 开头",
        ),
        ui.field(
          "其他成员",
          ui.textarea(draft.members, (members) => edit({ members })),
          "每行一个 DID",
        ),
        ui.actions(ui.button("提交", submit, { tone: "accent", disabled: page.busy || draft.title.trim() === "" || !linkOk })),
      ),
    );
  };

  const projectsTab = (page: Page<State>, hack: Hack): ui.View => {
    const { me = "", did: to } = ctx.city.now();
    const may = hack.event.host === me || hack.event.joined.includes(me);
    return [
      hack.projects.length === 0
        ? ui.empty("还没有项目。")
        : ui.grid(
            ...hack.projects.map(({ item }) => {
              const link = item.body.link === undefined ? undefined : safeUrl(item.body.link);
              return ui.card({
                title: item.body.title,
                meta: `${item.body.members.length} 人`,
                body: [
                  item.body.about !== "" && ui.prose(item.body.about),
                  link !== undefined && ui.v("p", {}, ui.v("a", { href: link }, link)),
                ],
                foot: [
                  ...item.body.members.map((did) => ui.who(did)),
                  item.by === me &&
                    ui.button("撤下", () => write(page, () => Projects.remove(ctx.store, { key: item.key, to })), {
                      tone: "ghost",
                      small: true,
                    }),
                ],
              });
            }),
          ),
      !hack.setup.open
        ? ui.note("提交已关闭。")
        : may
          ? ui.actions(ui.button("提交项目", () => page.go(`new/${hack.event.ref}`), { tone: "accent", icon: "i-plus" }))
          : ui.note("报名这场活动后才能提交。"),
    ];
  };

  const scoresTab = (page: Page<State>, hack: Hack): ui.View => {
    const { me = "", did: to } = ctx.city.now();
    if (!hack.setup.judges.includes(me)) return ui.empty(`只有评委评分。评委 ${hack.setup.judges.length} 位。`);
    if (hack.projects.length === 0) return ui.empty("还没有项目。");
    return ui.grid(
      ...hack.projects.map(({ id, item }) => {
        const given = page.state.scores.find((x) => x.key === id && x.by === me)?.body.scores;
        const typed = hack.setup.criteria.map((_, i) => page.state.marks[id]?.[i] ?? (given?.[i] === undefined ? "" : String(given[i])));
        const scores = typed.map(mark);
        const ready = scores.every((n): n is number => n !== undefined);
        return ui.card({
          title: item.body.title,
          meta: given && ui.chip("已评", "ok"),
          body: ui.form(
            ...hack.setup.criteria.map((criterion, i) =>
              ui.field(
                criterion,
                ui.input(
                  typed[i] ?? "",
                  (text) => page.set({ marks: { ...page.state.marks, [id]: typed.map((old, j) => (j === i ? text : old)) } }),
                  {
                    type: "number",
                    placeholder: "0–10",
                  },
                ),
              ),
            ),
          ),
          foot: ui.button(
            "保存",
            () => write(page, () => Scores.put(ctx.store, { key: id, to, body: { scores: scores.map((n) => n ?? 0) } })),
            { tone: "accent", small: true, disabled: page.busy || !ready },
          ),
        });
      }),
    );
  };

  const resultTab = (page: Page<State>, hack: Hack): ui.View => {
    const { me = "", did: to } = ctx.city.now();
    const host = hack.event.host === me;
    const { published } = hack;
    if (!published && !host) return ui.empty("尚未公布。");
    // The published order names projects by ref; one taken down since is left out.
    const order = published
      ? published.flatMap((id) => hack.projects.filter((p) => p.id === id))
      : hack.projects.filter((p) => p.mean !== undefined);
    return [
      published ? ui.note("已公布", "ok") : ui.note("尚未公布。下面是按评委平均总分算出的名次。"),
      order.length === 0
        ? ui.empty("还没有评分。")
        : ui.list(
            ...order.map((p, i) =>
              ui.row({
                lead: ui.chip(`第 ${i + 1} 名`, i === 0 ? "accent" : "plain"),
                title: p.item.body.title,
                sub: ui.who(p.item.by),
                end: p.mean === undefined ? "未评分" : `${p.mean.toFixed(1)} 分`,
              }),
            ),
          ),
      !published &&
        ui.actions(
          ui.button(
            "公布名次",
            () => write(page, () => Ranks.put(ctx.store, { key: hack.event.ref, to, body: { order: order.map((p) => p.id) } })),
            { tone: "accent", disabled: page.busy || order.length === 0 },
          ),
        ),
    ];
  };

  const detail = (page: Page<State>, hack: Hack): ui.View => {
    const { event } = hack;
    const { tab } = page.state;
    return ui.page(
      {
        title: event.body.title,
        sub: span(event.body.start, event.body.end, ctx.clock.zone()),
        back: () => page.go(""),
        actions: event.host === ctx.city.now().me && ui.button("设置", () => page.go(`setup/${event.ref}`)),
      },
      ui.tabs(
        [
          ["projects", "项目"],
          ["scores", "评分"],
          ["result", "结果"],
        ] as const,
        tab,
        (next) => page.set({ tab: next }),
      ),
      tab === "projects" ? projectsTab(page, hack) : tab === "scores" ? scoresTab(page, hack) : resultTab(page, hack),
    );
  };

  definePage<State>(ctx, {
    state: {
      events: [],
      setups: [],
      projects: [],
      scores: [],
      ranks: [],
      tab: "projects",
      setup: undefined,
      draft: { ...EMPTY_DRAFT },
      marks: {},
    },
    load,
    render: (page) => {
      const [screen, ...rest] = page.path;
      if (screen === undefined) return home(page);
      const event = page.state.events.find((e) => e.ref === rest.join("/"));
      if (!event) return lost(page, "没有这个活动。");
      if (screen === "setup") return setupForm(page, event);
      const hack = hackOf(page.state, event);
      if (!hack) return lost(page, "这场活动没有开设黑客松。");
      return screen === "new" ? projectForm(page, hack) : detail(page, hack);
    },
  });
}
