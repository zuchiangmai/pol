import { createHash } from "node:crypto";
import { asArray, asObject, checkUrl } from "@pol/svc-kit";

export interface MetricEntry {
  readonly kind: string;
  readonly count: number;
}

export type CandidateStance = "support" | "extend" | "critique" | "question";

export type CandidateActivityKind = "post" | "quote" | "reply" | "repost";

export interface NormalizedCandidate {
  readonly key: string;
  readonly url: string;
  readonly pf: string;
  readonly kind?: CandidateActivityKind;
  readonly id?: string;
  readonly at?: number;
  readonly author?: string;
  readonly authorId?: string;
  readonly role?: "own" | "org" | "person";
  readonly title?: string;
  readonly text?: string;
  readonly quote?: string;
  readonly q?: string;
  readonly ai?: "y" | "u" | "n";
  readonly stance?: CandidateStance;
  readonly step?: string;
  readonly topic?: string;
  readonly replyTo?: string;
  readonly metrics?: readonly MetricEntry[];
  readonly views?: number;
  readonly floor?: boolean;
  readonly gone?: boolean;
}

const TRACKING_PARAMS: ReadonlySet<string> = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "spm",
  "vd_source",
  "share_source",
  "share_medium",
  "share_plat",
  "share_from",
  "xhsshare",
  "appuid",
  "apptime",
  "from",
  "isappinstalled",
  "fbclid",
  "gclid",
  "igshid",
  "ref_src",
  "ref_url",
  "chksm",
  "scene",
  "sessionid",
  "subscene",
  "clicktime",
  "enterid",
  "ascene",
  "pass_ticket",
  "wx_header",
]);

const PUBLIC_PLATFORM_DOMAINS: ReadonlySet<string> = new Set([
  "x.com",
  "twitter.com",
  "mobile.twitter.com",
  "instagram.com",
  "threads.net",
  "facebook.com",
  "github.com",
  "bsky.app",
  "bsky.social",
  "mp.weixin.qq.com",
  "weixin.qq.com",
  "xiaohongshu.com",
  "xhslink.com",
  "bilibili.com",
  "space.bilibili.com",
  "b23.tv",
  "douyin.com",
  "zhihu.com",
  "zhuanlan.zhihu.com",
  "weibo.com",
  "youtube.com",
  "youtu.be",
  "reddit.com",
  "news.ycombinator.com",
  "warpcast.com",
  "farcaster.xyz",
  "t.me",
  "telegram.me",
  "linkedin.com",
  "medium.com",
  "substack.com",
  "xiaoyuzhoufm.com",
  "lu.ma",
  "luma.com",
]);

export function isPublicPlatformDomain(rawDomain: string): boolean {
  const clean = rawDomain
    .trim()
    .replace(/^web:/i, "")
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");
  if (!clean) return false;
  if (PUBLIC_PLATFORM_DOMAINS.has(clean)) return true;
  for (const known of PUBLIC_PLATFORM_DOMAINS) {
    if (clean.endsWith(`.${known}`) && known !== "substack.com" && known !== "bsky.social") return true;
  }
  return false;
}

const BLOCKED_DOMAINS: readonly string[] = [
  "baijiahao.baidu.com",
  "m.baidu.com",
  "www.baidu.com",
  "www.google.com",
  "www.bing.com",
  "s.weibo.com",
];

