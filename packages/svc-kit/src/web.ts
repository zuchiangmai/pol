import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { checkUrl, isPublicAddress } from "./address.ts";
import { type AiBilling, billingAttempt, runPricedRequest } from "./ai-execution.ts";
import { retryMedia } from "./ai-media.ts";
import { SvcFailure } from "./provider.ts";
import type { CityServiceHub } from "./router.ts";
import { asArray, asFailure, asObject, ProviderError, providerJson, timedFetch } from "./svc-kit.ts";

const DEFAULT_WEB_UA = "Mozilla/5.0 (compatible; pol link preview)";
const MAX_REDIRECT_HOPS = 5;
const HOP_TIMEOUT_CAP_MS = 6_000;
const DEFAULT_READ_PAGE_MAX_BYTES = 512 * 1024;
const DEFAULT_READ_PAGE_TIMEOUT_MS = 12_000;
const DEFAULT_READ_PAGE_MAX_CHARS = 20_000;
const DEFAULT_SEARCH_TIMEOUT_MS = 15_000;
const DEFAULT_SEARCH_MAX_RESULTS = 5;
const MIN_SEARCH_RESULTS = 1;
const MAX_SEARCH_RESULTS = 8;

/** Ordered priority list of public web search providers in `CityServiceHub`. */
export const WEB_SEARCH_PROVIDERS = ["brave", "tavily", "exa", "bocha"] as const;

/** Identifier of a supported public web search provider. */
export type WebSearchProviderId = (typeof WEB_SEARCH_PROVIDERS)[number];

/** One resolved IP address returned by DNS lookup. */
export interface ResolvedPublicAddress {
  readonly address: string;
  readonly family: number;
}

/** Injectable DNS lookup returning all resolved records for a hostname. */
export type PublicLookupFn = (hostname: string) => Promise<readonly ResolvedPublicAddress[]>;

/** Raw single-hop HTTP response returned by a `PublicRequester`. */
export interface PublicHopAnswer {
  readonly status: number;
  readonly location?: string;
  readonly type: string;
  readonly bytes: Uint8Array;
}

/** Injectable single-hop HTTP requester pinned to a pre-validated IP address. */
export type PublicRequester = (
  url: URL,
  address: ResolvedPublicAddress,
  opts: { readonly maxBytes: number; readonly timeoutMs: number; readonly userAgent?: string },
) => Promise<PublicHopAnswer>;

/** Options controlling `fetchPublic` deadlines, byte caps, and test seams. */
export interface FetchPublicOptions {
  readonly maxBytes: number;
  readonly timeoutMs: number;
  readonly acceptUrl?: (url: URL) => boolean;
  readonly lookupFn?: PublicLookupFn;
  readonly lookup?: PublicLookupFn;
  readonly requester?: PublicRequester;
  readonly userAgent?: string;
}

/** Validated public HTTP response payload. */
export interface FetchedPublic {
  url: string;
  type: string;
  bytes: Uint8Array;
}

/** Readable public web page metadata and extracted plain text. */
export interface PublicWebPage {
  readonly url: string;
  readonly kind: "page" | "image" | "other";
  readonly title: string;
  readonly site: string;
  readonly desc: string;
  readonly text: string;
}

/** Options controlling `readPublicWebPage`. */
export interface ReadPublicWebPageOptions {
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
  readonly maxChars?: number;
  readonly lookup?: PublicLookupFn;
  readonly lookupFn?: PublicLookupFn;
  readonly requester?: PublicRequester;
}

/** Normalized public web search result hit. */
export interface WebSearchHit {
  readonly title: string;
  readonly url: string;
  readonly site: string;
  readonly snippet: string;
}

/** Response from `searchPublicWeb` naming the winning provider and normalized hits. */
export interface PublicWebSearchResponse {
  readonly provider: WebSearchProviderId;
  readonly results: readonly WebSearchHit[];
}

