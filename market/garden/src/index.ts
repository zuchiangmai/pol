// 园地: a person's own site, made of their signed records written to the city.
//
//   site/card   by its owner; key "card": a name, a bio, a few links
//   site/page   by its owner; key: the page's slug (a-z, 0-9, "-")
//   garden/name by a resident; key: the name they take. The city's host decides
//               who holds a name; with one, the site is at /@name.
//
// There is no office here: a site is whatever its owner signed, so a card or
// a page is read only under the DID that signed it. Writing a page again at
// its slug replaces it; removing the record takes it down. Links are drawn
// only when they are http(s) addresses.
//
// Where the page draws views (packages/ui), 园地 is V0.2's editor (the view
// "garden") and the reader a visitor's page at /@name draws ("garden.read"),
// both handed what they read and do by site.ts; elsewhere it is the page below.

import {
  ago,
  type Card,
  Cards,
  definePage,
  type Grants,
  type Item,
  Names,
  PAGE_SERVICES,
  type Page,
  Pages,
  SITE_NAME,
  type SitePage,
  type Space,
  safeUrl,
  ui,
  v,
} from "@pol/app-kit";
import { filesOf } from "./files.ts";
import { LOCAL, TYPES } from "./records.ts";
import { gardenOf, type Ctx as SiteCtx } from "./site.ts";

export const name = "garden";
/** Files are needed (pictures, a cover, an avatar, videos); the link service only for a bookmark's card. */
export const inject = { required: [...PAGE_SERVICES, "garden", "data", "random", "files"], optional: ["svc.link"] } as const;
export const grants: Grants = {
  keys: { types: [...TYPES] },
  data: { read: [...LOCAL], write: [...LOCAL] },
  files: { write: ["image/*", "video/*"] },
};

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

type Ctx = SiteCtx;

interface CardDraft {
  name: string;
  bio: string;
  links: string;
}

interface PageDraft {
  /** The path of the form this draft was typed into. */
  at: string;
  title: string;
  slug: string;
  text: string;
}

interface State {
  cards: Item<Card>[];
  pages: Item<SitePage>[];
  /** The person's space on the city's host: their name, what they keep. Undefined until read, or when the host has no garden. */
  space: Space | undefined;
  /** The name being typed. */
  wanted: string;
  /** Undefined until the person types in the card's form. */
  card: CardDraft | undefined;
  draft: PageDraft;
}

interface Site {
  readonly card: Item<Card> | undefined;
  readonly pages: Item<SitePage>[];
}

const NO_DRAFT: PageDraft = { at: "", title: "", slug: "", text: "" };
const LAST = Number.MAX_SAFE_INTEGER;

/** What `did` signed: their card and their pages, in the order they gave, then newest first. */
const siteOf = (state: State, did: string): Site => ({
  card: state.cards.find((c) => c.by === did),
  pages: state.pages.filter((p) => p.by === did).sort((a, b) => (a.body.order ?? LAST) - (b.body.order ?? LAST) || b.at - a.at),
});

/** Lines of "label url" as links; `bad` when a line is not that, or there are more than eight. */
function parseLinks(text: string): { links: Card["links"]; bad: boolean } {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const links: { label: string; url: string }[] = [];
  for (const line of lines) {
    const cut = line.search(/\s\S+$/);
    const url = cut > 0 ? safeUrl(line.slice(cut)) : undefined;
    const label = cut > 0 ? line.slice(0, cut).trim() : "";
    if (url === undefined || label.length > 40) return { links, bad: true };
    links.push({ label, url });
  }
  return { links, bad: links.length > 8 };
}