export function isBlockedDomain(rawUrl: string): boolean {
  const parsed = checkUrl(rawUrl);
  if (!parsed) return true;
  const host = parsed.hostname.toLowerCase();
  return BLOCKED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

export function xhsTimeFromId(noteId: string): number | undefined {
  if (!/^[0-9a-f]{24}$/i.test(noteId)) return undefined;
  const sec = Number.parseInt(noteId.slice(0, 8), 16);
  const ms = sec * 1000;
  return ms >= 1_577_836_800_000 && ms <= 2_051_222_400_000 ? ms : undefined;
}

export function xSnowflakeTime(tweetId: string): number | undefined {
  if (!/^\d{15,20}$/.test(tweetId)) return undefined;
  try {
    const ms = Number((BigInt(tweetId) >> 22n) + 1288834974657n);
    return ms >= 1_288_834_974_657 && ms <= 2_051_222_400_000 ? ms : undefined;
  } catch {
    return undefined;
  }
}

const X_ARTICLE_OR_SHORTLINK_TOKEN =
  /^https?:\/\/(?:t\.co\/[A-Za-z0-9_-]+|(?:www\.)?(?:x|twitter)\.com\/i\/article\/[A-Za-z0-9_-]+)\/?(?:\?[^\s#]*)?(?:#\S*)?$/i;

export function isBareXArticleOrShortlink(raw: string | undefined): boolean {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return true;
  return trimmed.split(/\s+/).every((tok) => X_ARTICLE_OR_SHORTLINK_TOKEN.test(tok));
}

function stripBareXArticleTokens(raw: string): string {
  return raw
    .split(/\s+/)
    .filter((tok) => Boolean(tok) && !X_ARTICLE_OR_SHORTLINK_TOKEN.test(tok))
    .join(" ")
    .trim();
}

const strField = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

export function extractXArticleAndText(tweet: Record<string, unknown>): { readonly title?: string; readonly text?: string } {
  const rawArticle = asObject(tweet.article);
  const articleObj = asObject(asObject(rawArticle?.article_results)?.result) ?? rawArticle;
  const rawTitle = strField(articleObj?.title);
  const articleTitle = rawTitle ? rawTitle.slice(0, 160) : undefined;
  const rawPreview = strField(articleObj?.preview_text);
  const preview = rawPreview && !isBareXArticleOrShortlink(rawPreview) ? stripBareXArticleTokens(rawPreview) : "";
  const contentObj = asObject(articleObj?.content) ?? asObject(articleObj?.content_state);
  const blocks = (asArray(contentObj?.blocks) ?? [])
    .map((b) => strField(asObject(b)?.text))
    .filter((t) => Boolean(t) && !isBareXArticleOrShortlink(t))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const articleBody = preview || blocks;

  const noteObj = asObject(tweet.note_tweet);
  const noteResult = asObject(asObject(noteObj?.note_tweet_results)?.result) ?? noteObj;
  const noteText = strField(noteResult?.text);
  const rawTweetText = noteText || strField(tweet.full_text) || strField(tweet.text) || strField(asObject(tweet.raw_text)?.text);

  if (articleTitle) {
    const cleanedTweet = stripBareXArticleTokens(rawTweetText);
    const distinctTweet = cleanedTweet && cleanedTweet !== rawTitle ? cleanedTweet : "";
    const chosen = (distinctTweet || articleBody).slice(0, 360);
    return {
      title: articleTitle,
      ...(chosen ? { text: chosen } : {}),
    };
  }

  const fallback = (rawTweetText || articleBody).slice(0, 360);
  return fallback ? { text: fallback } : {};
}

export interface ParsedTarget {
  readonly url: string;
  readonly pf: string;
  readonly key: string;
  readonly id?: string;
  readonly inferredAt?: number;
}

export function parseExternalUrl(raw: string): ParsedTarget | undefined {
  const checked = checkUrl(raw.trim());
  if (!checked) return undefined;

  const u = new URL(checked.href);
  u.hash = "";
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "twitter.com" || host === "mobile.twitter.com") u.hostname = "x.com";

  for (const k of [...u.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(k.toLowerCase())) u.searchParams.delete(k);
  }
  if ((u.hostname === "x.com" || host === "x.com") && (u.searchParams.has("s") || u.searchParams.has("t"))) {
    u.searchParams.delete("s");
    u.searchParams.delete("t");
  }
  u.pathname = u.pathname.replace(/\/+$/, "") || "/";

  const cleanHost = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname;

  if (cleanHost === "x.com") {
    const m = /^\/(?:i\/web|[^/]+)\/status\/(\d{5,25})/i.exec(path);
    if (m?.[1]) {
      const id = m[1];
      const inferredAt = xSnowflakeTime(id);
      return {
        url: u.href,
        pf: "x",
        key: `x:${id}`,
        id,
        ...(inferredAt !== undefined ? { inferredAt } : {}),
      };
    }
    return { url: u.href, pf: "x", key: urlDigestKey("x", u.href) };
  }

  if (cleanHost === "bsky.app") {
    const m = /^\/profile\/([^/]+)\/post\/([A-Za-z0-9]+)/.exec(path);
    if (m?.[1] && m[2]) {
      const handle = m[1].toLowerCase();
      const id = `${handle}/${m[2]}`;
      return { url: u.href, pf: "bsky", key: `bsky:${handle}_${m[2]}`, id };
    }
    return { url: u.href, pf: "bsky", key: urlDigestKey("bsky", u.href) };
  }

  if (cleanHost === "warpcast.com" || cleanHost === "farcaster.xyz") {
    const m = /^\/([^/]+)\/(0x[0-9a-fA-F]{6,64})/.exec(path);
    if (m?.[2]) return { url: u.href, pf: "farcaster", key: `farcaster:${m[2].toLowerCase()}`, id: m[2].toLowerCase() };
    return { url: u.href, pf: "farcaster", key: urlDigestKey("farcaster", u.href) };
  }

  if (cleanHost === "youtube.com" || cleanHost === "m.youtube.com" || cleanHost === "youtu.be") {
    const id =
      cleanHost === "youtu.be"
        ? path.slice(1).split("/")[0]
        : (u.searchParams.get("v") ?? /^\/(?:shorts|live)\/([A-Za-z0-9_-]{6,20})/.exec(path)?.[1]);
    if (id && /^[A-Za-z0-9_-]{6,20}$/.test(id)) {
      return { url: `https://www.youtube.com/watch?v=${id}`, pf: "youtube", key: `youtube:${id}`, id };
    }
    return { url: u.href, pf: "youtube", key: urlDigestKey("youtube", u.href) };
  }

  if (cleanHost === "github.com") {
    const m = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(issues|pull|discussions)\/(\d+))?/.exec(path);
    if (m?.[1] && m[2]) {
      const id = m[3] && m[4] ? `${m[1]}/${m[2]}#${m[4]}` : `${m[1]}/${m[2]}`;
      const keySlug = m[3] && m[4] ? `${m[1]}_${m[2]}_${m[4]}` : `${m[1]}_${m[2]}`;
      return { url: u.href, pf: "github", key: `github:${keySlug.slice(0, 80)}`, id };
    }
    return { url: u.href, pf: "github", key: urlDigestKey("github", u.href) };
  }

  if (cleanHost === "news.ycombinator.com") {
    const id = u.searchParams.get("id");
    if (id && /^\d+$/.test(id)) {
      return { url: `https://news.ycombinator.com/item?id=${id}`, pf: "hn", key: `hn:${id}`, id };
    }
    return { url: u.href, pf: "hn", key: urlDigestKey("hn", u.href) };
  }

  if (cleanHost === "reddit.com" || cleanHost === "old.reddit.com") {
    const m = /\/comments\/([a-z0-9]{4,12})/i.exec(path);
    if (m?.[1]) return { url: u.href, pf: "reddit", key: `reddit:${m[1].toLowerCase()}`, id: m[1].toLowerCase() };
    return { url: u.href, pf: "reddit", key: urlDigestKey("reddit", u.href) };
  }

  if (cleanHost === "xiaohongshu.com" || cleanHost === "xhslink.com") {
    const m = /\/(?:explore|discovery\/item)\/([0-9a-fA-F]{16,32})/.exec(path);
    if (m?.[1]) {
      const id = m[1].toLowerCase();
      const inferredAt = xhsTimeFromId(id);
      return {
        url: u.href,
        pf: "xhs",
        key: `xhs:${id}`,
        id,
        ...(inferredAt !== undefined ? { inferredAt } : {}),
      };
    }
    return { url: u.href, pf: "xhs", key: urlDigestKey("xhs", u.href) };
  }

  if (cleanHost === "mp.weixin.qq.com") {
    const sn = u.searchParams.get("sn");
    if (sn && /^[0-9a-f]{16,64}$/i.test(sn)) {
      const biz = u.searchParams.get("__biz");
      const mid = u.searchParams.get("mid");
      const idx = u.searchParams.get("idx");
      const parts: string[] = [];
      if (biz) parts.push(`__biz=${encodeURIComponent(biz).replace(/%3D/gi, "=")}`);
      if (mid) parts.push(`mid=${encodeURIComponent(mid)}`);
      if (idx) parts.push(`idx=${encodeURIComponent(idx)}`);
      parts.push(`sn=${sn.toLowerCase()}`);
      const canonical = `https://mp.weixin.qq.com/s?${parts.join("&")}`;
      return { url: canonical, pf: "wx", key: `wx:${sn.toLowerCase().slice(0, 24)}`, id: sn.toLowerCase() };
    }
    const sMatch = /^\/s\/([A-Za-z0-9_-]{8,40})/.exec(path);
    if (sMatch?.[1]) {
      return { url: `https://mp.weixin.qq.com/s/${sMatch[1]}`, pf: "wx", key: `wx:${sMatch[1]}`, id: sMatch[1] };
    }
    return { url: u.href, pf: "wx", key: urlDigestKey("wx", u.href), id: u.href };
  }

  if (cleanHost === "weibo.com" || cleanHost === "m.weibo.cn") {
    const m = /^\/(?:\d+|detail|status)\/([A-Za-z0-9]{6,24})/.exec(path);
    if (m?.[1]) return { url: u.href, pf: "weibo", key: `weibo:${m[1]}`, id: m[1] };
    return { url: u.href, pf: "weibo", key: urlDigestKey("weibo", u.href) };
  }

  if (cleanHost === "bilibili.com" || cleanHost === "m.bilibili.com" || cleanHost === "b23.tv") {
    const m = /\/video\/(BV[A-Za-z0-9]{8,16}|av\d+)/i.exec(path);
    if (m?.[1]) return { url: `https://www.bilibili.com/video/${m[1]}`, pf: "bili", key: `bili:${m[1]}`, id: m[1] };
    return { url: u.href, pf: "bili", key: urlDigestKey("bili", u.href) };
  }

  if (cleanHost === "douyin.com" || cleanHost === "v.douyin.com") {
    const m = /\/video\/(\d{10,25})/.exec(path);
    if (m?.[1]) return { url: `https://www.douyin.com/video/${m[1]}`, pf: "douyin", key: `douyin:${m[1]}`, id: m[1] };
    return { url: u.href, pf: "douyin", key: urlDigestKey("douyin", u.href) };
  }

  if (cleanHost === "zhihu.com" || cleanHost === "zhuanlan.zhihu.com") {
    const p = /^\/p\/(\d+)/.exec(path)?.[1] ?? /\/answer\/(\d+)/.exec(path)?.[1];
    if (p) return { url: u.href, pf: "zhihu", key: `zhihu:${p}`, id: p };
    return { url: u.href, pf: "zhihu", key: urlDigestKey("zhihu", u.href) };
  }

  if (cleanHost === "instagram.com") {
    u.searchParams.delete("igsh");
    const id = /^\/(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reel)\/([A-Za-z0-9_-]{5,24})(?:\/|$)/.exec(path)?.[1];
    if (id) return { url: u.href, pf: "ins", key: `ins:${id}`, id };
    return { url: u.href, pf: "ins", key: urlDigestKey("ins", u.href) };
  }

  const masto = /^\/@[^/]+\/(\d{10,25})$/.exec(path);
  if (masto?.[1]) {
    return { url: u.href, pf: "mastodon", key: `mastodon:${cleanHost}_${masto[1]}`, id: masto[1] };
  }

  return { url: u.href, pf: "web", key: urlDigestKey("web", u.href) };
}

export function urlDigestKey(pf: string, canonicalUrl: string): string {
  const hex = createHash("sha256").update(canonicalUrl).digest("hex").slice(0, 20);
  return `${pf}:${hex}`;
}

export function parseMetricCount(raw: unknown): { readonly count: number; readonly floor: boolean } | undefined {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return undefined;
    return { count: Math.round(raw), floor: false };
  }
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().replace(/,/g, "");
  if (!s) return undefined;
  const floor = s.endsWith("+");
  const core = floor ? s.slice(0, -1).trim() : s;
  const wan = /^(\d+(?:\.\d+)?)\s*[万wW]$/.exec(core);
  if (wan?.[1]) return { count: Math.round(Number.parseFloat(wan[1]) * 10_000), floor };
  const k = /^(\d+(?:\.\d+)?)\s*[kK]$/.exec(core);
  if (k?.[1]) return { count: Math.round(Number.parseFloat(k[1]) * 1_000), floor };
  if (/^\d+$/.test(core)) return { count: Number.parseInt(core, 10), floor };
  return undefined;
}

