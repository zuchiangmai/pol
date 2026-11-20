// 布告栏: the city's notices. A notice is a notice/post record written to the
// city by a coordinator; taking one down removes the record. Anyone can sign
// such a record, so the page shows only those signed by someone who holds
// the office now: the office is judged where the notice is read.

import {
  type AppContext,
  ago,
  definePage,
  type Grants,
  type Infer,
  type Item,
  newKey,
  PAGE_SERVICES,
  type Page,
  record,
  s,
  ui,
} from "@pol/app-kit";
import { boardOf } from "./board.ts";

export const name = "bulletin";
export const inject = PAGE_SERVICES;
export const grants: Grants = { keys: { types: ["notice/post"] } };

// V0.2's board, the view that came with pol, writes a notice as its text alone; the page below also gives it a title.
const NoticeBody = s.object({ title: s.optional(s.text(80)), text: s.string(4000), pinned: s.optional(s.boolean()) });
export type Notice = Infer<typeof NoticeBody>;
export const Notices = record("notice/post", NoticeBody);

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

interface State {
  notices: Item<Notice>[];
  draft: { title: string; text: string; pinned: boolean };
}

const EMPTY_DRAFT: State["draft"] = { title: "", text: "", pinned: false };

export function apply(ctx: Ctx): void {
  // Where the page draws views (packages/ui), 布告栏 is V0.2's board; elsewhere it is the page below.
  ctx.views.show("bulletin", boardOf(ctx, Notices));

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    const all = await Notices.list(ctx.store, { to: city.did });
    const inOffice = new Set(city.holders.coordinator);
    page.set({
      notices: all
        .filter((n) => inOffice.has(n.by))
        .sort((a, b) => Number(b.body.pinned ?? false) - Number(a.body.pinned ?? false) || b.at - a.at),
    });
  };

  const post = (page: Page<State>): void => {
    const { draft } = page.state;
    page.run(async () => {
      const now = ctx.clock.now();
      await Notices.put(ctx.store, {
        key: newKey(now, draft.title),
        to: ctx.city.now().did,
        body: { title: draft.title.trim(), text: draft.text.trim(), ...(draft.pinned ? { pinned: true } : {}) },
      });
      page.set({ draft: { ...EMPTY_DRAFT } });
      page.go("");
      await load(page);
    });
  };

  const takeDown = (page: Page<State>, notice: Item<Notice>): void =>
    page.run(async () => {
      await Notices.remove(ctx.store, { key: notice.key, to: ctx.city.now().did });
      await load(page);
    });

  const write = (page: Page<State>): ui.View => {
    const { draft } = page.state;
    const edit = (patch: Partial<State["draft"]>): void => page.set({ draft: { ...draft, ...patch } });
    return ui.page(
      { title: "写告示", back: () => page.go("") },
      ui.form(
        ui.field(
          "标题",
          ui.input(draft.title, (title) => edit({ title })),
        ),
        ui.field(
          "正文",
          ui.textarea(draft.text, (text) => edit({ text })),
        ),
        ui.toggle("置顶", draft.pinned, (pinned) => edit({ pinned })),
        ui.actions(ui.button("发布", () => post(page), { tone: "accent", disabled: page.busy || draft.title.trim() === "" })),
      ),
    );
  };

  const board = (page: Page<State>): ui.View => {
    const city = ctx.city.now();
    const mine = city.roles.includes("coordinator");
    const now = ctx.clock.now();
    const zone = ctx.clock.zone();
    return ui.page(
      {
        title: "布告栏",
        sub: `${city.label} · ${city.residents.length} 位居民`,
        actions: mine && ui.button("写告示", () => page.go("new"), { tone: "accent", icon: "i-plus" }),
      },
      page.state.notices.length === 0
        ? ui.empty(page.busy ? "正在读取…" : "还没有告示。")
        : ui.grid(
            ...page.state.notices.map((n) =>
              ui.card({
                meta: [n.body.pinned && ui.chip("置顶", "accent"), " ", ago(n.at, now, zone), " ", ui.unsent(n)],
                title: n.body.title ?? "告示",
                body: n.body.text !== "" && ui.prose(n.body.text),
                foot: [ui.who(n.by), n.by === city.me && ui.button("撤下", () => takeDown(page, n), { tone: "ghost", small: true })],
              }),
            ),
          ),
    );
  };

  definePage<State>(ctx, {
    state: { notices: [], draft: { ...EMPTY_DRAFT } },
    load,
    render: (page) => (page.path[0] === "new" ? write(page) : board(page)),
  });
}
