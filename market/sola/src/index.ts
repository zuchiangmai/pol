// Social Layer: which of the city's approved events go to its Social Layer
// group, and which of the groups it follows it takes events in from. The
// record types are in records.ts; anyone can sign any of them, so only those
// signed by someone who is a coordinator or a curator now are read, and the
// newest such record decides.
//
// Where the page draws views (packages/ui), Social Layer is V0.2's: small
// parts in the places 活动, 策展 and 大使馆 leave for it, all handed one api
// (layer.ts), and a page of pol's own, handed the board (board.ts), which
// packages/ui draws in the person's words. Elsewhere the board is the page
// below. Sending goes through the city's Social Layer service (svc.sola),
// which the app can do without. The automatic intake is a grant (sola/auto)
// a reviewer signs for the city's host, which takes the group's events in as
// the city.

import { type AppContext, definePage, type Grants, moment, PAGE_SERVICES, type Page, ui } from "@pol/app-kit";
import type { SolaBoardEvent } from "@pol/app-kit/views/sola";
import { boardOf, mine, pickEvent, readBoard, saveBind } from "./board.ts";
import { layerOf, OPTIONAL } from "./layer.ts";
import { Binds, Picks, SIGNS } from "./records.ts";

export const name = "sola";
export const inject = { required: PAGE_SERVICES, optional: OPTIONAL } as const;
export const grants: Grants = { keys: { types: [...SIGNS] } };
export { Binds, Picks };

/** The views it shows, by name (packages/ui/src/views/sola), each into the place V0.2 filled, and its own page. */
export const VIEWS = ["sola.out", "sola.new", "sola.review", "sola.row", "sola.place", "sola.section", "sola.today"] as const;

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], (typeof OPTIONAL)[number]>;

interface State {
  events: readonly SolaBoardEvent[];
  draft: { group: string; on: boolean };
  saved: boolean;
}

export function apply(ctx: Ctx): void {
  const layer = layerOf(ctx);
  for (const view of VIEWS) ctx.views.show(view, layer);
  ctx.views.show("sola", boardOf(ctx));

  // `keepDraft`: after a pick, so that an unsaved connection form is not read over.
  const load = async (page: Page<State>, keepDraft = false): Promise<void> => {
    const read = await readBoard(ctx);
    if (!read) return;
    page.set({ events: read.events, ...(keepDraft ? {} : { draft: { group: read.group, on: read.on } }) });
  };

  const save = (page: Page<State>): void => {
    const { draft } = page.state;
    page.run(async () => {
      await saveBind(ctx, draft.group, draft.on);
      await load(page);
      page.set({ saved: true });
    });
  };

  const pick = (page: Page<State>, event: SolaBoardEvent, send: boolean): void =>
    page.run(async () => {
      await pickEvent(ctx, event.id, send);
      await load(page, true);
    });

  const board = (page: Page<State>): ui.View => {
    const { draft, events } = page.state;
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
              // Whether an event is sent is said once, by its switch.
              ...events.map((e) =>
                ui.row({
                  title: e.title,
                  sub: moment(e.start, zone),
                  end: ui.toggle("发送", e.send, (next) => pick(page, e, next)),
                }),
              ),
            ),
      ),
    );
  };

  definePage<State>(ctx, {
    state: { events: [], draft: { group: "", on: false }, saved: false },
    load,
    render: (page) => (mine(ctx.city.now()) ? board(page) : ui.page({ title: "Social Layer" }, ui.empty("只有协调者和策展人能设置发送。"))),
  });
}