function shinglesOf(text: string): string[] {
  const cleaned = text.toLowerCase().replace(/\s+/g, " ").trim();
  const chars = [...cleaned];
  if (chars.length <= 3) return chars.length ? [cleaned] : [];
  const out: string[] = [];
  for (let i = 0; i <= chars.length - 3; i++) out.push(chars.slice(i, i + 3).join(""));
  return out;
}

export function simhash64(text: string): bigint {
  const tokens = shinglesOf(text);
  if (tokens.length === 0) return 0n;
  const weights = new Int32Array(64);
  for (const tok of tokens) {
    const digest = createHash("md5").update(tok).digest();
    const hi = BigInt(digest.readUInt32BE(0));
    const lo = BigInt(digest.readUInt32BE(4));
    const h = (hi << 32n) | lo;
    for (let bit = 0; bit < 64; bit++) {
      weights[bit] = (weights[bit] ?? 0) + (((h >> BigInt(bit)) & 1n) === 1n ? 1 : -1);
    }
  }
  let out = 0n;
  for (let bit = 0; bit < 64; bit++) {
    if ((weights[bit] ?? 0) > 0) out |= 1n << BigInt(bit);
  }
  return out;
}

export function hamming64(a: bigint, b: bigint): number {
  let x = a ^ b;
  let count = 0;
  while (x > 0n) {
    x &= x - 1n;
    count += 1;
  }
  return count;
}

