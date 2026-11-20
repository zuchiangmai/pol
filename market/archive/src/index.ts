// 档案馆: the city's archive. Record types, all written to the city:
//   arc/item     a link or a note, by who added it; key newKey.
//   arc/file     a picture or a document, by who added it; key newKey.
//   arc/hide     by a curator or coordinator; key: the item's ref.
//   arc/mark     open, hide, drop or mine; key: the item's ref.
//   arc/comment  key newKey; body { item: <item ref>, text }.
//   arc/channel, arc/connect, arc/edit, arc/sharer: see records.ts.
// Where the page draws views (packages/ui), 档案馆 is V0.2's archive, handed
// what it reads and does by api.ts, its rules in fold.ts. Elsewhere it is
// the page below: a hide there counts only from someone who holds curator or
// coordinator now (readArchive), and a comment only from a resident.

import {
  ago,
  definePage,
  type Grants,
  type Happening,
  Hidden,
  type Item,
  type Material,
  Materials,
  newKey,
  PAGE_SERVICES,
  type Page,
  readArchive,
  readCalendar,
  readV02,
  ref,
  safeUrl,
  ui,
  v,
} from "@pol/app-kit";

import { archiveOf, type Ctx } from "./api.ts";
import { Comments } from "./records.ts";

export { Comments };
export const name = "archive";
// Files are needed (pictures, documents); each city service only for its own button: a link's card, the design
// assistant, transcribing. A city that does not run one shows V0.2's "not enabled" state where it is used.
export const inject = { required: [...PAGE_SERVICES, "data", "files"], optional: ["svc.ai", "svc.link", "svc.stt"] } as const;
export const grants: Grants = {
  keys: { types: ["arc/item", "arc/file", "arc/hide", "arc/mark", "arc/comment", "arc/channel", "arc/connect", "arc/edit", "arc/sharer"] },
  data: { read: ["arc/pref"], write: ["arc/pref"] },
  files: { write: ["image/*", "application/pdf", "application/vnd.openxmlformats-officedocument.presentationml.presentation"] },
};

type Comment = Item<{ readonly item: string; readonly text: string }>;
type Kind = Material["kind"];

interface Draft {
  kind: Kind;
  title: string;
  url: string;
  text: string;
  event: string;
  tags: string;
}

interface State {
  /** What this person may see: for those in office, hidden items too. */
  items: Item<Material>[];
  /** Refs of the items hidden by someone in office. */
  hidden: Set<string>;
  events: Happening[];
  comments: Comment[];
  query: string;
  kind: "all" | Kind;
  event: string;
  draft: Draft;
  reply: string;
}

const EMPTY_DRAFT: Draft = { kind: "link", title: "", url: "", text: "", event: "", tags: "" };
const KINDS = { link: "链接", note: "笔记" } as const;
const itemRef = (item: Item<Material>): string => ref(item.by, item.key);
const tagsOf = (text: string): string[] =>
  text
    .split(/[,，]/)
    .map((t) => t.trim().slice(0, 40))
    .filter((t) => t !== "")
    .slice(0, 12);

