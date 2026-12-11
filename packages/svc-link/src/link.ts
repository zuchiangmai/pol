import { field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { description } from "@pol/contract/svc/link";
import type { MadeBlobs } from "@pol/host";
import {
  Allowance,
  checkUrl,
  fetchPublic as fetchPublicKit,
  isPublicAddress,
  isWho,
  operatedCity,
  type Provider,
  provider,
  SvcFailure,
  type Who,
  whoField,
} from "@pol/svc-kit";
import type { Context } from "cordis";
import {
  type CachedPack,
  type CachedPicture,
  enrichCachedCard,
  extractReadableWebpage,
  FULL_CACHE_CHARS_MAX,
  INLINE_TEXT_MAX,
  isLinkOnlySocialUrl,
  probeRasterDimensions,
  xSyndicationToken,
} from "./extract.ts";

export {
  checkUrl,
  extractReadableWebpage,
  FULL_CACHE_CHARS_MAX,
  INLINE_TEXT_MAX,
  isLinkOnlySocialUrl,
  isPublicAddress,
  probeRasterDimensions,
  xSyndicationToken,
};

export const name = "link";
export const inject = ["svc", "cities", "records"];

export interface Config {
  readonly who: Volatile<Who>;
  readonly perMinute: Volatile<number>;
  readonly running: Volatile<number>;
  readonly maxBytes: Volatile<number>;
  readonly timeoutMs: Volatile<number>;
  readonly cacheMs: Volatile<number>;
  readonly keepMs: Volatile<number>;
}

export const Config = fields<Config>({
  who: field.volatile(whoField("resident")),
  perMinute: field.volatile(field.integer(0, 100_000, 30)),
  running: field.volatile(field.integer(1, 100, 6)),
  maxBytes: field.volatile(field.integer(1_024, 16 * 1024 * 1024, 2 * 1024 * 1024)),
  timeoutMs: field.volatile(field.integer(1_000, 120_000, 15_000)),
  cacheMs: field.volatile(field.integer(0, 86_400_000, 600_000)),
  keepMs: field.volatile(field.integer(60_000, 30 * 86_400_000, 86_400_000)),
});

export interface Card {
  url: string;
  kind: "page" | "image" | "other";
  title: string;
  desc: string;
  site: string;
  image: string;
  author?: string;
  text?: string;
  cache?: CachedPack;
  pictures?: CachedPicture[];
}

export interface Fetched {
  url: string;
  type: string;
  bytes: Uint8Array;
}

export type Fetcher = (url: string, opts: { maxBytes: number; timeoutMs: number }) => Promise<Fetched>;

export const fetchPublic: Fetcher = fetchPublicKit;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function unentity(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[e.toLowerCase()] ?? whole;
  });
}

function clean(text: string, max: number): string {
  const t = unentity(text).replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    const key = (m[1] ?? "").toLowerCase();
    if (!(key in out)) out[key] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return out;
}

export function decodePage(bytes: Uint8Array, type: string): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset.toLowerCase()).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function cardOf(html: string, url: string): Card {
  const metas = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const key = (a.property ?? a.name ?? a.itemprop ?? "").toLowerCase();
    if (key && a.content !== undefined && !metas.has(key)) metas.set(key, a.content);
  }
  const first = (...keys: string[]) => {
    for (const k of keys) {
      const v = metas.get(k)?.trim();
      if (v) return v;
    }
    return "";
  };
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  let image = first("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src");
  if (!image) {
    for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
      const a = attrs(m[0]);
      if ((a.rel ?? "").toLowerCase() === "image_src" && a.href) {
        image = a.href;
        break;
      }
    }
  }
  let absolute = "";
  if (image) {
    try {
      const u = new URL(unentity(image), url);
      if ((u.protocol === "http:" || u.protocol === "https:") && u.toString().length <= 2000) absolute = u.toString();
    } catch {}
  }
  return {
    url,
    kind: "page",
    title: clean(first("og:title", "twitter:title") || titleTag, 200),
    desc: clean(first("og:description", "twitter:description", "description"), 400),
    site: clean(first("og:site_name", "application-name"), 80),
    image: absolute,
  };
}

export function cardOfFetched(f: Fetched): Card {
  const type = f.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type.startsWith("image/")) return { url: f.url, kind: "image", title: "", desc: "", site: "", image: f.url };
  if (type === "text/html" || type === "application/xhtml+xml" || type === "") return cardOf(decodePage(f.bytes, f.type), f.url);
  return { url: f.url, kind: "other", title: "", desc: "", site: "", image: "" };
}

