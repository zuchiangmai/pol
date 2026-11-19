// What 播客 hands to the view that came with pol (V0.2's podcast page): the
// person's own show and its episodes, read from the records on this device
// and kept in memory, so the view never waits. The compartment has no clock,
// no timer and no network; the time is ctx.clock's. A cover and the audio
// are kept with ctx.files and shown by their CID; the feed's address is the
// city's feed service's (svc.feed), asked once per show while it runs.
//
// V0.2 kept a show as one site/tree record with every episode in it; pol
// keeps a pod/show and one pod/episode each. The person's show is theirs at
// the key "podcast" (V0.2's plot), else their newest.

import { type AppContext, type Item, newKey, notYet, type PAGE_SERVICES, type RecordType, ref } from "@pol/app-kit";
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
import type { BlobRef } from "@pol/zu";
import type { Episode, Show } from "./index.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "files", "svc.feed">;

/** What a show may keep (V0.2's lib/podcast.js IMAGES and AUDIO). */
const KEEPS = ["image/jpeg", "image/png", "audio/mpeg", "audio/mp4"];
/** Where the city's host serves a file by its CID (specs/retrieval.md; packages/host rasl.ts). */
const SERVED = "/.well-known/rasl/";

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
  /** The reading under way; a change heard meanwhile (`again`) is read once more before it ends. */
  let reading: Promise<void> | undefined;
  let again = false;
  /** Blob references of the files kept this time, by CID: a record refers to its file with one. */
  const kept = new Map<string, BlobRef>();
  /** How each file of the show stands, read with the records. */
  let fileStates = new Map<string, string>();
  /** The feed's address per show, as the feed service said it. */
  const feeds = new Map<string, string>();

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const me = (): string => ctx.city.now().me ?? "";

  const readOnce = async (): Promise<void> => {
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
      const cids = [show?.body.cover?.cid, ...read.episodes.map((e) => e.body.file?.cid)].filter((c): c is string => !!c);
      fileStates = new Map(await Promise.all(cids.map(async (c) => [c, await ctx.files.state(c).catch(() => "absent")] as const)));
      if (at !== undefined) await askFeed(at);
    }
  };
  /** Reads again, one reading at a time; whoever waits for it waits for every change heard meanwhile too. */
  const load = (): Promise<void> => {
    if (reading) {
      again = true;
      return reading;
    }
    reading = (async () => {
      try {
        do {
          again = false;
          await readOnce();
          say();
        } while (again);
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  };
  const reload = (): void => void load().catch(() => undefined);

  /** Asks the feed service where the show's feed is, once per show; forgets it when the city stops running the service. */
  async function askFeed(show: string): Promise<void> {
    const feed = ctx["svc.feed"];
    if (!feed) {
      feeds.clear();
      return;
    }
    if (feeds.has(show)) return;
    try {
      const got = await feed.call("url", { show });
      if (typeof got.url === "string" && got.url !== "") feeds.set(show, got.url);
    } catch {
      // Not now (no network, the host said no): asked again at the next reading.
    }
  }
  /** Where the host serves a file, when the feed's address has told where the host is; undefined otherwise. */
  const servedAt = (cid: string): string | undefined => {
    const at = read.show && feeds.get(ref(read.show.by, read.show.key));
    const origin = at === undefined ? undefined : /^https?:\/\/[^/]+/.exec(at)?.[0];
    return origin === undefined ? undefined : `${origin}${SERVED}${cid}`;
  };

  // Records change behind the view, and files reach the city's host: read again.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "podcast.show");
  ctx.effect(() => ctx.files.watch(reload), "podcast.files");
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
  /** A kept file as a record names it: path, hash, type, size, CID and blob reference. */
  const fileAt = (file: { readonly path: string; readonly entry: PodcastFile }, missing: string): NonNullable<EpisodeBody["file"]> => {
    const cid = file.entry.cid;
    const blob = cid === undefined ? undefined : kept.get(cid);
    if (cid === undefined || blob === undefined) throw new Error(missing);
    return { path: file.path, hash: file.entry.hash, mime: file.entry.mime, size: file.entry.size, cid, blob };
  };
  const fileOf = (form: EpisodeInput): Pick<EpisodeBody, "file" | "dur" | "audio"> => {
    if (!form.file) return {};
    const file = fileAt(form.file, "请先选择音频");
    const audio = servedAt(file.cid as string);
    return { file, dur: form.file.dur, ...(audio === undefined ? {} : { audio }) };
  };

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
      const entry = (f: NonNullable<EpisodeBody["file"]>): PodcastFile => ({
        hash: f.hash,
        mime: f.mime,
        size: f.size,
        ...(f.cid === undefined ? {} : { cid: f.cid }),
      });
      if (show?.body.cover) files[show.body.cover.path] = entry(show.body.cover);
      for (const e of episodes) if (e.body.file) files[e.body.file.path] = entry(e.body.file);
      const waiting = [...fileStates.values()].some((state) => state === "pending");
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
        cover: show?.body.cover?.cid ?? "",
        coverType: show?.body.cover?.mime ?? "",
        feeds: ctx["svc.feed"] !== undefined,
        feed: (show && feeds.get(ref(show.by, show.key))) ?? "",
        page: "",
        hosted: resident(),
        city: city.label,
        sent: show !== undefined && !show.pending && episodes.every((e) => !e.pending) && !waiting,
        uploading: false,
        failed: "",
        online: true,
        defaults: { author: "", category: "Society & Culture", explicit: false },
      };
    },
    async saveShow(form: ShowInput) {
      mayPublish();
      const old = read.show;
      // A show has a cover, as in V0.2.
      const cover = form.cover ? fileAt(form.cover, "请先选择封面") : old?.body.cover;
      if (!cover) throw new Error("请先选择封面");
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
        cover,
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
      // An episode has its audio, as in V0.2.
      if (!form.file) throw new Error("请先选择音频");
      const fields = fieldsOf(form);
      const body: EpisodeBody = { show: ref(show.by, show.key), ...fields, ...fileOf(form) };
      return write(() => Episodes.put(ctx.store, { key: newKey(ctx.clock.now(), fields.title), to: ctx.city.now().did, body }));
    },
    async editEpisode(guid, form) {
      mayPublish();
      const old = read.episodes.find((e) => e.key === guid);
      if (!old) throw new Error("未找到此单集");
      // The guid (the record's key) stays; a new audio file replaces the old one, else the old one stays.
      const next: EpisodeBody = { ...withoutOwn(old.body), ...fieldsOf(form), ...fileOf(form) };
      // An episode written before the feed said where the host is gets its audio's address now.
      const audio = next.audio ?? (next.file?.cid === undefined ? undefined : servedAt(next.file.cid));
      const body: EpisodeBody = audio === undefined ? next : { ...next, audio };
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
    async keepFile(file) {
      if (!KEEPS.includes(file.mime)) throw notYet(NO_FILES);
      const got = await ctx.files.put(file.bytes, file.mime);
      kept.set(got.cid, got.ref);
      return { hash: file.hash, mime: got.type, size: got.size, cid: got.cid };
    },
    feedUrl() {
      const show = read.show;
      const url = show && feeds.get(ref(show.by, show.key));
      if (url === undefined) throw notYet(NO_FEED);
      return url;
    },
  };
}
