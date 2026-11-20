// link: a link's card, its title, description, site name and picture
// (ARCHITECTURE.md "能力的先后顺序" 5), as V0.2's link preview made it. The
// host fetches the page itself: only http(s), only addresses on the public
// internet (checked at every redirect, and the connection goes to the address
// that was checked), at most five redirects, the first 512 KB of a page, six
// fetches at once, 30 cards a person a minute, a card kept ten minutes. No
// headless browser here: a picture of the page is the shot service's (shot.ts).
// No key.
//
//   link/card  { url } → { url, kind, title, desc, site, image }

import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { field, fields } from "@pol/boot/config";
import { service } from "@pol/zu";
import type { Context } from "cordis";
import { type Provider, provider, SvcFailure } from "../svc.ts";
import { Allowance, isWho, operatedCity, type Who, whoField } from "./svc-kit.ts";

export const name = "link";
export const inject = ["svc", "cities"];

export interface Config {
  readonly who: Who;
  /** Cards a person may ask for a minute. */
  readonly perMinute: number;
  /** Fetches at once for the whole city. */
  readonly running: number;
  /** The most of a page read, in bytes. */
  readonly maxBytes: number;
  readonly timeoutMs: number;
  /** How long a card is kept and given again without fetching. */
  readonly cacheMs: number;
}

export const Config = fields<Config>({
  who: whoField("resident"),
  perMinute: field.integer(0, 100_000, 30),
  running: field.integer(1, 100, 6),
  maxBytes: field.integer(1_024, 16 * 1024 * 1024, 512 * 1024),
  timeoutMs: field.integer(1_000, 120_000, 15_000),
  cacheMs: field.integer(0, 86_400_000, 600_000),
});

export const description = service({
  $type: "svc",
  v: 1,
  name: "link",
  doc: "Gives a link's card: its title, description, site name and picture, as the page states them.",
  calls: {
    card: {
      doc: "Fetches the page at a URL and reads its card.",
      args: { type: "map", req: ["url"], fields: { url: { type: "string", doc: "An http or https URL, at most 2000 characters." } } },
      ret: {
        type: "map",
        req: ["url", "kind", "title", "desc", "site", "image"],
        fields: {
          url: { type: "string", doc: "Where the page was found, after redirects." },
          kind: { type: "string", doc: "page, image (the URL is a picture itself) or other." },
          title: { type: "string" },
          desc: { type: "string" },
          site: { type: "string" },
          image: { type: "string", doc: "The picture's absolute http(s) URL; empty when there is none." },
        },
      },
      errs: {
        blocked: "The URL's host is not on the public internet.",
        unreachable: "The page could not be fetched: no answer, an error, or too slow.",
      },
    },
  },
});

export interface Card {
  url: string;
  kind: "page" | "image" | "other";
  title: string;
  desc: string;
  site: string;
  image: string;
}

/** What a fetch gave: the final URL, its media type and the first bytes of its body. */
export interface Fetched {
  url: string;
  type: string;
  bytes: Uint8Array;
}

/** Who fetches: a page on the public internet. Throws SvcFailure blocked or unreachable. */
export type Fetcher = (url: string, opts: { maxBytes: number; timeoutMs: number }) => Promise<Fetched>;

// ------------------------------------------------------------ addresses

function v4(ip: string): number[] {
  return ip.split(".").map(Number);
}

/** Whether an IP address is on the public internet: not private, loopback, link-local, shared, reserved or multicast. */
export function isPublicAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const [a = 0, b = 0, c = 0] = v4(ip);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (kind === 6) {
    const lower = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped?.[1]) return isPublicAddress(mapped[1]);
    // Only global unicast, 2000::/3, and not documentation (2001:db8::/32) or 6to4 (2002::/16), which can wrap a private IPv4.
    const first = Number.parseInt(lower.split(":")[0] || "0", 16);
    if (first < 0x2000 || first > 0x3fff) return false;
    if (lower.startsWith("2001:db8:") || lower.startsWith("2002:")) return false;
    return true;
  }
  return false;
}