/** Options controlling `searchPublicWeb`. */
export interface SearchPublicWebOptions {
  readonly billing?: AiBilling | undefined;
  readonly maxResults?: number;
  readonly timeoutMs?: number;
  readonly fetcher?: typeof fetch;
}

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  copy: "©",
};

function defaultLookup(hostname: string): Promise<readonly ResolvedPublicAddress[]> {
  return dnsLookup(hostname, { all: true });
}

async function resolvePublicAddress(host: string, lookupFn: PublicLookupFn): Promise<ResolvedPublicAddress> {
  const bare = host.replace(/^\[|\]$/g, "");
  const ipKind = isIP(bare);
  if (ipKind) {
    if (!isPublicAddress(bare)) throw new SvcFailure("blocked");
    return { address: bare, family: ipKind };
  }
  const lower = bare.toLowerCase();
  if (lower === "localhost" || lower.endsWith(".localhost")) {
    throw new SvcFailure("blocked");
  }
  let found: readonly ResolvedPublicAddress[];
  try {
    found = await lookupFn(bare);
  } catch {
    throw new SvcFailure("unreachable", "the host name does not resolve");
  }
  const first = found[0];
  if (!first || found.some((a) => !isPublicAddress(a.address))) {
    throw new SvcFailure("blocked");
  }
  return first;
}

const defaultRequester: PublicRequester = (url, address, opts) =>
  new Promise<PublicHopAnswer>((resolve, reject) => {
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const fixedLookup: LookupFunction = (_host, options, done) => {
      if (options.all) done(null, [{ address: address.address, family: address.family }]);
      else done(null, address.address, address.family);
    };
    const req = request(
      url,
      {
        method: "GET",
        headers: {
          "user-agent": opts.userAgent ?? DEFAULT_WEB_UA,
          "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
          "accept-encoding": "identity",
        },
        lookup: fixedLookup,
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
        let settled = false;
        res.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size >= opts.maxBytes) res.destroy();
        });
        const done = () => {
          if (settled) return;
          settled = true;
          resolve({ status, type, bytes: new Uint8Array(Buffer.concat(chunks).subarray(0, opts.maxBytes)) });
        };
        res.on("end", done);
        res.on("close", done);
        res.on("error", done);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });

/**
 * Fetches a public `http:` (port 80) or `https:` (port 443) URL with DNS-rebinding protection,
 * pinned socket IP lookup, redirect validation (up to 5 hops), and strict byte/time caps.
 */
export async function fetchPublic(text: string, opts: FetchPublicOptions): Promise<FetchedPublic> {
  let url = checkUrl(text);
  if (!url) throw new SvcFailure("bad", "not an http or https URL");
  const lookupFn = opts.lookupFn ?? opts.lookup ?? defaultLookup;
  const requester = opts.requester ?? defaultRequester;
  const deadline = Date.now() + opts.timeoutMs;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (opts.acceptUrl && !opts.acceptUrl(url)) throw new SvcFailure("blocked", "URL outside the requested service");
    const disallowedPort = url.protocol === "http:" ? url.port !== "" && url.port !== "80" : url.port !== "" && url.port !== "443";
    if (disallowedPort) throw new SvcFailure("blocked", "only the ports 80 and 443");
    const address = await resolvePublicAddress(url.hostname, lookupFn);
    const left = deadline - Date.now();
    if (left <= 0) throw new SvcFailure("unreachable", "the page is too slow");
    let answer: PublicHopAnswer;
    try {
      answer = await requester(url, address, {
        maxBytes: opts.maxBytes,
        timeoutMs: Math.min(left, HOP_TIMEOUT_CAP_MS),
        ...(opts.userAgent ? { userAgent: opts.userAgent } : {}),
      });
    } catch (err) {
      if (err instanceof SvcFailure) throw err;
      throw new SvcFailure("unreachable", "the page could not be fetched");
    }
    if ([301, 302, 303, 307, 308].includes(answer.status) && answer.location) {
      let resolvedHref: string;
      try {
        resolvedHref = new URL(answer.location, url).toString();
      } catch {
        throw new SvcFailure("unreachable", "the page redirects to something that is not http or https");
      }
      const next = checkUrl(resolvedHref);
      if (!next) throw new SvcFailure("unreachable", "the page redirects to something that is not http or https");
      url = next;
      continue;
    }
    if (answer.status !== 200) throw new SvcFailure("unreachable", `the page answered ${answer.status}`);
    return { url: url.toString(), type: answer.type, bytes: answer.bytes };
  }
  throw new SvcFailure("unreachable", "too many redirects");
}

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return HTML_ENTITIES[code.toLowerCase()] ?? whole;
  });
}

