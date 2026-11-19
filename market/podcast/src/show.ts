// What 播客 hands to the view that came with pol (V0.2's podcast page): the
// person's own show and its episodes, read from the records on this device
// and kept in memory, so the view never waits. The compartment has no clock,
// no timer and no network; the time is ctx.clock's.
//
// V0.2 kept a show as one site/tree record with every episode in it; pol
// keeps a pod/show and one pod/episode each. The person's show is theirs at
// the key "podcast" (V0.2's plot), else their newest.

import { type AppContext, type Item, newKey, type PAGE_SERVICES, type RecordType, ref } from "@pol/app-kit";
import {
  CATEGORIES,
  EPISODE_TYPES,
  type EpisodeInput,
  type EpisodeType,
  LANGS,
  NO_FEED,
  NO_FILES,
  type PodcastApi,
  type PodcastEpisode,
  type PodcastFile,
  type PodcastShow,
  type PodcastState,
  type ShowInput,
} from "@pol/app-kit/views/podcast";
import type { Episode, Show } from "./index.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

type ShowBody = Show;
type EpisodeBody = Episode;

/** The key a new show is written at (V0.2's plot). */
export const PLOT = "podcast";
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LANG = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[A-Za-z]{2,24}$/;
/** pol's record limits (index.ts); V0.2 cut longer text the same way. */
export const LIMITS = { showTitle: 80, about: 2000, author: 200, email: 254, episodeTitle: 120, notes: 4000 } as const;

const clean = (value: unknown, most: number): string =>
  String(value ?? "")
    .trim()
    .slice(0, most);
const intOr = (value: unknown): number | undefined => {
  if (value === "" || value === null || value === undefined) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
};

/** Episodes that are out now, newest first, as the feed lists them (V0.2's outNow). */
export function outNow<E extends { readonly at: number; readonly guid: string }>(episodes: readonly E[], now: number): E[] {
  return episodes.filter((e) => e.at <= now).sort((a, b) => b.at - a.at || (a.guid < b.guid ? 1 : -1));
}
/** Episodes not out yet, soonest first (V0.2's upcoming). */
export function upcoming<E extends { readonly at: number }>(episodes: readonly E[], now: number): E[] {
  return episodes.filter((e) => e.at > now).sort((a, b) => a.at - b.at);
}

interface Read {
  readonly show: Item<ShowBody> | undefined;
  readonly episodes: readonly Item<EpisodeBody>[];
}

