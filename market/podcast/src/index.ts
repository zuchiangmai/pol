// 播客: shows and their episodes, as signed records written to the city.
//
//   pod/show      by its maker; key: the show's slug (a-z, 0-9, "-")
//   pod/episode   by the show's maker; key: its own key; body.show: the show's ref
//
// Anyone can sign an episode that names any show, so the maker is judged
// where episodes are read: an episode counts only when it is signed by
// whoever signed the show it names. An audio address is drawn as a link only
// when it is an http(s) address.
//
// A cover and an episode's audio are files kept through the device's file
// service (ctx.files); the record names each by `cid` and carries its blob
// reference in `blob`, which lets the city's host take it. The feed is the
// host's feed service (packages/host feed.ts), which reads a show's title and
// about and an episode's show, title, about, at and `audio`, an http(s) URL:
// so an episode's audio is also written as the address the host serves the
// file at, once the feed service has said where the host is.
//
// Where the page draws views (packages/ui), 播客 is V0.2's page for the
// person's own show (show.ts); elsewhere it is the page below. V0.2's show
// details (host, language, category, cover…) and episode details (length,
// number, season, type, audio file) are optional fields here, so records
// written before them still read.

import {
  type AppContext,
  blobSchema,
  day,
  definePage,
  type Grants,
  type Infer,
  type Item,
  newKey,
  PAGE_SERVICES,
  type Page,
  parseRef,
  readV02,
  record,
  ref,
  s,
  safeUrl,
  ui,
  v,
} from "@pol/app-kit";
import { showOf } from "./show.ts";

export const name = "podcast";
/** The feed service is optional: without it the show has no feed address, and the page says so as V0.2 did. */
export const inject = { required: [...PAGE_SERVICES, "files"], optional: ["svc.feed"] } as const;
export const grants: Grants = {
  keys: { types: ["pod/show", "pod/episode"] },
  files: { write: ["image/jpeg", "image/png", "audio/mpeg", "audio/mp4"] },
};

const FileAt = s.object({
  path: s.string(300),
  hash: s.string(64),
  mime: s.string(80),
  size: s.int(),
  /** The file's CID, and its blob reference: kept by the device's file service. */
  cid: s.optional(s.string(200)),
  blob: s.optional(blobSchema),
});
const ShowBody = s.object({
  title: s.text(80),
  about: s.string(2000),
  /** Who hosts it (V0.2: 主播). */
  author: s.optional(s.string(200)),
  /** Public in the feed, for platforms to claim the show. */
  email: s.optional(s.string(254)),
  lang: s.optional(s.string(35)),
  /** One of Apple's first-level categories. */
  category: s.optional(s.string(40)),
  explicit: s.optional(s.boolean()),
  cover: s.optional(FileAt),
  /** podcast:guid, set once from the feed's address. */
  guid: s.optional(s.string(100)),
});
const EpisodeBody = s.object({
  /** The show's ref. */
  show: s.string(600),
  title: s.text(120),
  about: s.string(4000),
  /** Where the audio is, http(s). */
  audio: s.optional(s.string(2000)),
  /** When it came out, in milliseconds; later than now: scheduled. */
  at: s.int(),
  /** Length in seconds. */
  dur: s.optional(s.int()),
  n: s.optional(s.int()),
  season: s.optional(s.int()),
  type: s.optional(s.oneOf("full", "trailer", "bonus")),
  /** The audio file, kept on the city's host. */
  file: s.optional(FileAt),
});
export type Show = Infer<typeof ShowBody>;
export type Episode = Infer<typeof EpisodeBody>;
export const Shows = record("pod/show", ShowBody);
export const Episodes = record("pod/episode", EpisodeBody);

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "files", "svc.feed">;

interface ShowDraft {
  title: string;
  slug: string;
  about: string;
}

interface EpisodeDraft {
  /** The ref of the show this draft is for. */
  show: string;
  title: string;
  about: string;
  audio: string;
}

interface State {
  shows: Item<Show>[];
  episodes: Item<Episode>[];
  tab: "all" | "mine";
  show: ShowDraft;
  episode: EpisodeDraft;
}

const NO_SHOW: ShowDraft = { title: "", slug: "", about: "" };
const NO_EPISODE: EpisodeDraft = { show: "", title: "", about: "", audio: "" };