function cleanInlineText(text: string, maxLen: number): string {
  const collapsed = decodeHtmlEntities(text).replace(/\s+/g, " ").trim();
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

function parseHtmlAttrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    const key = (m[1] ?? "").toLowerCase();
    if (!(key in out)) out[key] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return out;
}

function decodeWebBytes(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset.toLowerCase()).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function deriveSiteHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname
      .replace(/^\[|\]$/g, "")
      .toLowerCase()
      .replace(/^www\./, "");
  } catch {
    return "";
  }
}

function extractReadableHtmlText(html: string, maxChars: number): string {
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const scope = bodyMatch?.[1] ?? html.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " ");
  const stripped = scope
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(?:script|style|noscript|svg|template)\b[^>]*\/>/gi, " ")
    .replace(/<(?:script|style|noscript|svg|template)\b[^>]*>[\s\S]*$/gi, " ")
    .replace(
      /<\/?(?:p|br|li|h[1-6]|tr|blockquote|pre|div|section|article|main|header|footer|aside|nav|ul|ol|dl|dt|dd|table|figure|figcaption|hr)\b[^>]*>/gi,
      "\n",
    )
    .replace(/<\/?(?:td|th)\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/<[^>]*$/g, "");
  const normalized = decodeHtmlEntities(stripped)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return normalized.length > maxChars ? normalized.slice(0, maxChars) : normalized;
}

export function parsePublicHtmlPage(html: string, url: string, maxChars: number): PublicWebPage {
  const metas = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = parseHtmlAttrs(m[0]);
    const key = (a.property ?? a.name ?? a.itemprop ?? "").toLowerCase();
    if (key && a.content !== undefined && !metas.has(key)) metas.set(key, a.content);
  }
  const firstMeta = (...keys: string[]): string => {
    for (const k of keys) {
      const v = metas.get(k)?.trim();
      if (v) return v;
    }
    return "";
  };
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  const title = cleanInlineText(firstMeta("og:title", "twitter:title") || titleTag, 200);
  const desc = cleanInlineText(firstMeta("og:description", "twitter:description", "description"), 400);
  const site = cleanInlineText(firstMeta("og:site_name", "application-name", "twitter:site"), 80) || deriveSiteHost(url);
  const text = extractReadableHtmlText(html, maxChars);
  return {
    url,
    kind: "page",
    title,
    site,
    desc,
    text,
  };
}

/**
 * Fetches a public web URL safely via `fetchPublic` and extracts OG/Twitter metadata
 * together with clean, readable body text free of scripts, styles, and markup.
 */