export function deduplicateCandidates(items: readonly NormalizedCandidate[]): NormalizedCandidate[] {
  const ownAccountPost = (item: NormalizedCandidate) => (item.pf === "x" || item.pf === "ins" || item.pf === "wx") && item.role === "own";
  const byKey = new Map<string, NormalizedCandidate>();
  for (const it of items) {
    const prior = byKey.get(it.key);
    if (!prior || (ownAccountPost(it) && !ownAccountPost(prior))) byKey.set(it.key, it);
  }
  const out: NormalizedCandidate[] = [];
  const hashes: bigint[] = [];
  for (const it of byKey.values()) {
    const body = `${it.title ?? ""} ${it.text ?? ""}`.trim();
    const directReply = it.kind === "reply" && it.replyTo && (it.pf === "x" || it.pf === "ins");
    if (!directReply && body.length >= 24) {
      const h = simhash64(body);
      if (!ownAccountPost(it) && hashes.some((prev) => hamming64(prev, h) <= 3)) continue;
      hashes.push(h);
    }
    out.push(it);
  }
  return out;
}

export interface EventContextForJudge {
  readonly kind?: "event" | "creator";
  readonly title: string;
  readonly start: number;
  readonly end?: number;
  readonly place?: string;
  readonly speakers?: readonly string[];
  readonly terms: readonly string[];
  readonly exclude?: readonly string[];
  readonly accounts: readonly string[];
  readonly domains?: readonly string[];
  readonly links: readonly string[];
}

