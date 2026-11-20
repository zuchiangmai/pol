// 黑客松: an event's projects, the judges' marks and the published ranking,
// after V0.2's (sibian-os src/apps/hack). An event becomes a hackathon when
// its host or a coordinator sets it up; whoever is coming hands in a project
// and invites a team; the judges mark each project or rank them all; the host
// publishes the results. Sign-up and check-in are the event's own.
//
// The records are in records.ts and how they count in rules.ts. Where the
// page draws views (packages/ui), 黑客松 is V0.2's pages, handed what desk.ts
// reads; elsewhere it is the short page below, which only reads.

import { type AppContext, definePage, type Grants, moment, PAGE_SERVICES, type Page, span, ui } from "@pol/app-kit";
import { type Hackathon, type HackEvent, PDF, PPTX } from "@pol/app-kit/views/hack";
import { deskOf } from "./desk.ts";
import { TYPES } from "./records.ts";

export { Edits, Joins, Opens, Projects, Ranks, Scores, Setups } from "./records.ts";

export const name = "hack";
// Decks are kept with ctx.files; the city's link service, when it runs one, fetches link cards.
export const inject = { required: [...PAGE_SERVICES, "files"], optional: ["svc.link"] } as const;
export const grants: Grants = { keys: { types: TYPES }, files: { write: [PDF, PPTX] } };

type Ctx = AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>;

interface State {
  ready: boolean;
}

export function apply(ctx: Ctx): void {
  const desk = deskOf(ctx);
  // The hackathon's part of an event page, and its line on the host's checklist there; then its own pages.
  ctx.views.show("hack.slot", desk);
  ctx.views.show("hack.prep", desk);
  ctx.views.show("hack", desk);

  const status = (x: Hackathon): ui.View =>
    x.open ? ui.chip("已公布结果", "ok") : x.closed() ? ui.chip("已截止") : ui.chip(`截止 ${moment(x.due, ctx.clock.zone())}`, "accent");

  const home = (page: Page<State>): ui.View => {
    const hacks = [...desk.world().values()].filter((e) => desk.state(e).on).sort((p, q) => q.start - p.start);
    return ui.page(
      { title: "黑客松", sub: "活动的项目提交、评委评分与名次" },
      hacks.length === 0
        ? ui.empty(page.state.ready ? "暂无黑客松" : "正在读取…")
        : ui.list(
            ...hacks.map((e) => {
              const x = desk.state(e);
              return ui.row({
                title: e.title,
                sub: `${span(e.start, e.end, ctx.clock.zone())} · ${x.projects.length} 个项目`,
                end: status(x),
                onClick: () => page.go(`h/${e.id}`),
              });
            }),
          ),
    );
  };

  const one = (page: Page<State>, e: HackEvent): ui.View => {
    const x = desk.state(e);
    const me = desk.me;
    const sees = !!x.open || x.isJudge(me) || x.canPublish(me);
    const rows = sees ? x.results().filter((r) => r.score !== null) : [];
    return ui.page(
      { title: e.title, sub: span(e.start, e.end, ctx.clock.zone()), back: () => page.go("") },
      ui.v("p", {}, status(x)),
      x.projects.length === 0
        ? ui.empty("暂无项目")
        : ui.list(
            ...x.projects.map((p) =>
              ui.row({ title: [p.title, " ", ui.unsent(p)], sub: p.line, end: [...p.members].map((who) => ui.who(who)) }),
            ),
          ),
      rows.length > 0 &&
        ui.section(
          "名次",
          ui.list(
            ...rows.map((r) =>
              ui.row({
                lead: ui.chip(String(r.place), r.place === 1 ? "accent" : "plain"),
                title: r.title,
                end: x.mode === "rank" ? `${r.score} 分` : (r.score ?? 0).toFixed(2),
              }),
            ),
          ),
        ),
    );
  };

  definePage<State>(ctx, {
    state: { ready: false },
    load: async (page) => {
      await desk.refresh();
      page.set({ ready: true });
    },
    render: (page) => {
      const [screen, ...rest] = page.path;
      const e = screen === "h" ? desk.world().get(rest.join("/")) : undefined;
      if (screen === "h" && !(e && desk.state(e).on)) {
        return ui.page({ title: "黑客松", back: () => page.go("") }, ui.empty(page.state.ready ? "本场活动未开启黑客松" : "正在读取…"));
      }
      return e ? one(page, e) : home(page);
    },
  });
}