export function showOf(ctx: Ctx, Shows: RecordType<ShowBody>, Episodes: RecordType<EpisodeBody>): PodcastApi {
  const listeners = new Set<() => void>();
  let read: Read = { show: undefined, episodes: [] };
  let reading = false;
  let again = false;

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const me = (): string => ctx.city.now().me ?? "";

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      const city = await ctx.city.refresh();
      const who = city.me;
      if (who === undefined) {
        read = { show: undefined, episodes: [] };
      } else {
        const [shows, episodes] = await Promise.all([
          Shows.list(ctx.store, { to: city.did, by: who }),
          Episodes.list(ctx.store, { to: city.did, by: who }),
        ]);
        const mine = shows.filter((x) => x.by === who && SLUG.test(x.key));
        const show = mine.find((x) => x.key === PLOT) ?? mine[0];
        const at = show && ref(show.by, show.key);
        read = { show, episodes: show ? episodes.filter((e) => e.by === who && e.body.show === at) : [] };
      }
    } finally {
      reading = false;
    }
    say();
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the view: read again.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "podcast.show");
  reload();

  const episodeOf = (e: Item<EpisodeBody>): PodcastEpisode => ({
    guid: e.key,
    title: e.body.title,
    notes: e.body.about,
    at: e.body.at,
    dur: e.body.dur ?? 0,
    ...(e.body.file ? { file: e.body.file.path } : {}),
    ...(e.body.n === undefined ? {} : { n: e.body.n }),
    ...(e.body.season === undefined ? {} : { season: e.body.season }),
    ...(e.body.type === undefined ? {} : { type: e.body.type }),
    pending: e.pending,
  });

  const resident = (): boolean => ctx.city.now().resident;
  const mayPublish = (): void => {
    if (!resident()) throw new Error("仅此服务器所属城的居民可发布节目");
  };

  /** The episode's fields from its form (V0.2's epFields); the time is now when the form has none. */
  const fieldsOf = (form: EpisodeInput) => {
    const title = clean(form.title, LIMITS.episodeTitle);
    if (title === "") throw new Error("请先填写标题");
    const n = intOr(form.n);
    const season = intOr(form.season);
    const type = (EPISODE_TYPES as readonly string[]).includes(form.type ?? "") ? (form.type as EpisodeType) : "full";
    const at = Number.isFinite(form.at) && form.at > 0 ? Math.round(form.at) : ctx.clock.now();
    return {
      title,
      about: clean(form.notes, LIMITS.notes),
      at,
      ...(n === undefined ? {} : { n }),
      ...(season === undefined ? {} : { season }),
      ...(type === "full" ? {} : { type }),
    };
  };
  const fileOf = (form: EpisodeInput): Pick<EpisodeBody, "file" | "dur"> =>
    form.file ? { file: { path: form.file.path, ...form.file.entry }, dur: form.file.dur } : {};

  const withoutOwn = (body: EpisodeBody): EpisodeBody => {
    // The fields a form sets afresh: what the form leaves out is dropped, as V0.2 rewrote the episode.
    const { n: _n, season: _s, type: _t, ...rest } = body;
    return rest;
  };

  const write = async (fn: () => Promise<void>): Promise<boolean> => {
    await fn();
    await load();
    return true;
  };

  return {
    get me() {
      return me();
    },
    LANGS,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    state(): PodcastState {
      const { show, episodes } = read;
      const now = ctx.clock.now();
      const city = ctx.city.now();
      const eps = episodes.map(episodeOf);
      const files: Record<string, PodcastFile> = {};
      if (show?.body.cover)
        files[show.body.cover.path] = { hash: show.body.cover.hash, mime: show.body.cover.mime, size: show.body.cover.size };
      for (const e of episodes)
        if (e.body.file) files[e.body.file.path] = { hash: e.body.file.hash, mime: e.body.file.mime, size: e.body.file.size };
      const details: PodcastShow | undefined = show && {
        title: show.body.title,
        about: show.body.about,
        author: show.body.author ?? "",
        ...(show.body.email === undefined ? {} : { email: show.body.email }),
        lang: show.body.lang ?? "",
        category: show.body.category ?? "Society & Culture",
        explicit: show.body.explicit ?? false,
        ...(show.body.cover ? { cover: show.body.cover.path } : {}),
        ...(show.body.guid === undefined ? {} : { guid: show.body.guid }),
      };
      return {
        body: details ? { kind: "podcast", files, show: details, episodes: eps } : null,
        id: show?.cid ?? "",
        eps: details ? [...upcoming(eps, now).reverse(), ...outNow(eps, now)] : [],
        cover: "",
        feed: "",
        page: "",
        hosted: resident(),
        city: city.label,
        sent: show !== undefined && !show.pending && episodes.every((e) => !e.pending),
        uploading: false,
        failed: "",
        online: true,
        defaults: { author: "", category: "Society & Culture", explicit: false },
      };
    },
    async saveShow(form: ShowInput) {
      mayPublish();
      const old = read.show;
      const email = clean(form.email, LIMITS.email);
      if (email !== "" && !EMAIL.test(email)) throw new Error("邮箱格式不正确");
      const { email: _email, ...kept } = old?.body ?? ({ title: "", about: "" } as ShowBody);
      const body: ShowBody = {
        ...kept,
        title: clean(form.title, LIMITS.showTitle),
        about: clean(form.about, LIMITS.about),
        author: clean(form.author, LIMITS.author),
        lang: LANG.test(form.lang) ? form.lang : (old?.body.lang ?? "en"),
        category: (CATEGORIES as readonly string[]).includes(form.category) ? form.category : "Society & Culture",
        explicit: form.explicit === true,
        ...(email === "" ? {} : { email }),
        ...(form.cover ? { cover: { path: form.cover.path, ...form.cover.entry } } : {}),
      };
      if (body.title === "") throw new Error("请先填写名称");
      if (body.about === "") throw new Error("请先填写简介");
      if (body.author === "") throw new Error("请先填写主播");
      return write(() => Shows.put(ctx.store, { key: old?.key ?? PLOT, to: ctx.city.now().did, body }));
    },
    async addEpisode(form) {
      mayPublish();
      const show = read.show;
      if (!show) throw new Error("请先新建节目");
      const fields = fieldsOf(form);
      const body: EpisodeBody = { show: ref(show.by, show.key), ...fields, ...fileOf(form) };
      return write(() => Episodes.put(ctx.store, { key: newKey(ctx.clock.now(), fields.title), to: ctx.city.now().did, body }));
    },
    async editEpisode(guid, form) {
      mayPublish();
      const old = read.episodes.find((e) => e.key === guid);
      if (!old) throw new Error("未找到此单集");
      // The guid (the record's key) stays; a new audio file replaces the old one, else the old one stays.
      const body: EpisodeBody = { ...withoutOwn(old.body), ...fieldsOf(form), ...fileOf(form) };
      return write(() => Episodes.put(ctx.store, { key: old.key, to: ctx.city.now().did, body }));
    },
    async removeEpisode(guid) {
      mayPublish();
      const old = read.episodes.find((e) => e.key === guid);
      if (!old) return false;
      return write(() => Episodes.remove(ctx.store, { key: old.key, to: ctx.city.now().did }));
    },
    async unpublishShow() {
      mayPublish();
      const show = read.show;
      if (!show) return false;
      const to = ctx.city.now().did;
      return write(async () => {
        for (const e of read.episodes) await Episodes.remove(ctx.store, { key: e.key, to });
        await Shows.remove(ctx.store, { key: show.key, to });
      });
    },
    retry: reload,
    async keepFile() {
      throw new Error(NO_FILES);
    },
    feedUrl() {
      throw new Error(NO_FEED);
    },
  };
}