export interface DraftProcessStep {
  readonly id: string;
  readonly date: string;
  readonly title: string;
  readonly desc?: string;
}

export interface DraftViewpoint {
  readonly id: string;
  readonly stance: CandidateStance;
  readonly title: string;
  readonly desc?: string;
}

export function verifyVerbatimQuote(sourceText: string, quote: string | undefined): string | undefined {
  if (!quote) return undefined;
  const trimmed = quote.trim();
  if (!trimmed) return undefined;
  if (sourceText.includes(trimmed)) return trimmed.slice(0, 200);
  const compactSource = sourceText.replace(/\s+/g, " ");
  const compactQuote = trimmed.replace(/\s+/g, " ");
  if (compactSource.includes(compactQuote)) return compactQuote.slice(0, 200);
  return undefined;
}

export function matchesAllTokens(haystackLower: string, phrase: string): boolean {
  const parts = phrase
    .toLowerCase()
    .split(/\s+/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
  return parts.length > 0 && parts.every((p) => haystackLower.includes(p));
}

function bestExcerptAround(source: string, needle: string): string {
  const idx = source.toLowerCase().indexOf(needle.toLowerCase());
  if (idx < 0) return source.slice(0, 160).trim();
  const start = Math.max(0, idx - 36);
  const end = Math.min(source.length, idx + needle.length + 84);
  return source.slice(start, end).trim();
}

function inferStanceFromText(text: string): CandidateStance | undefined {
  const lower = text.toLowerCase();
  if (
    /质疑|批评|反对|不(?:推荐|支持|赞同)|担忧|争议|\b(?:critique|skeptical|thanks for nothing|(?:do not|don['’]t|never) recommend)\b/.test(
      lower,
    )
  ) {
    return "critique";
  }
  if (/如何|怎么|追问|请问|是否|实测|清单|求证|question|how to|curious/.test(lower)) {
    return "question";
  }
  if (/延伸|反思|对比|精读|播客|拆解|视角|reflect|compare|essay/.test(lower)) {
    return "extend";
  }
  if (/感谢|赞同|太棒|推荐|受触动|深受启发|\b(?:strongly recommend|grateful)\b/.test(lower)) return "support";
  return undefined;
}

function urlHostMatchesDomain(rawUrl: string, domains: readonly string[]): boolean {
  const parsed = checkUrl(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  return domains.some((d) => {
    const clean = d
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .replace(/\/.*$/, "");
    return clean.length > 0 && (host === clean || host.endsWith(`.${clean}`));
  });
}

export function urlAccountHandleOf(rawUrl: string): string {
  const parsed = checkUrl(rawUrl);
  if (!parsed) return "";
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const path = parsed.pathname;
  if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com") {
    const m = /^\/([A-Za-z0-9_]{1,30})\/status\/\d+/i.exec(path);
    if (m?.[1] && m[1].toLowerCase() !== "i") return m[1].toLowerCase();
  }
  if (host === "bsky.app") {
    const m = /^\/profile\/([^/]+)\/post\//i.exec(path);
    if (m?.[1]) return m[1].toLowerCase();
  }
  if (host === "warpcast.com" || host === "farcaster.xyz") {
    const m = /^\/([^/]+)\/0x/i.exec(path);
    if (m?.[1]) return m[1].toLowerCase();
  }
  return "";
}

function extractBareHandle(rawAcc: string): string {
  const trimmed = rawAcc.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.startsWith("acct:")) {
    const body = trimmed.slice(5);
    const at = body.lastIndexOf("@");
    if (at > 0) {
      const user = body.slice(0, at);
      const host = body.slice(at + 1);
      if (host === "bsky.social" && !user.includes(".")) return `${user}.bsky.social`;
      return user;
    }
  }
  const colon = /^([a-z]{1,12}):(.+)$/i.exec(trimmed);
  const after = (colon?.[2] ?? trimmed).replace(/^@+/, "");
  return after.includes("@") ? (after.split("@")[0] ?? after) : after;
}

export function evaluateCandidateEvidence(item: NormalizedCandidate, ev: EventContextForJudge): NormalizedCandidate {
  const DAY = 86_400_000;
  const full = [item.title ?? "", item.text ?? ""].filter(Boolean).join(" — ").trim();
  const lower = full.toLowerCase();
  const urlLower = item.url.toLowerCase();

  for (const neg of ev.exclude ?? []) {
    const cleanNeg = neg.trim().toLowerCase();
    if (cleanNeg && (matchesAllTokens(lower, cleanNeg) || urlLower.includes(cleanNeg))) {
      return { ...item, ai: "n" };
    }
  }

  const authorLower = (item.author ?? "").toLowerCase().replace(/^@/, "");
  const urlHandle = urlAccountHandleOf(item.url);
  const normalizedAccounts = ev.accounts.map(extractBareHandle).filter((a) => a && !isPublicPlatformDomain(a));
  const isOwnAccount = ev.accounts.some((raw) => {
    const clean = extractBareHandle(raw);
    if (!clean || clean !== (urlHandle || authorLower)) return false;
    const account = raw.toLowerCase().trim();
    if (account.startsWith("acct:")) {
      const host = account.slice(account.lastIndexOf("@") + 1);
      if (host === "instagram.com") return item.pf === "ins";
      if (host === "x.com" || host === "twitter.com") return item.pf === "x";
      return item.pf !== "ins" && item.pf !== "x";
    }
    const pf = /^([a-z]{1,12}):/.exec(account)?.[1];
    return !pf || pf === item.pf || (pf === "twitter" && item.pf === "x") || (pf === "instagram" && item.pf === "ins");
  });
  const domains = (ev.domains ?? []).map((d) => d.trim()).filter((d) => Boolean(d) && !isPublicPlatformDomain(d));
  const stance = item.stance ?? inferStanceFromText(full);

  if (ev.kind === "creator") {
    const ownDomain = urlHostMatchesDomain(item.url, domains);
    if (isOwnAccount || ownDomain) {
      const quote = full.slice(0, 160);
      return { ...item, role: "own", ai: "y", ...(stance ? { stance } : {}), ...(quote ? { quote } : {}) };
    }
    const cleanLinks = ev.links.map((l) => l.trim().replace(/\/+$/, "").toLowerCase()).filter((l) => l.length >= 12);
    for (const link of [...cleanLinks, ...domains]) {
      const clean = link.trim().toLowerCase();
      if (clean && (urlLower.includes(clean) || lower.includes(clean))) {
        const quote = verifyVerbatimQuote(full, bestExcerptAround(full, clean)) ?? full.slice(0, 160);
        return { ...item, role: item.role ?? "person", ai: "y", ...(stance ? { stance } : {}), ...(quote ? { quote } : {}) };
      }
    }
    for (const cleanAcc of normalizedAccounts) {
      if (cleanAcc.length >= 3 && !cleanAcc.startsWith("biz-") && (lower.includes(`@${cleanAcc}`) || lower.includes(cleanAcc))) {
        const quote = verifyVerbatimQuote(full, bestExcerptAround(full, cleanAcc)) ?? full.slice(0, 160);
        return { ...item, role: item.role ?? "person", ai: "y", ...(stance ? { stance } : {}), ...(quote ? { quote } : {}) };
      }
    }
    const anchors = [ev.title, ...ev.terms].map((t) => t.trim()).filter((t) => t.length >= 2 && !isPublicPlatformDomain(t));
    const matched = anchors.find((a) => matchesAllTokens(lower, a));
    if (!matched) return { ...item, ai: "n" };
    const firstTok = matched.split(/\s+/)[0] ?? matched;
    const quote = verifyVerbatimQuote(full, bestExcerptAround(full, firstTok)) ?? full.slice(0, 160);
    const strong = matched.includes(" ") || [...matched].length >= 4;
    return {
      ...item,
      role: item.role ?? "person",
      ai: strong ? "y" : "u",
      ...(stance ? { stance } : {}),
      ...(quote ? { quote } : {}),
    };
  }

  if (item.at !== undefined && ev.start > 0 && item.at < ev.start - 14 * DAY) {
    return { ...item, ai: "n" };
  }
  const windowEnd = (ev.end && ev.end > ev.start ? ev.end : ev.start) + 45 * DAY;
  if (item.at !== undefined && ev.start > 0 && item.at > windowEnd) {
    return { ...item, ai: "n" };
  }

  for (const link of ev.links) {
    const clean = link.trim().toLowerCase();
    if (clean && (urlLower.includes(clean) || lower.includes(clean))) {
      const quote = verifyVerbatimQuote(full, bestExcerptAround(full, link.trim())) ?? full.slice(0, 160);
      return {
        ...item,
        role: isOwnAccount ? "own" : (item.role ?? "person"),
        ai: "y",
        ...(stance ? { stance } : {}),
        ...(quote ? { quote } : {}),
      };
    }
  }

  if (isOwnAccount && item.at !== undefined && item.at >= ev.start - 3 * DAY && item.at <= (ev.end ?? ev.start) + 14 * DAY) {
    const quote = full.slice(0, 160);
    return { ...item, role: "own", ai: "y", ...(stance ? { stance } : {}), ...(quote ? { quote } : {}) };
  }

  const anchors = [ev.title, ...ev.terms].map((t) => t.trim()).filter((t) => t.length >= 2);
  const matchedAnchor = anchors.find((a) => matchesAllTokens(lower, a));
  if (!matchedAnchor) {
    return { ...item, ai: "n" };
  }

  const firstToken = matchedAnchor.split(/\s+/)[0] ?? matchedAnchor;
  const quote = verifyVerbatimQuote(full, bestExcerptAround(full, firstToken)) ?? full.slice(0, 160);

  const placeTokens = (ev.place ?? "")
    .split(/[,，·\s/|-]+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 2);
  const placeHit = placeTokens.some((p) => lower.includes(p.toLowerCase()));
  const speakerHit = (ev.speakers ?? []).some((s) => s.trim().length >= 2 && lower.includes(s.trim().toLowerCase()));
  const tightWindowHit =
    item.at !== undefined && ev.start > 0 && item.at >= ev.start - 3 * DAY && item.at <= (ev.end ?? ev.start) + 10 * DAY;

  if (placeHit || speakerHit) {
    return {
      ...item,
      role: isOwnAccount ? "own" : (item.role ?? "person"),
      ai: "y",
      ...(stance ? { stance } : {}),
      ...(quote ? { quote } : {}),
    };
  }

  if (item.pf === "web" && [...matchedAnchor].length < 5 && !tightWindowHit) {
    return { ...item, ai: "n" };
  }

  return {
    ...item,
    role: isOwnAccount ? "own" : (item.role ?? "person"),
    ai: "u",
    ...(stance ? { stance } : {}),
    ...(quote ? { quote } : {}),
  };
}

function mdDateUtc(ms: number): string {
  const d = new Date(ms);
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${m}.${day}`;
}

const DEFAULT_VP_TITLES: Readonly<Record<CandidateStance, { readonly title: string; readonly desc: string }>> = {
  support: { title: "现场共鸣与正向支持", desc: "认同核心议题与现场表达，分享一手体悟与收获。" },
  extend: { title: "跨圈层延伸与深度阐释", desc: "结合其他案例或自身经历做进一步拆解与长文复盘。" },
  critique: { title: "不同立场质疑与批评", desc: "提出反面追问、边界反思或对现实落差的批评。" },
  question: { title: "具体细节求证与实操追问", desc: "围绕具体做法、材料经验或后续落地提出问题。" },
};

export function buildDeterministicEventDraft(
  items: readonly NormalizedCandidate[],
  fallbackStartMs: number,
): {
  readonly steps: readonly DraftProcessStep[];
  readonly viewpoints: readonly DraftViewpoint[];
  readonly items: readonly NormalizedCandidate[];
} {
  if (items.length === 0) return { steps: [], viewpoints: [], items: [] };

  const byDate = new Map<string, NormalizedCandidate[]>();
  for (const it of [...items].sort((a, b) => (a.at ?? fallbackStartMs) - (b.at ?? fallbackStartMs))) {
    const d = mdDateUtc(it.at ?? fallbackStartMs);
    const list = byDate.get(d) ?? [];
    list.push(it);
    byDate.set(d, list);
  }

  const steps: DraftProcessStep[] = [];
  const stepIdByDate = new Map<string, string>();
  let sIdx = 1;
  for (const [date, group] of [...byDate.entries()].slice(0, 8)) {
    const id = `s${sIdx}`;
    sIdx += 1;
    stepIdByDate.set(date, id);
    const lead = group[0];
    const leadTitle = (lead?.title || lead?.quote || lead?.text || `${date} 讨论节点`).slice(0, 44);
    steps.push({
      id,
      date,
      title: leadTitle,
      desc: `${date} 共收录 ${group.length} 篇讨论`,
    });
  }
  const fallbackStepId = steps.at(-1)?.id ?? "s1";

  const byStance = new Map<CandidateStance, NormalizedCandidate[]>();
  for (const it of items) {
    const st = it.stance ?? inferStanceFromText(`${it.title ?? ""} ${it.text ?? ""}`);
    if (!st) continue;
    const list = byStance.get(st) ?? [];
    list.push(it);
    byStance.set(st, list);
  }

  const order: CandidateStance[] = ["support", "extend", "critique", "question"];
  const viewpoints: DraftViewpoint[] = [];
  const vpIdByStance = new Map<CandidateStance, string>();
  let vIdx = 1;
  for (const st of order) {
    const group = byStance.get(st);
    if (!group || group.length === 0) continue;
    const id = `vp${vIdx}`;
    vIdx += 1;
    vpIdByStance.set(st, id);
    const meta = DEFAULT_VP_TITLES[st];
    const sample = (group[0]?.title || group[0]?.quote || meta.title).slice(0, 56);
    viewpoints.push({
      id,
      stance: st,
      title: sample.length >= 6 ? sample : meta.title,
      desc: meta.desc,
    });
  }

  const enriched = items.map((it) => {
    const d = mdDateUtc(it.at ?? fallbackStartMs);
    const st = it.stance ?? inferStanceFromText(`${it.title ?? ""} ${it.text ?? ""}`);
    const step = it.step ?? stepIdByDate.get(d) ?? fallbackStepId;
    const topic = it.topic ?? (st ? vpIdByStance.get(st) : undefined);
    return {
      ...it,
      ...(st ? { stance: st } : {}),
      step,
      ...(topic ? { topic } : {}),
    };
  });

  return { steps, viewpoints, items: enriched };
}

export function assignCreatorReplies(items: readonly NormalizedCandidate[]): readonly NormalizedCandidate[] {
  const owns = items.filter((it) => it.role === "own");
  if (owns.length === 0) return items;
  const ownsByKey = new Map(owns.map((o) => [o.key, o]));
  return items.map((it) => {
    if (it.role === "own") return it;
    if (it.replyTo) {
      const parent = ownsByKey.get(it.replyTo);
      if (parent && parent.pf === it.pf && (!parent.at || !it.at || parent.at <= it.at)) return it;
    }
    const textLower = `${it.title ?? ""} ${it.text ?? ""} ${it.url}`.toLowerCase();
    const direct = owns.find((o) => (!o.at || !it.at || o.at <= it.at) && o.url && textLower.includes(o.url.toLowerCase()));
    if (direct) return { ...it, replyTo: direct.key };
    if (!it.replyTo) return it;
    const { replyTo: _dropped, ...clean } = it;
    return clean;
  });
}
