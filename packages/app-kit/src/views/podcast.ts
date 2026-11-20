// What 播客 hands to its view (ctx.views.show("podcast", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/podcast/view.jsx): the
// person's own show, its episodes, and the actions on them, in the shape
// V0.2's index.js handed its view. Every reader answers at once, from what
// the app has already read; `onChange` says when the answers changed.
//
// Covers and audio are kept through the device's file service (`keepFile`)
// and shown by their CID (os.file). The feed's address is the city's feed
// service's (svc.feed): without it, `feed` is "" and `feedUrl` throws.

/** A file in a show, by its SHA-256 (V0.2's files entry); `cid` once it is kept. */
export interface PodcastFile {
  readonly hash: string;
  readonly mime: string;
  readonly size: number;
  /** The file's CID, given by `keepFile`. */
  readonly cid?: string;
}

/** The show as V0.2's view reads it (V0.2's site/tree body `show`). */
export interface PodcastShow {
  readonly title: string;
  readonly about: string;
  readonly author: string;
  readonly email?: string;
  readonly lang: string;
  readonly category: string;
  readonly explicit: boolean;
  /** The cover's path in `files`. */
  readonly cover?: string;
  /** podcast:guid; set once the city hosts the feed it is made from. */
  readonly guid?: string;
}

/** One episode as V0.2's view reads it. */
export interface PodcastEpisode {
  /** Fixed when the episode is made (pol: its record key). */
  readonly guid: string;
  readonly title: string;
  readonly notes: string;
  /** When it comes out, in milliseconds; later than now: scheduled. */
  readonly at: number;
  /** Seconds; 0 when no audio was carried. */
  readonly dur: number;
  /** The audio's path in `files`, when there is one. */
  readonly file?: string;
  readonly n?: number;
  readonly season?: number;
  readonly type?: EpisodeType;
  /** True while the city's host has not kept this episode yet. */
  readonly pending: boolean;
}

/** V0.2's body of one version of a show. */
export interface PodcastBody {
  readonly kind: "podcast";
  readonly files: Readonly<Record<string, PodcastFile>>;
  readonly show: PodcastShow;
  readonly episodes: readonly PodcastEpisode[];
}

export interface PodcastState {
  /** The person's show; null when they have none. */
  readonly body: PodcastBody | null;
  /** The show's record version (its CID); "" when there is none. */
  readonly id: string;
  /** Scheduled episodes first (soonest last), then those out, newest first. */
  readonly eps: readonly PodcastEpisode[];
  /** The cover's CID, shown with os.file (FileImage, useFile); "" with none. */
  readonly cover: string;
  /** The cover's media type. */
  readonly coverType: string;
  /** Whether the city runs its feed service: without it a show has no feed, and the page says so once. */
  readonly feeds: boolean;
  /** The feed's address, from the city's feed service; "" while the city does not run it, or has not said it yet (see `feedUrl`). */
  readonly feed: string;
  /** The show's page; "" until the city's host serves one (it serves the feed, not a page). */
  readonly page: string;
  /** Whether the person may publish a show here: they are a resident of the city. */
  readonly hosted: boolean;
  /** The city's name, for the line that says who may publish. */
  readonly city: string;
  /** True once the city's host has kept the show, every episode, and their cover and audio. */
  readonly sent: boolean;
  /** pol sends records itself; nothing is uploaded by the app. */
  readonly uploading: boolean;
  readonly failed: string;
  /** pol keeps writing with no network; the page is never told it is off. */
  readonly online: boolean;
  /** What a new show's form starts with. `lang` is left to the page, which knows the person's language. */
  readonly defaults: { readonly author: string; readonly category: string; readonly explicit: boolean };
}

/** The show's form, as V0.2's view fills it. `cover` is a file already kept (`keepFile`). */
export interface ShowInput {
  readonly title: string;
  readonly about: string;
  readonly author: string;
  readonly email: string;
  readonly lang: string;
  readonly category: string;
  readonly explicit: boolean;
  readonly cover?: { readonly path: string; readonly entry: PodcastFile } | null;
}

/** One episode's form. `at` in milliseconds (not a number: now); `n`, `season` as typed. */
export interface EpisodeInput {
  readonly title: string;
  readonly notes: string;
  readonly at: number;
  readonly n?: string | number;
  readonly season?: string | number;
  readonly type?: string;
  /** An audio file already kept (`keepFile`), with its length in seconds. */
  readonly file?: { readonly path: string; readonly entry: PodcastFile; readonly dur: number } | null;
}

export interface PodcastApi {
  readonly me: string;
  readonly LANGS: readonly string[];
  onChange(listener: () => void): () => void;
  state(): PodcastState;
  /** Makes the person's show, or saves its details. False when nothing was written. */
  saveShow(form: ShowInput): Promise<boolean>;
  addEpisode(form: EpisodeInput): Promise<boolean>;
  /** The episode keeps its guid. */
  editEpisode(guid: string, form: EpisodeInput): Promise<boolean>;
  removeEpisode(guid: string): Promise<boolean>;
  /** Takes the show and its episodes down. */
  unpublishShow(): Promise<boolean>;
  /** Reads again; pol's kernel delivers what waits by itself. */
  retry(): void;
  /** Keeps a cover or an audio file on this device at once (the host gets it with the record that refers to it); its entry with its CID. */
  keepFile(file: PodcastFile & { readonly bytes: Uint8Array }): Promise<PodcastFile>;
  /** The show's feed address, from the city's feed service; throws while there is none. */
  feedUrl(): string;
}

/** Languages a show may be in (V0.2's LANGS: what Apple takes). */
export const LANGS = ["zh-CN", "zh-TW", "en", "ja", "ko", "th", "vi", "id", "hi", "es", "fr", "de", "pt", "ru", "my"] as const;

/** Apple's first-level categories (V0.2's lib/podcast.js). */
export const CATEGORIES = [
  "Arts",
  "Business",
  "Comedy",
  "Education",
  "Fiction",
  "Government",
  "History",
  "Health & Fitness",
  "Kids & Family",
  "Leisure",
  "Music",
  "News",
  "Religion & Spirituality",
  "Science",
  "Society & Culture",
  "Sports",
  "Technology",
  "True Crime",
  "TV & Film",
] as const;

export const EPISODE_TYPES = ["full", "trailer", "bonus"] as const;
export type EpisodeType = (typeof EPISODE_TYPES)[number];

/** Why `keepFile` fails for a file that is neither a cover nor audio. */
export const NO_FILES = "a show keeps only its cover (JPEG, PNG) and audio (MP3, M4A)";
/** Why `feedUrl` fails while the city does not run its feed service. */
export const NO_FEED = "the city's host does not serve podcast feeds";