export function apply(ctx: Ctx): void {
  // Where the page draws views (packages/ui), 档案馆 is V0.2's archive; elsewhere it is the page below. The same api
  // draws its block on an event's page (archive.materials, the place events.materials).
  const api = archiveOf(ctx);
  ctx.slots.show("archive.materials", api);
  ctx.slots.show("archive", api);

  const inOffice = (): boolean => {
    const { roles } = ctx.city.now();
    return roles.includes("curator") || roles.includes("coordinator");
  };

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    // What the city keeps from V0.2 is read once, for the archive and the calendar both (kinds/v02.ts).
    const v02 = await readV02(ctx.store, city.did, ["ev/*", "arc/item"]);
    const [shown, events, comments] = await Promise.all([
      readArchive(ctx.store, city, v02),
      readCalendar(ctx.store, city, v02),
      Comments.list(ctx.store, { to: city.did }),
    ]);
    const open = new Set(shown.map(itemRef));
    const all = inOffice() ? await Materials.list(ctx.store, { to: city.did }) : shown;
    page.set({
      items: all,
      hidden: new Set(all.map(itemRef).filter((id) => !open.has(id))),
      events,
      comments: comments.filter((c) => city.residents.includes(c.by)).sort((a, b) => a.at - b.at),
    });
  };

  /** Writes or removes, then reads again. */
  const act = (page: Page<State>, work: (to: string) => Promise<void>): void =>
    page.run(async () => {
      await work(ctx.city.now().did);
      await load(page);
    });

  const add = (page: Page<State>): void => {
    const { draft } = page.state;
    const tags = tagsOf(draft.tags);
    act(page, async (to) => {
      await Materials.put(ctx.store, {
        key: newKey(ctx.clock.now(), draft.title),
        to,
        body: {
          kind: draft.kind,
          title: draft.title.trim(),
          ...(draft.kind === "link" ? { url: safeUrl(draft.url) ?? "" } : { text: draft.text.trim() }),
          ...(draft.event === "" ? {} : { event: draft.event }),
          ...(tags.length === 0 ? {} : { tags }),
        },
      });
      page.set({ draft: { ...EMPTY_DRAFT } });
      page.go("");
    });
  };

  const say = (page: Page<State>, item: Item<Material>): void => {
    const text = page.state.reply.trim();
    act(page, async (to) => {
      await Comments.put(ctx.store, { key: newKey(ctx.clock.now(), text), to, body: { item: itemRef(item), text } });
      page.set({ reply: "" });
    });
  };

  const eventName = (page: Page<State>, id: string | undefined): string | undefined =>
    id === undefined ? undefined : (page.state.events.find((e) => e.ref === id)?.body.title ?? "已不在日历上的活动");

  const write = (page: Page<State>): ui.View => {
    const { draft } = page.state;
    const edit = (patch: Partial<Draft>): void => page.set({ draft: { ...draft, ...patch } });
    const ready = draft.title.trim() !== "" && (draft.kind === "link" ? safeUrl(draft.url) !== undefined : draft.text.trim() !== "");
    const events = page.state.events.filter((e) => e.standing === "on");
    return ui.page(
      { title: "添加素材", back: () => page.go("") },
      ui.form(
        ui.choice(
          [
            ["link", KINDS.link],
            ["note", KINDS.note],
          ],
          draft.kind,
          (kind) => edit({ kind }),
        ),
        ui.field(
          "标题",
          ui.input(draft.title, (title) => edit({ title })),
        ),
        draft.kind === "link"
          ? ui.field(
              "链接",
              ui.input(draft.url, (url) => edit({ url }), { placeholder: "https://" }),
            )
          : ui.field(
              "正文",
              ui.textarea(draft.text, (text) => edit({ text })),
            ),
        ui.field(
          "活动",
          ui.select([["", "不属于活动"], ...events.map((e) => [e.ref, e.body.title] as const)], draft.event, (event) => edit({ event })),
        ),
        ui.field(
          "标签",
          ui.input(draft.tags, (tags) => edit({ tags })),
          "用逗号分开",
        ),
        ui.actions(ui.button("添加", () => add(page), { tone: "accent", disabled: page.busy || !ready })),
      ),
      ui.section("文件与图片", ui.actions(ui.button("上传", () => {}, { disabled: true, icon: "i-plus" })), ui.needs("文件")),
    );
  };

  const detail = (page: Page<State>, id: string): ui.View => {
    const city = ctx.city.now();
    const item = page.state.items.find((i) => itemRef(i) === id);
    if (!item) return ui.page({ title: "档案馆", back: () => page.go("") }, ui.empty(page.busy ? "正在读取…" : "这份素材不在了。"));
    const { body } = item;
    const hidden = page.state.hidden.has(id);
    const href = body.kind === "link" ? safeUrl(body.url ?? "") : undefined;
    const comments = page.state.comments.filter((c) => c.body.item === id);
    const now = ctx.clock.now();
    const zone = ctx.clock.zone();
    const event = eventName(page, body.event);
    return ui.page(
      {
        title: body.title,
        sub: KINDS[body.kind],
        back: () => page.go(""),
        actions: [
          item.by === city.me &&
            ui.button(
              "撤下",
              () =>
                act(page, async (to) => {
                  await Materials.remove(ctx.store, { key: item.key, to });
                  page.go("");
                }),
              { tone: "ghost" },
            ),
          inOffice() &&
            (hidden
              ? ui.button("恢复", () => act(page, (to) => Hidden.remove(ctx.store, { key: id, to })))
              : ui.button("隐藏", () => act(page, (to) => Hidden.put(ctx.store, { key: id, to, body: {} })), { tone: "ghost" })),
        ],
      },
      hidden && ui.note("已隐藏，只有策展人和协调者看得到。", "warn"),
      body.kind === "note" ? ui.prose(body.text ?? "") : href ? v("p", {}, v("a", { href }, href)) : ui.note("这个链接打不开。", "bad"),
      ui.facts(
        ["添加", [ui.who(item.by), " · ", ago(item.at, now, zone)]],
        event !== undefined && ["活动", event],
        body.tags !== undefined && body.tags.length > 0 && ["标签", body.tags.map((t) => ui.chip(t))],
      ),
      ui.section("纪要", ui.actions(ui.button("整理", () => {}, { disabled: true })), ui.needs("AI")),
      ui.section(
        "评论",
        comments.length === 0
          ? ui.empty("还没有评论。")
          : ui.list(...comments.map((c) => ui.row({ title: c.body.text, sub: [ui.who(c.by), " · ", ago(c.at, now, zone)] }))),
        city.resident &&
          ui.form(
            ui.input(page.state.reply, (reply) => page.set({ reply }), { placeholder: "写评论" }),
            ui.actions(ui.button("发表", () => say(page, item), { tone: "accent", disabled: page.busy || page.state.reply.trim() === "" })),
          ),
      ),
    );
  };

  const shelf = (page: Page<State>): ui.View => {
    const city = ctx.city.now();
    const { items, query, kind, event } = page.state;
    const now = ctx.clock.now();
    const zone = ctx.clock.zone();
    const q = query.trim().toLowerCase();
    const found = items.filter(
      (i) =>
        (kind === "all" || i.body.kind === kind) &&
        (event === "" || i.body.event === event) &&
        (q === "" || [i.body.title, ...(i.body.tags ?? [])].some((t) => t.toLowerCase().includes(q))),
    );
    // Only events that have something in the archive are offered as a filter.
    const used = page.state.events.filter((e) => items.some((i) => i.body.event === e.ref));
    return ui.page(
      {
        title: "档案馆",
        sub: `${city.label} · ${items.length} 份素材`,
        actions: city.resident && ui.button("添加素材", () => page.go("new"), { tone: "accent", icon: "i-plus" }),
      },
      ui.input(query, (text) => page.set({ query: text }), { type: "search", placeholder: "搜索标题或标签" }),
      ui.choice(
        [
          ["all", "全部"],
          ["link", KINDS.link],
          ["note", KINDS.note],
        ],
        kind,
        (k) => page.set({ kind: k }),
      ),
      used.length > 0 &&
        ui.select([["", "全部活动"], ...used.map((e) => [e.ref, e.body.title] as const)], event, (e) => page.set({ event: e })),
      found.length === 0
        ? ui.empty(page.busy ? "正在读取…" : items.length === 0 ? "还没有素材。" : "没有找到。")
        : ui.list(
            ...found.map((i) =>
              ui.row({
                title: i.body.title,
                sub: [ui.who(i.by), " · ", ago(i.at, now, zone), ...(i.body.tags ?? []).map((t) => [" ", ui.chip(t)])],
                end: page.state.hidden.has(itemRef(i)) ? ui.chip("已隐藏", "warn") : ui.chip(KINDS[i.body.kind]),
                onClick: () => page.go(`i/${itemRef(i)}`),
              }),
            ),
          ),
    );
  };

  definePage<State>(ctx, {
    state: {
      items: [],
      hidden: new Set(),
      events: [],
      comments: [],
      query: "",
      kind: "all",
      event: "",
      draft: { ...EMPTY_DRAFT },
      reply: "",
    },
    load,
    render: (page) =>
      page.path[0] === "new" ? write(page) : page.path[0] === "i" ? detail(page, page.path.slice(1).join("/")) : shelf(page),
  });
}