export async function readPublicWebPage(url: string, opts?: ReadPublicWebPageOptions): Promise<PublicWebPage> {
  const maxBytes = opts?.maxBytes ?? DEFAULT_READ_PAGE_MAX_BYTES;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_READ_PAGE_TIMEOUT_MS;
  const maxChars = Math.max(1, opts?.maxChars ?? DEFAULT_READ_PAGE_MAX_CHARS);
  const lookup = opts?.lookupFn ?? opts?.lookup;
  const fetched = await fetchPublic(url, {
    maxBytes,
    timeoutMs,
    ...(lookup ? { lookupFn: lookup } : {}),
    ...(opts?.requester ? { requester: opts.requester } : {}),
  });
  const mime = fetched.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime.startsWith("image/")) {
    return {
      url: fetched.url,
      kind: "image",
      title: "",
      site: deriveSiteHost(fetched.url),
      desc: "",
      text: "",
    };
  }
  if (mime === "text/html" || mime === "application/xhtml+xml" || mime === "") {
    const html = decodeWebBytes(fetched.bytes, fetched.type);
    return parsePublicHtmlPage(html, fetched.url, maxChars);
  }
  if (mime.startsWith("text/")) {
    const raw = decodeWebBytes(fetched.bytes, fetched.type)
      .replace(/\r\n?/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return {
      url: fetched.url,
      kind: "page",
      title: "",
      site: deriveSiteHost(fetched.url),
      desc: "",
      text: raw.length > maxChars ? raw.slice(0, maxChars) : raw,
    };
  }
  return {
    url: fetched.url,
    kind: "other",
    title: "",
    site: deriveSiteHost(fetched.url),
    desc: "",
    text: "",
  };
}

interface RawSearchHit {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
}

function strField(v: unknown): string {
  return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}

function stripSearchHtml(raw: string): string {
  return cleanInlineText(
    raw
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
    500,
  );
}

function isAllowedPublicHitUrl(rawUrl: string): { readonly url: string; readonly site: string } | undefined {
  const parsed = checkUrl(rawUrl);
  if (!parsed) return undefined;
  const disallowedPort =
    parsed.protocol === "http:" ? parsed.port !== "" && parsed.port !== "80" : parsed.port !== "" && parsed.port !== "443";
  if (disallowedPort) return undefined;
  const bare = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!bare || bare === "localhost" || bare.endsWith(".localhost") || bare.endsWith(".local") || bare.endsWith(".internal")) {
    return undefined;
  }
  if (isIP(bare) && !isPublicAddress(bare)) return undefined;
  return {
    url: parsed.toString(),
    site: bare.replace(/^www\./, ""),
  };
}

function normalizeSearchHits(rows: readonly RawSearchHit[], maxResults: number): WebSearchHit[] {
  const out: WebSearchHit[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const valid = isAllowedPublicHitUrl(row.url);
    if (!valid || seen.has(valid.url)) continue;
    seen.add(valid.url);
    const title = cleanInlineText(row.title.replace(/<[^>]+>/g, " "), 200) || valid.site;
    const snippet = stripSearchHtml(row.snippet);
    out.push({
      title,
      url: valid.url,
      site: valid.site,
      snippet,
    });
    if (out.length >= maxResults) break;
  }
  return out;
}

