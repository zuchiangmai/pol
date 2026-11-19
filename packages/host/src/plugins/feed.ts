// feed: a podcast's RSS feed, served by the host at a public URL, so that
// podcast apps and directories can subscribe without running any script
// (ARCHITECTURE.md "能力的先后顺序" 6). The feed is built on each request
// from the records the podcast app writes (market/podcast): a show is a
// `pod/show` record (key: its slug, body { title, about }) and an episode a
// `pod/episode` record (body { show: "<did>~<slug>", title, about, audio?,
// at }), both signed by the maker to the city. Only a show whose maker is a
// resident now is served; only its maker's episodes count, those with an
// audio URL and an `at` that has come, newest first, at most 500 (V0.2's
// EPISODES_MAX). The XML follows V0.2's feed: RSS 2.0 with the itunes and
// podcast namespaces, an ETag, and 304 for a feed not changed. No key.
//
//   GET /.well-known/pol-feed/<did>~<slug>.xml   the feed
//   feed/url  { show } → { path, url }           where it is, for an app to show

import { createHash } from "node:crypto";
import { field, fields } from "@pol/boot/config";
import { type Cid, type Description, decode, isDid, resolvePath, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { CORS, problem } from "../respond.ts";
import type { Storage } from "../storage.ts";
import { type Provider, SvcFailure } from "../svc.ts";
import { asObject, operatedCity } from "./svc-kit.ts";

export const name = "feed";
export const inject = ["svc", "cities", "records", "http"];

export const SHOW_TYPE = "pod/show";
export const EPISODE_TYPE = "pod/episode";
/** The slug of a show, as the podcast app makes it. */
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PATH = "pol-feed/";

export interface Config {
  /** The public origin the feed's own links name, such as https://zuchiangmai.com; default: the origin a request came to. */
  readonly origin: string;
  /** The language the feeds state, such as zh-cn. */
  readonly language: string;
  readonly maxEpisodes: number;
}

export const Config = fields<Config>({
  origin: field.string(""),
  language: field.string("zh-cn"),
  maxEpisodes: field.integer(1, 10_000, 500),
});

export const description: Description = {
  $type: "svc",
  v: 1,
  name: "feed",
  doc: "Serves a podcast's RSS feed, built from its pod/show and pod/episode records, at a public URL.",
  calls: {
    url: {
      doc: "Where the feed of a show is.",
      args: { type: "map", req: ["show"], fields: { show: { type: "string", doc: "The show: <did>~<slug>, as episodes name it." } } },
      ret: {
        type: "map",
        req: ["path", "url"],
        fields: {
          path: { type: "string", doc: "The feed's path on this host." },
          url: { type: "string", doc: "The feed's full URL when the host knows its public origin; otherwise the path." },
        },
      },
    },
  },
};

export interface Show {
  did: string;
  slug: string;
  title: string;
  about: string;
  at: number;
}

export interface Episode {
  key: string;
  title: string;
  about: string;
  audio: string;
  at: number;
  /** The audio file's size in bytes, when the episode's record says it (`file.size`); 0 when it does not. */
  size: number;
  /** The audio file's media type, when the record says it (`file.mime`); else told from the address. */
  mime: string;
}

/** "<did>~<slug>" read back, or undefined. */
export function parseShow(ref: string): { did: string; slug: string } | undefined {
  const at = ref.lastIndexOf("~");
  const did = ref.slice(0, at);
  const slug = ref.slice(at + 1);
  return at > 0 && isDid(did) && SLUG.test(slug) ? { did, slug } : undefined;
}

export function feedPath(ref: string): string {
  return `/.well-known/${PATH}${ref}.xml`;
}

function bodyOf(storage: Storage, did: string, cid: Cid | null): ValueMap | undefined {
  if (!cid) return undefined;
  const bytes = storage.existing(did)?.getBody(cid);
  if (!bytes) return undefined;
  return asObject(decode(bytes)) as ValueMap | undefined;
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : 0);

/** An http(s) URL, or undefined. */
function httpUrl(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 2000) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** The show and its episodes as the host holds them now; undefined when there is no such show to the city. */
export function readShow(storage: Storage, city: string, did: string, slug: string, now: number, max: number) {
  const store = storage.existing(did);
  if (!store) return undefined;
  const { refersTo } = resolvePath(store.atPath(SHOW_TYPE, slug), storage.lookup);
  if (!refersTo || refersTo.header.to !== city) return undefined;
  const body = bodyOf(storage, did, refersTo.header.body);
  if (!body) return undefined;
  const show: Show = { did, slug, title: str(body.title, 200), about: str(body.about, 4000), at: num(refersTo.header.at) };
  const ref = `${did}~${slug}`;
  const episodes: Episode[] = [];
  const paths = new Set<string>();
  for (const held of store.select({ type: EPISODE_TYPE, to: city })) paths.add(held.header.key);
  for (const key of paths) {
    const current = resolvePath(store.atPath(EPISODE_TYPE, key), storage.lookup).refersTo;
    if (!current || current.header.to !== city) continue;
    const e = bodyOf(storage, did, current.header.body);
    const audio = httpUrl(e?.audio);
    if (!e || e.show !== ref || !audio) continue;
    const at = num(e.at);
    if (at > now) continue;
    // What the record says of the kept file (播客 writes `file: { size, mime, … }`): a podcast app wants the size.
    const file = e.file !== null && typeof e.file === "object" && !Array.isArray(e.file) ? (e.file as Record<string, unknown>) : {};
    const size = Math.max(0, Math.trunc(num(file.size)));
    const mime = typeof file.mime === "string" && /^audio\/[\w.+-]{1,40}$/.test(file.mime) ? file.mime : audioType(audio);
    episodes.push({ key, title: str(e.title, 200), about: str(e.about, 4000), audio, at, size, mime });
  }
  episodes.sort((a, b) => b.at - a.at || (a.key < b.key ? 1 : -1));
  return { show, episodes: episodes.slice(0, max) };
}

/** XML text: the characters XML forbids taken out, and & < > " escaped. */
function x(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters XML 1.0 does not allow
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
  );
}