const refOf = (show: Item<Show>): string => ref(show.by, show.key);

/** The show's episodes, newest first: only those its maker signed. */
const episodesOf = (state: State, show: Item<Show>): Item<Episode>[] =>
  state.episodes.filter((e) => e.by === show.by && e.body.show === refOf(show)).sort((a, b) => b.body.at - a.body.at);

export function apply(ctx: Ctx): void {
  ctx.slots.show("podcast", showOf(ctx, Shows, Episodes));

  const load = async (page: Page<State>): Promise<void> => {
    const city = await ctx.city.refresh();
    const [own, ownEpisodes, v02] = await Promise.all([
      Shows.list(ctx.store, { to: city.did }),
      Episodes.list(ctx.store, { to: city.did }),
      readV02(ctx.store, city.did, ["pod/*"]),
    ]);
    // What the city keeps from V0.2 in its makers' place (packages/upgrade): their show and its episodes, by their
    // stand-in, until they sign them again.
    const shows = v02.with(Shows, own);
    const episodes = v02.with(Episodes, ownEpisodes);
    page.set({ shows: shows.filter((x) => SLUG.test(x.key)), episodes });
  };

  const find = (page: Page<State>, id: string): Item<Show> | undefined => {
    const at = parseRef(id);
    return at && page.state.shows.find((x) => x.by === at.by && x.key === at.key);
  };

  const missing = (page: Page<State>, back: () => void): ui.View =>
    ui.page({ title: "节目", back }, ui.empty(page.busy ? "正在读取…" : "没有这个节目。"));

  const home = (page: Page<State>): ui.View => {
    const me = ctx.city.now().me;
    const { tab } = page.state;
    const shows = page.state.shows.filter((x) => tab === "all" || x.by === me);
    return ui.page(
      { title: "播客", actions: ui.button("新建节目", () => page.go("new"), { tone: "accent", icon: "i-plus" }) },
      ui.tabs(
        [
          ["all", "全部"],
          ["mine", "我的"],
        ],
        tab,
        (key) => page.set({ tab: key }),
      ),
      shows.length === 0
        ? ui.empty(page.busy ? "正在读取…" : tab === "mine" ? "你还没有节目。" : "还没有节目。")
        : ui.grid(
            ...shows.map((show) =>
              ui.card({
                meta: `${episodesOf(page.state, show).length} 集`,
                title: show.body.title,
                body: show.body.about !== "" && ui.prose(show.body.about),
                foot: ui.who(show.by),
                onClick: () => page.go(`s/${refOf(show)}`),
              }),
            ),
          ),
    );
  };

  const showForm = (page: Page<State>): ui.View => {
    const draft = page.state.show;
    const me = ctx.city.now().me ?? "";
    const edit = (patch: Partial<ShowDraft>): void => page.set({ show: { ...draft, ...patch } });
    const taken = page.state.shows.some((x) => x.by === me && x.key === draft.slug);
    const fits =
      draft.title.trim() !== "" && draft.title.trim().length <= 80 && SLUG.test(draft.slug) && !taken && draft.about.length <= 2000;
    const create = (): void =>
      page.run(async () => {
        await Shows.put(ctx.store, {
          key: draft.slug,
          to: ctx.city.now().did,
          body: { title: draft.title.trim(), about: draft.about.trim() },
        });
        page.set({ show: { ...NO_SHOW } });
        page.go(`s/${ref(me, draft.slug)}`);
        await load(page);
      });
    return ui.page(
      { title: "新建节目", back: () => page.go("") },
      ui.form(
        ui.field(
          "标题",
          ui.input(draft.title, (title) => edit({ title })),
        ),
        ui.field(
          "地址",
          ui.input(draft.slug, (x) => edit({ slug: x.trim() }), { placeholder: "my-show" }),
          taken ? "你已有一个节目用这个地址。" : "小写字母、数字和 -，建好后不能改。",
        ),
        ui.field(
          "介绍",
          ui.textarea(draft.about, (about) => edit({ about })),
        ),
        ui.actions(ui.button("新建", create, { tone: "accent", disabled: page.busy || !fits })),
      ),
    );
  };

  const showPage = (page: Page<State>, id: string): ui.View => {
    const show = find(page, id);
    if (!show) return missing(page, () => page.go(""));
    const mine = show.by === ctx.city.now().me;
    const episodes = episodesOf(page.state, show);
    const zone = ctx.clock.zone();
    const takeDown = (episode: Item<Episode>): void =>
      page.run(async () => {
        await Episodes.remove(ctx.store, { key: episode.key, to: ctx.city.now().did });
        await load(page);
      });
    return ui.page(
      {
        title: show.body.title,
        sub: `${episodes.length} 集`,
        back: () => page.go(""),
        actions: mine && ui.button("发布一集", () => page.go(`ep/${id}`), { tone: "accent", icon: "i-plus" }),
      },
      ui.section(undefined, show.body.about !== "" && ui.prose(show.body.about), ui.who(show.by)),
      ui.section(
        "单集",
        episodes.length === 0
          ? ui.empty("还没有单集。")
          : ui.grid(
              ...episodes.map((episode) => {
                const href = episode.body.audio === undefined ? undefined : safeUrl(episode.body.audio);
                return ui.card({
                  meta: day(episode.body.at, zone),
                  title: episode.body.title,
                  body: episode.body.about !== "" && ui.prose(episode.body.about),
                  foot: [
                    href === undefined ? ui.chip("没有音频") : v("a", { href }, "收听"),
                    mine && ui.button("撤下", () => takeDown(episode), { tone: "ghost", small: true }),
                  ],
                });
              }),
            ),
      ),
      ui.section("订阅", ui.needs("网站托管"), ui.actions(ui.button("复制订阅地址", () => {}, { disabled: true }))),
    );
  };

  const episodeForm = (page: Page<State>, id: string): ui.View => {
    const show = find(page, id);
    const back = (): void => page.go(`s/${id}`);
    if (!show) return missing(page, () => page.go(""));
    if (show.by !== ctx.city.now().me) return ui.page({ title: "发布一集", back }, ui.empty("只有节目的作者能发布单集。"));
    const draft: EpisodeDraft = page.state.episode.show === id ? page.state.episode : { ...NO_EPISODE, show: id };
    const edit = (patch: Partial<EpisodeDraft>): void => page.set({ episode: { ...draft, ...patch } });
    const audio = draft.audio.trim() === "" ? undefined : safeUrl(draft.audio);
    const badAudio = draft.audio.trim() !== "" && audio === undefined;
    const fits = draft.title.trim() !== "" && draft.title.trim().length <= 120 && draft.about.length <= 4000 && !badAudio;
    const publish = (): void =>
      page.run(async () => {
        const now = ctx.clock.now();
        await Episodes.put(ctx.store, {
          key: newKey(now, draft.title),
          to: ctx.city.now().did,
          body: { show: id, title: draft.title.trim(), about: draft.about.trim(), at: now, ...(audio === undefined ? {} : { audio }) },
        });
        page.set({ episode: { ...NO_EPISODE } });
        back();
        await load(page);
      });
    return ui.page(
      { title: "发布一集", sub: show.body.title, back },
      ui.form(
        ui.field(
          "标题",
          ui.input(draft.title, (title) => edit({ title })),
        ),
        ui.field(
          "介绍",
          ui.textarea(draft.about, (about) => edit({ about })),
        ),
        ui.field(
          "音频地址",
          ui.input(draft.audio, (x) => edit({ audio: x }), { placeholder: "https://" }),
          badAudio ? "要一个 http 开头的地址。" : "音频放在别处时，填它的地址。",
        ),
        ui.section("上传音频", ui.needs("文件"), ui.actions(ui.button("选文件", () => {}, { disabled: true }))),
        ui.actions(ui.button("发布", publish, { tone: "accent", disabled: page.busy || !fits })),
      ),
    );
  };

  definePage<State>(ctx, {
    state: { shows: [], episodes: [], tab: "all", show: { ...NO_SHOW }, episode: { ...NO_EPISODE } },
    load,
    render: (page) => {
      const [a, b] = page.path;
      if (a === "new") return showForm(page);
      if (a === "s" && b) return showPage(page, b);
      if (a === "ep" && b) return episodeForm(page, b);
      return home(page);
    },
  });
}