async function querySearchProvider(
  provider: WebSearchProviderId,
  key: string,
  query: string,
  maxResults: number,
  timeoutMs: number,
  fetcher: typeof fetch,
): Promise<RawSearchHit[]> {
  switch (provider) {
    case "brave": {
      const params = new URLSearchParams({ q: query, count: String(maxResults) });
      const res = await timedFetch(
        "Brave Search",
        fetcher,
        `https://api.search.brave.com/res/v1/web/search?${params.toString()}`,
        { headers: { accept: "application/json", "X-Subscription-Token": key } },
        timeoutMs,
      );
      const data = asObject(await providerJson("Brave Search", res));
      const list = asArray(asObject(data?.web)?.results) ?? asArray(data?.results) ?? [];
      return list.flatMap((item) => {
        const r = asObject(item);
        if (!r) return [];
        return [{ url: strField(r.url), title: strField(r.title), snippet: strField(r.description || r.snippet) }];
      });
    }
    case "tavily": {
      const res = await timedFetch(
        "Tavily",
        fetcher,
        "https://api.tavily.com/search",
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify({ query, max_results: maxResults }),
        },
        timeoutMs,
      );
      const data = asObject(await providerJson("Tavily", res));
      const list = asArray(data?.results) ?? [];
      return list.flatMap((item) => {
        const r = asObject(item);
        if (!r) return [];
        return [{ url: strField(r.url), title: strField(r.title), snippet: strField(r.content || r.snippet) }];
      });
    }
    case "exa": {
      const res = await timedFetch(
        "Exa",
        fetcher,
        "https://api.exa.ai/search",
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json", "x-api-key": key },
          body: JSON.stringify({ query, numResults: maxResults, contents: { text: { maxCharacters: 400 } } }),
        },
        timeoutMs,
      );
      const data = asObject(await providerJson("Exa", res));
      const list = asArray(data?.results) ?? [];
      return list.flatMap((item) => {
        const r = asObject(item);
        if (!r) return [];
        const highlight = strField(asArray(r.highlights)?.[0]);
        return [{ url: strField(r.url), title: strField(r.title), snippet: strField(r.text || r.snippet || highlight) }];
      });
    }
    case "bocha": {
      const res = await timedFetch(
        "Bocha",
        fetcher,
        "https://api.bochaai.com/v1/web-search",
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify({ query, summary: true, count: maxResults }),
        },
        timeoutMs,
      );
      const data = asObject(await providerJson("Bocha", res));
      const inner = asObject(data?.data) ?? data;
      const list = asArray(asObject(inner?.webPages)?.value ?? inner?.results) ?? [];
      return list.flatMap((item) => {
        const r = asObject(item);
        if (!r) return [];
        return [{ url: strField(r.url), title: strField(r.name || r.title), snippet: strField(r.snippet || r.summary) }];
      });
    }
  }
}

export function searchFetcher(
  fetcher: typeof fetch,
  provider: string,
  billing: AiBilling | undefined,
  price = billing?.ledger.unitPrice("search", provider),
  onDispatch?: () => void,
): typeof fetch {
  return async (input, init) =>
    runPricedRequest(
      billing,
      provider,
      price,
      async () => {
        onDispatch?.();
        const res = await fetcher(input, init);
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          throw new ProviderError(provider, res.status);
        }
        return res;
      },
      (res) => res.headers.get("x-request-id"),
    );
}

/**
 * Searches the public web across `CityServiceHub`'s configured web search providers
 * in priority order (`brave` -> `tavily` -> `exa` -> `bocha`) with automatic failover.
 */
export async function searchPublicWeb(hub: CityServiceHub, query: string, opts?: SearchPublicWebOptions): Promise<PublicWebSearchResponse> {
  const candidates: Array<{ readonly id: WebSearchProviderId; readonly key: string }> = [];
  for (const id of WEB_SEARCH_PROVIDERS) {
    if (!hub.hasUsableKey(id)) continue;
    const key = hub.keyOf(id);
    if (key) candidates.push({ id, key });
  }
  if (candidates.length === 0) {
    throw new SvcFailure("busy", "no web search provider key is configured for this city");
  }
  const q = query.trim();
  if (!q) {
    throw new SvcFailure("bad", "enter a search query");
  }
  const maxResults = Math.min(MAX_SEARCH_RESULTS, Math.max(MIN_SEARCH_RESULTS, Math.round(opts?.maxResults ?? DEFAULT_SEARCH_MAX_RESULTS)));
  const timeoutMs = opts?.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_SEARCH_TIMEOUT_MS;
  const fetcher = opts?.fetcher ?? hub.fetcher ?? fetch;

  const billing = opts?.billing && billingAttempt(opts.billing);
  let lastErr: unknown;
  for (const candidate of candidates) {
    try {
      const send = billing ? searchFetcher(fetcher, candidate.id, lastErr ? billingAttempt(billing, "fallback") : billing) : fetcher;
      const rawHits = await querySearchProvider(candidate.id, candidate.key, q, maxResults, timeoutMs, send);
      return {
        provider: candidate.id,
        results: normalizeSearchHits(rawHits, maxResults),
      };
    } catch (err) {
      if (billing && !retryMedia(err)) throw asFailure(err);
      lastErr = err;
    }
  }
  throw asFailure(lastErr);
}