export function apply(ctx: Ctx): void {
  const garden = gardenOf(ctx, filesOf(ctx.files));
  // The editor is the app's own page; the reader goes where the shell draws a person's page (/@name).
  ctx.slots.show("garden.read", garden.reader);
  ctx.slots.show("garden", garden);

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    const [cards, pages] = await Promise.all([
      Cards.list(ctx.store, { to: city.did, key: "card" }),
      Pages.list(ctx.store, { to: city.did }),
    ]);
    // The host may run without garden: the site is still written, only the name and the count are missing.
    const space = await ctx.garden.mine().catch(() => undefined);
    page.set({ cards, pages: pages.filter((p) => SLUG.test(p.key)), space });
  };

  const megabytes = (bytes: number): string => (bytes < 100_000 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);

  const takeName = (page: Page<State>): void =>
    page.run(async () => {
      // The first resident to ask gets the name, and the city's host decides who was first: this record needs its word.
      await Names.put(ctx.store, { key: page.state.wanted, to: ctx.city.now().did, body: {}, confirmed: true });
      page.set({ wanted: "" });
      await load(page);
    });

  /** The person's name in the city and how much of their space is used; the form to take a name when they have none. */
  const spaceView = (page: Page<State>): ui.View => {
    const { space, wanted } = page.state;
    if (!space) return null;
    return ui.section(
      "名字与空间",
      space.name === null
        ? ui.form(
            ui.field(
              "名字",
              ui.input(wanted, (text) => page.set({ wanted: text.trim().toLowerCase() }), { placeholder: "2 到 32 位：小写字母、数字、-" }),
              space.resident ? "取了名字，园地就在 /@名字。先到先得，一人一个。" : "居民才能取名字。",
            ),
            ui.actions(
              ui.button("取名", () => takeName(page), {
                tone: "accent",
                disabled: page.busy || !space.resident || !SITE_NAME.test(wanted),
                net: true,
              }),
            ),
          )
        : ui.facts(["地址", v("a", { href: `/@${space.name}` }, `/@${space.name}`)]),
      ui.facts(["已用", `${megabytes(space.used)} / ${megabytes(space.quota)}`]),
      ui.meter(space.quota > 0 ? space.used / space.quota : 0, space.used > space.quota ? "bad" : "accent"),
    );
  };

  const cardView = (card: Item<Card>): ui.View =>
    ui.card({
      title: card.body.name,
      body: card.body.bio !== "" && ui.prose(card.body.bio),
      foot:
        card.body.links.length > 0 &&
        card.body.links.map((link) => {
          const href = safeUrl(link.url);
          return href === undefined ? v("span", {}, link.label) : v("a", { href }, link.label);
        }),
    });

  const pageRows = (page: Page<State>, pages: Item<SitePage>[], to: (p: Item<SitePage>) => string): ui.View =>
    ui.list(
      ...pages.map((p) =>
        ui.row({ title: p.body.title, sub: ago(p.at, ctx.clock.now(), ctx.clock.zone()), onClick: () => page.go(to(p)) }),
      ),
    );

  const home = (page: Page<State>): ui.View => {
    const city = ctx.city.now();
    const me = city.me ?? "";
    const mine = siteOf(page.state, me);
    const neighbours = city.residents
      .filter((did) => did !== me)
      .map((did) => ({ did, site: siteOf(page.state, did) }))
      .filter(({ site }) => site.card !== undefined || site.pages.length > 0);
    return ui.page(
      {
        title: "园地",
        sub: city.label,
        actions: ui.button("写一页", () => page.go("new"), { tone: "accent", icon: "i-plus" }),
      },
      ui.section(
        "名片",
        mine.card ? cardView(mine.card) : ui.empty(page.busy ? "正在读取…" : "还没有名片。"),
        ui.actions(ui.button("编辑名片", () => page.go("card"))),
      ),
      spaceView(page),
      ui.section("页面", mine.pages.length === 0 ? ui.empty("还没有页面。") : pageRows(page, mine.pages, (p) => `edit/${p.key}`)),
      ui.section(
        "邻居",
        neighbours.length === 0
          ? ui.empty("邻居还没有园地。")
          : ui.list(
              ...neighbours.map(({ did, site }) =>
                ui.row({
                  title: ui.who(did, site.card?.body.name),
                  sub: `${site.pages.length} 页`,
                  onClick: () => page.go(`u/${did}`),
                }),
              ),
            ),
      ),
    );
  };

  const cardForm = (page: Page<State>): ui.View => {
    const old = siteOf(page.state, ctx.city.now().me ?? "").card;
    const draft: CardDraft = page.state.card ?? {
      name: old?.body.name ?? "",
      bio: old?.body.bio ?? "",
      links: (old?.body.links ?? []).map((l) => `${l.label} ${l.url}`).join("\n"),
    };
    const edit = (patch: Partial<CardDraft>): void => page.set({ card: { ...draft, ...patch } });
    const { links, bad } = parseLinks(draft.links);
    const fits = draft.name.trim() !== "" && draft.name.trim().length <= 40 && draft.bio.trim().length <= 400 && !bad;
    const save = (): void =>
      page.run(async () => {
        await Cards.put(ctx.store, {
          key: "card",
          to: ctx.city.now().did,
          body: { name: draft.name.trim(), bio: draft.bio.trim(), links },
        });
        page.set({ card: undefined });
        page.go("");
        await load(page);
      });
    return ui.page(
      { title: "名片", back: () => page.go("") },
      ui.form(
        ui.field(
          "名字",
          ui.input(draft.name, (x) => edit({ name: x })),
        ),
        ui.field(
          "简介",
          ui.textarea(draft.bio, (bio) => edit({ bio })),
        ),
        ui.field(
          "链接",
          ui.textarea(draft.links, (x) => edit({ links: x }), "博客 https://example.org"),
          bad ? "每行写「名称 地址」，地址以 http 开头，最多 8 行。" : "每行一条：名称 地址",
        ),
        ui.actions(ui.button("保存", save, { tone: "accent", disabled: page.busy || !fits })),
      ),
    );
  };

  const pageForm = (page: Page<State>, slug: string | undefined): ui.View => {
    const at = slug === undefined ? "new" : `edit/${slug}`;
    const mine = siteOf(page.state, ctx.city.now().me ?? "").pages;
    const old = mine.find((p) => p.key === slug);
    if (slug !== undefined && !old)
      return ui.page({ title: "页面", back: () => page.go("") }, ui.empty(page.busy ? "正在读取…" : "没有这一页。"));
    const draft: PageDraft =
      page.state.draft.at === at ? page.state.draft : { at, title: old?.body.title ?? "", slug: slug ?? "", text: old?.body.text ?? "" };
    const edit = (patch: Partial<PageDraft>): void => page.set({ draft: { ...draft, ...patch } });
    const taken = !old && mine.some((p) => p.key === draft.slug);
    const fits =
      draft.title.trim() !== "" && draft.title.trim().length <= 120 && SLUG.test(draft.slug) && !taken && draft.text.length <= 20_000;
    const done = async (): Promise<void> => {
      page.set({ draft: { ...NO_DRAFT } });
      page.go("");
      await load(page);
    };
    const publish = (): void =>
      page.run(async () => {
        const order = old?.body.order;
        await Pages.put(ctx.store, {
          key: draft.slug,
          to: ctx.city.now().did,
          body: { title: draft.title.trim(), text: draft.text, ...(order === undefined ? {} : { order }) },
        });
        await done();
      });
    const takeDown = (): void =>
      page.run(async () => {
        await Pages.remove(ctx.store, { key: draft.slug, to: ctx.city.now().did });
        await done();
      });
    return ui.page(
      { title: old ? "改一页" : "写一页", back: () => page.go("") },
      ui.form(
        ui.field(
          "标题",
          ui.input(draft.title, (title) => edit({ title })),
        ),
        old
          ? ui.field("地址", v("code", {}, draft.slug))
          : ui.field(
              "地址",
              ui.input(draft.slug, (x) => edit({ slug: x.trim() }), { placeholder: "about" }),
              taken ? "这个地址已有一页。" : "小写字母、数字和 -，发布后不能改。",
            ),
        ui.field(
          "正文",
          ui.textarea(draft.text, (text) => edit({ text })),
        ),
        ui.section("图片", ui.needs("文件"), ui.actions(ui.button("加图片", () => {}, { disabled: true }))),
        ui.actions(
          old && ui.button("撤下", takeDown, { tone: "ghost", disabled: page.busy }),
          ui.button("发布", publish, { tone: "accent", disabled: page.busy || !fits }),
        ),
      ),
    );
  };

  const site = (page: Page<State>, did: string): ui.View => {
    const { card, pages } = siteOf(page.state, did);
    return ui.page(
      { title: card?.body.name ?? ui.short(did), sub: "园地", back: () => page.go("") },
      card && cardView(card),
      pages.length === 0
        ? ui.empty(page.busy ? "正在读取…" : "这里还没有页面。")
        : ui.section(
            "页面",
            pageRows(page, pages, (p) => `u/${did}/${p.key}`),
          ),
    );
  };

  const read = (page: Page<State>, did: string, slug: string): ui.View => {
    const found = siteOf(page.state, did).pages.find((p) => p.key === slug);
    const back = (): void => page.go(`u/${did}`);
    if (!found) return ui.page({ title: "页面", back }, ui.empty(page.busy ? "正在读取…" : "没有这一页。"));
    return ui.page(
      { title: found.body.title, sub: ago(found.at, ctx.clock.now(), ctx.clock.zone()), back },
      found.body.text.trim() === "" ? ui.empty("这一页还没有正文。") : ui.prose(found.body.text),
    );
  };

  definePage<State>(ctx, {
    state: { cards: [], pages: [], space: undefined, wanted: "", card: undefined, draft: { ...NO_DRAFT } },
    load,
    render: (page) => {
      const [a, b, c] = page.path;
      if (a === "card") return cardForm(page);
      if (a === "new") return pageForm(page, undefined);
      if (a === "edit" && b) return pageForm(page, b);
      if (a === "u" && b && c) return read(page, b, c);
      if (a === "u" && b) return site(page, b);
      return home(page);
    },
  });
}