/** RFC 2822 in GMT, as RSS dates are written. */
function rfc2822(ms: number): string {
  return new Date(Number.isFinite(ms) && ms > 0 ? ms : 0).toUTCString();
}

/** The podcast namespace's guid: a UUIDv5 of the feed URL without its scheme and trailing slash. */
export function podcastGuid(feedUrl: string): string {
  const ns = Buffer.from("ead4c236bf5858c6a2c6a6b28d128cb6", "hex");
  const name = feedUrl.replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "");
  const h = createHash("sha1").update(ns).update(name).digest().subarray(0, 16);
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x50;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  const hex = h.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function audioType(url: string): string {
  const path = new URL(url).pathname.toLowerCase();
  if (path.endsWith(".m4a") || path.endsWith(".mp4")) return "audio/mp4";
  if (path.endsWith(".ogg") || path.endsWith(".opus")) return "audio/ogg";
  if (path.endsWith(".wav")) return "audio/wav";
  return "audio/mpeg";
}

/** The RSS 2.0 feed of a show, as V0.2 wrote one. */
export function feedXml(show: Show, episodes: readonly Episode[], feedUrl: string, language: string, now: number): string {
  const home = new URL("/", feedUrl).toString();
  const built = Math.max(show.at, ...episodes.map((e) => e.at));
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">',
    "<channel>",
    `<title>${x(show.title)}</title>`,
    `<link>${x(home)}</link>`,
    `<description>${x(show.about || show.title)}</description>`,
    `<language>${x(language.toLowerCase())}</language>`,
    "<generator>pol</generator>",
    `<lastBuildDate>${rfc2822(built > 0 && built <= now ? built : now)}</lastBuildDate>`,
    `<atom:link href="${x(feedUrl)}" rel="self" type="application/rss+xml"/>`,
    `<itunes:new-feed-url>${x(feedUrl)}</itunes:new-feed-url>`,
    "<itunes:explicit>false</itunes:explicit>",
    "<itunes:type>episodic</itunes:type>",
    `<podcast:guid>${podcastGuid(feedUrl)}</podcast:guid>`,
  ];
  const newest = episodes[0];
  if (newest) lines.push(`<pubDate>${rfc2822(newest.at)}</pubDate>`);
  for (const e of episodes) {
    lines.push(
      "<item>",
      `<title>${x(e.title)}</title>`,
      `<guid isPermaLink="false">${x(`${show.did}~${e.key}`)}</guid>`,
      `<pubDate>${rfc2822(e.at)}</pubDate>`,
      `<link>${x(`${home}#${e.key}`)}</link>`,
      `<description>${x(e.about || e.title)}</description>`,
      // The record states no length; 0 is what RSS readers take for "not known".
      `<enclosure url="${x(e.audio)}" length="${e.size}" type="${x(e.mime)}"/>`,
      "<itunes:episodeType>full</itunes:episodeType>",
      "<itunes:explicit>false</itunes:explicit>",
      "</item>",
    );
  }
  lines.push("</channel>", "</rss>", "");
  return lines.join("\n");
}

export interface FeedOptions {
  config: Config;
  storage: Storage;
  city: string;
  /** Whether `did` is a resident of the city now. */
  resident(did: string): boolean;
  now?: () => number;
}

/** GET and HEAD of a feed: the XML, with an ETag; 304 when it has not changed; 404 for no such show. */
export function answerFeed(req: Request, rest: string, opts: FeedOptions): Response {
  const now = (opts.now ?? Date.now)();
  const ref = decodeURIComponent(rest).replace(/\.xml$/, "");
  const parsed = rest.endsWith(".xml") ? parseShow(ref) : undefined;
  if (!parsed || !opts.resident(parsed.did)) return problem(404, "no such show");
  const found = readShow(opts.storage, opts.city, parsed.did, parsed.slug, now, opts.config.maxEpisodes);
  if (!found) return problem(404, "no such show");
  const origin = opts.config.origin.replace(/\/$/, "") || new URL(req.url).origin;
  const xml = feedXml(found.show, found.episodes, `${origin}${feedPath(ref)}`, opts.config.language, now);
  const bytes = new TextEncoder().encode(xml);
  const etag = `"${createHash("sha256").update(bytes).digest("hex")}"`;
  const headers = {
    "content-type": "application/rss+xml; charset=utf-8",
    "cache-control": "no-cache",
    etag,
    "access-control-expose-headers": "ETag",
    ...CORS,
  };
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(req.method === "HEAD" ? null : bytes, {
    status: 200,
    headers: { ...headers, "content-length": String(bytes.length) },
  });
}

/** The feed service's zu-svc side: where a show's feed is. */
export function feedProvider(config: Config): Provider {
  return {
    description,
    async call(_call, input) {
      const ref = input.show as string;
      if (!parseShow(ref)) throw new SvcFailure("bad", "show is <did>~<slug>");
      const path = feedPath(ref);
      return { path, url: config.origin ? `${config.origin.replace(/\/$/, "")}${path}` : path };
    },
  };
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const opts: FeedOptions = {
    config,
    storage: ctx.records.storage,
    city,
    resident: (did) => ctx.cities.state(city).residents.has(did),
  };
  ctx.http.mount({ path: PATH, methods: ["GET", "HEAD"], handle: async (req, rest) => answerFeed(req, rest, opts) });
  ctx.svc.provide(city, feedProvider(config));
}