/** An http(s) URL of at most 2000 characters, or undefined. */
export function checkUrl(text: string): URL | undefined {
  if (text.length < 1 || text.length > 2000 || !/^https?:\/\//i.test(text)) return undefined;
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------ fetching

const UA = "Mozilla/5.0 (compatible; pol link preview)";

/** The address to connect to for a host name: every address it resolves to must be public, and the first is used. */
async function publicAddress(host: string): Promise<{ address: string; family: number }> {
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) {
    if (!isPublicAddress(bare)) throw new SvcFailure("blocked");
    return { address: bare, family: isIP(bare) };
  }
  let found: { address: string; family: number }[];
  try {
    found = await lookup(bare, { all: true });
  } catch {
    throw new SvcFailure("unreachable", "the host name does not resolve");
  }
  const first = found[0];
  if (!first || found.some((a) => !isPublicAddress(a.address))) throw new SvcFailure("blocked");
  return first;
}

/** One GET, connecting to the address that was checked. */
function get(url: URL, address: { address: string; family: number }, opts: { maxBytes: number; timeoutMs: number }) {
  return new Promise<{ status: number; location?: string; type: string; bytes: Uint8Array }>((resolve, reject) => {
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = request(
      url,
      {
        method: "GET",
        headers: { "user-agent": UA, "accept-language": "zh-CN,zh;q=0.9,en;q=0.8", "accept-encoding": "identity" },
        // The name was resolved and checked already: connect there, so a second answer cannot point elsewhere.
        lookup: ((_host: string, options: { all?: boolean }, done: (...args: unknown[]) => void) =>
          options.all ? done(null, [address]) : done(null, address.address, address.family)) as never,
        timeout: opts.timeoutMs,
      },
      (res: IncomingMessage) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        const type = String(res.headers["content-type"] ?? "");
        if (status !== 200) {
          res.resume();
          resolve({ status, type, bytes: new Uint8Array(), ...(location ? { location } : {}) });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          // A page is read only so far: the card is at its start.
          if (size >= opts.maxBytes) res.destroy();
        });
        const done = () => resolve({ status, type, bytes: new Uint8Array(Buffer.concat(chunks).subarray(0, opts.maxBytes)) });
        res.on("end", done);
        res.on("close", done);
        res.on("error", done);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

/** Fetches a page on the public internet, following at most five redirects, each checked. */
export const fetchPublic: Fetcher = async (text, opts) => {
  let url = checkUrl(text);
  if (!url) throw new SvcFailure("bad", "not an http or https URL");
  const deadline = Date.now() + opts.timeoutMs;
  for (let hop = 0; hop <= 5; hop++) {
    if (url.port !== "" && url.port !== "80" && url.port !== "443") throw new SvcFailure("blocked", "only the ports 80 and 443");
    const address = await publicAddress(url.hostname);
    const left = deadline - Date.now();
    if (left <= 0) throw new SvcFailure("unreachable", "the page is too slow");
    let answer: Awaited<ReturnType<typeof get>>;
    try {
      answer = await get(url, address, { maxBytes: opts.maxBytes, timeoutMs: Math.min(left, 6_000) });
    } catch {
      throw new SvcFailure("unreachable", "the page could not be fetched");
    }
    if ([301, 302, 303, 307, 308].includes(answer.status) && answer.location) {
      const next = checkUrl(new URL(answer.location, url).toString());
      if (!next) throw new SvcFailure("unreachable", "the page redirects to something that is not http or https");
      url = next;
      continue;
    }
    if (answer.status !== 200) throw new SvcFailure("unreachable", `the page answered ${answer.status}`);
    return { url: url.toString(), type: answer.type, bytes: answer.bytes };
  }
  throw new SvcFailure("unreachable", "too many redirects");
};

// ------------------------------------------------------------ reading a card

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

/** Whitespace collapsed, cut to `max` characters with an ellipsis. */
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

/** The text of a page: the charset its header or its first 4 KB names, else UTF-8. */
export function decodePage(bytes: Uint8Array, type: string): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset.toLowerCase()).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** A page's card, from its meta tags as V0.2 read them: og:, then twitter:, then the plain ones. */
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
    } catch {
      // not a URL: no picture
    }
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

/** The card of what was fetched: a page's meta tags, a picture itself, or nothing for anything else. */
export function cardOfFetched(f: Fetched): Card {
  const type = f.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type.startsWith("image/")) return { url: f.url, kind: "image", title: "", desc: "", site: "", image: f.url };
  if (type === "text/html" || type === "application/xhtml+xml" || type === "") return cardOf(decodePage(f.bytes, f.type), f.url);
  return { url: f.url, kind: "other", title: "", desc: "", site: "", image: "" };
}

export interface LinkOptions {
  config: Config;
  fetcher: Fetcher;
  is(asker: string | undefined, who: Who): boolean;
  now?: () => number;
}

const CACHE_MAX = 256;

/** The link service as a provider for zu-svc. */
export function linkProvider(opts: LinkOptions): Provider {
  const { config, fetcher, is } = opts;
  const now = opts.now ?? Date.now;
  const minute = new Allowance(60_000, now);
  const cache = new Map<string, { card: Card; at: number }>();
  let running = 0;
  return provider(
    description,
    {
      async card(input, ctx) {
        const url = checkUrl(input.url);
        if (!url) throw new SvcFailure("bad", "not an http or https URL of at most 2000 characters");
        const key = url.toString();
        const hit = cache.get(key);
        if (hit && now() - hit.at < config.cacheMs) {
          cache.delete(key);
          cache.set(key, hit);
          return { ...hit.card };
        }
        minute.take([`p:${ctx.asker ?? ""}`, config.perMinute]);
        if (running >= config.running) throw new SvcFailure("busy", "this service is busy; try again shortly");
        running++;
        try {
          const card = cardOfFetched(await fetcher(key, { maxBytes: config.maxBytes, timeoutMs: config.timeoutMs }));
          cache.set(key, { card, at: now() });
          if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
          return { ...card };
        } finally {
          running--;
        }
      },
    },
    (asker) => is(asker, config.who),
  );
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  ctx.svc.provide(city, linkProvider({ config, fetcher: fetchPublic, is: (asker, who) => isWho(ctx, city, asker, who) }));
}