export interface LinkOptions {
  config: LiveFields<Config>;
  fetcher: Fetcher;
  store?: MadeBlobs;
  is(asker: string | undefined, who: Who): boolean;
  now?: () => number;
}

const CACHE_MAX = 256;
const SWEEP_EVERY_MS = 60_000;

function hasSocialApiFallback(url: URL): boolean {
  const host = url.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/^m\./, "");
  return host === "x.com" || host === "twitter.com" || host === "bsky.app" || host === "reddit.com" || host.endsWith(".reddit.com");
}

function blobsStillPresent(card: Card, store: MadeBlobs | undefined): boolean {
  if (!store) return true;
  if (card.cache && !store.has(card.cache.ref)) return false;
  if (card.pictures && card.pictures.some((p) => !store.has(p.ref))) return false;
  return true;
}

export function linkProvider(opts: LinkOptions): Provider {
  const { config, fetcher, store, is } = opts;
  const now = opts.now ?? Date.now;
  const minute = new Allowance(60_000, now);
  const cache = new Map<string, { card: Card; at: number }>();
  let running = 0;
  let swept = 0;
  return provider(
    description,
    {
      async card(input, ctx) {
        const url = checkUrl(input.url);
        if (!url) throw new SvcFailure("bad", "not an http or https URL of at most 2000 characters");
        const wantCache = input.cache === true;
        const target = url.toString();
        const cacheKey = `${wantCache ? "1" : "0"}:${target}`;
        const t = now();
        if (store && t - swept >= SWEEP_EVERY_MS) {
          swept = t;
          store.sweep(t - readLive(config.keepMs));
        }
        const hit = cache.get(cacheKey);
        if (hit && t - hit.at < readLive(config.cacheMs) && (!wantCache || blobsStillPresent(hit.card, store))) {
          cache.delete(cacheKey);
          cache.set(cacheKey, hit);
          return { ...hit.card };
        }
        minute.take([`p:${ctx.asker ?? ""}`, config.perMinute]);
        if (running >= readLive(config.running)) throw new SvcFailure("busy", "this service is busy; try again shortly");
        running++;
        try {
          const timeoutMs = readLive(config.timeoutMs);
          const maxBytes = readLive(config.maxBytes);
          let fetched: Fetched | null = null;
          let fetchErr: unknown;
          try {
            fetched = await fetcher(target, { maxBytes, timeoutMs });
          } catch (err) {
            fetchErr = err;
          }
          if (!fetched && !(wantCache && hasSocialApiFallback(url))) {
            throw fetchErr instanceof Error ? fetchErr : new SvcFailure("unreachable", "the page could not be fetched");
          }
          const baseCard: Card = fetched ? cardOfFetched(fetched) : { url: target, kind: "page", title: "", desc: "", site: "", image: "" };
          let decodedHtml: string | null = null;
          if (fetched) {
            const mime = fetched.type.split(";")[0]?.trim().toLowerCase() ?? "";
            if (mime === "text/html" || mime === "application/xhtml+xml" || mime === "") {
              decodedHtml = decodePage(fetched.bytes, fetched.type);
            }
          }
          const card = wantCache
            ? await enrichCachedCard({
                targetUrl: target,
                baseCard,
                fetchedPage: fetched,
                decodedHtml,
                fetcher,
                ...(store ? { store } : {}),
                now,
                timeoutMs,
              })
            : baseCard;
          if (!fetched && !card.text && !card.title) {
            throw fetchErr instanceof Error ? fetchErr : new SvcFailure("unreachable", "the page could not be fetched");
          }
          cache.set(cacheKey, { card, at: now() });
          if (cache.size > CACHE_MAX) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
          return { ...card };
        } finally {
          running--;
        }
      },
    },
    (asker) => is(asker, readLive(config.who)),
  );
}

export function apply(ctx: Context, config: LiveFields<Config>): void {
  const city = operatedCity(ctx, name);
  const store = ctx.records.madeBlobs("link");
  store.sweep(Date.now() - readLive(config.keepMs));
  ctx.svc.provide(city, linkProvider({ config, fetcher: fetchPublic, store, is: (asker, who) => isWho(ctx, city, asker, who) }));
}

export { description };
