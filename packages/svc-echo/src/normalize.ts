import { createHash } from "node:crypto";
import { checkUrl } from "@pol/svc-kit";

export interface MetricEntry {
  readonly kind: string;
  readonly count: number;
}

export type CandidateStance = "support" | "extend" | "critique" | "question";

export interface NormalizedCandidate {
  readonly key: string;
  readonly url: string;
  readonly pf: string;
  readonly id?: string;
  readonly at?: number;
  readonly author?: string;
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
]);

const BLOCKED_DOMAINS: readonly string[] = [
  "baijiahao.baidu.com",
  "m.baidu.com",
  "www.baidu.com",
  "www.google.com",
  "www.bing.com",
  "s.weibo.com",
];

/** Whether a URL belongs to a known aggregator/SERP domain that should not count as an organic mention. */
export function isBlockedDomain(rawUrl: string): boolean {
  const parsed = checkUrl(rawUrl);
  if (!parsed) return true;
  const host = parsed.hostname.toLowerCase();
  return BLOCKED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

/** Decodes an embedded Unix timestamp (ms) from a Xiaohongshu 24-hex ObjectId when within [2020..2035]. */
export function xhsTimeFromId(noteId: string): number | undefined {
  if (!/^[0-9a-f]{24}$/i.test(noteId)) return undefined;
  const sec = Number.parseInt(noteId.slice(0, 8), 16);
  const ms = sec * 1000;
  return ms >= 1_577_836_800_000 && ms <= 2_051_222_400_000 ? ms : undefined;
}

/** Decodes a Twitter/X snowflake ID to Unix epoch milliseconds. */
export function xSnowflakeTime(tweetId: string): number | undefined {
  if (!/^\d{15,20}$/.test(tweetId)) return undefined;
  try {
    const ms = Number((BigInt(tweetId) >> 22n) + 1288834974657n);
    return ms >= 1_288_834_974_657 && ms <= 2_051_222_400_000 ? ms : undefined;
  } catch {
    return undefined;
  }
}

export interface ParsedTarget {
  readonly url: string;
  readonly pf: string;
  readonly key: string;
  readonly id?: string;
  readonly inferredAt?: number;
}

/** Canonicalizes an external HTTP(S) URL and extracts its platform identifier and deterministic mention key. */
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
      const id = `${m[1]}/${m[2]}`;
      return { url: u.href, pf: "bsky", key: `bsky:${m[1]}_${m[2]}`, id };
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
    const m = /^\/(?:p|reel)\/([A-Za-z0-9_-]{5,24})/.exec(path);
    if (m?.[1]) return { url: u.href, pf: "ins", key: `ins:${m[1]}`, id: m[1] };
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

/** Parses human metric strings such as `10万+`, `1.2w`, `3.4k`, `"52"` into an integer and lower-bound flag. */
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

/** Deduplicates candidates by canonical key and 64-bit SimHash near-duplicate text (Hamming <= 3). */
export function deduplicateCandidates(items: readonly NormalizedCandidate[]): NormalizedCandidate[] {
  const byKey = new Map<string, NormalizedCandidate>();
  for (const it of items) {
    if (!byKey.has(it.key)) byKey.set(it.key, it);
  }
  const unique = [...byKey.values()];
  const out: NormalizedCandidate[] = [];
  const hashes: bigint[] = [];
  for (const it of unique) {
    const body = `${it.title ?? ""} ${it.text ?? ""}`.trim();
    if (body.length >= 24) {
      const h = simhash64(body);
      if (hashes.some((prev) => hamming64(prev, h) <= 3)) continue;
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

/** Verifies that `quote` appears verbatim (ignoring consecutive whitespace differences) in `sourceText`. */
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

/** Splits a query/term by whitespace so multi-token queries match when all tokens appear anywhere in text (fixing V0.2's bug). */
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

function inferStanceFromText(text: string): CandidateStance {
  const lower = text.toLowerCase();
  if (/质疑|批评|反对|悬浮|泡沫|焦虑|担忧|收紧|退回|争议|bubble|critique|skeptic|panic|problem/.test(lower)) {
    return "critique";
  }
  if (/如何|怎么|追问|请问|是否|实测|清单|求证|question|how to|curious/.test(lower)) {
    return "question";
  }
  if (/延伸|反思|对比|精读|播客|拆解|视角|reflect|compare|essay/.test(lower)) {
    return "extend";
  }
  return "support";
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

/**
 * Deterministic evidence-grid judge supporting both `event` and `creator` watches,
 * with upfront negative `exclude` filtering before any AI call.
 */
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
  const isOwnAccount = authorLower !== "" && ev.accounts.some((acc) => acc.toLowerCase().replace(/^@/, "") === authorLower);
  const domains = (ev.domains ?? []).map((d) => d.trim()).filter(Boolean);
  const stance = item.stance ?? inferStanceFromText(full);

  if (ev.kind === "creator") {
    const ownDomain = urlHostMatchesDomain(item.url, domains);
    if (isOwnAccount || ownDomain) {
      const quote = full.slice(0, 160);
      return { ...item, role: "own", ai: "y", stance, ...(quote ? { quote } : {}) };
    }
    for (const link of [...ev.links, ...domains]) {
      const clean = link.trim().toLowerCase();
      if (clean && (urlLower.includes(clean) || lower.includes(clean))) {
        const quote = verifyVerbatimQuote(full, bestExcerptAround(full, clean)) ?? full.slice(0, 160);
        return { ...item, role: item.role ?? "person", ai: "y", stance, ...(quote ? { quote } : {}) };
      }
    }
    for (const acc of ev.accounts) {
      const cleanAcc = acc.trim().toLowerCase().replace(/^@/, "");
      if (cleanAcc.length >= 3 && (lower.includes(`@${cleanAcc}`) || lower.includes(cleanAcc))) {
        const quote = verifyVerbatimQuote(full, bestExcerptAround(full, cleanAcc)) ?? full.slice(0, 160);
        return { ...item, role: item.role ?? "person", ai: "y", stance, ...(quote ? { quote } : {}) };
      }
    }
    const anchors = [ev.title, ...ev.terms].map((t) => t.trim()).filter((t) => t.length >= 2);
    const matched = anchors.find((a) => matchesAllTokens(lower, a));
    if (!matched) return { ...item, ai: "n" };
    const firstTok = matched.split(/\s+/)[0] ?? matched;
    const quote = verifyVerbatimQuote(full, bestExcerptAround(full, firstTok)) ?? full.slice(0, 160);
    const strong = matched.includes(" ") || [...matched].length >= 4;
    return {
      ...item,
      role: item.role ?? "person",
      ai: strong ? "y" : "u",
      stance,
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
        stance,
        ...(quote ? { quote } : {}),
      };
    }
  }

  if (isOwnAccount && item.at !== undefined && item.at >= ev.start - 3 * DAY && item.at <= (ev.end ?? ev.start) + 14 * DAY) {
    const quote = full.slice(0, 160);
    return { ...item, role: "own", ai: "y", stance, ...(quote ? { quote } : {}) };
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
      stance,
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
    stance,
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

/** Builds a deterministic initial draft of event process steps and distinct viewpoints from confirmed mentions. */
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
    const topic = it.topic ?? vpIdByStance.get(st) ?? viewpoints[0]?.id;
    return {
      ...it,
      stance: st,
      step,
      ...(topic ? { topic } : {}),
    };
  });

  return { steps, viewpoints, items: enriched };
}

/** Links external creator mentions to the closest preceding `own` creator post within 30 days when unlinked. */
export function assignCreatorReplies(items: readonly NormalizedCandidate[]): readonly NormalizedCandidate[] {
  const DAY = 86_400_000;
  const owns = items.filter((it) => it.role === "own").sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  if (owns.length === 0) return items;
  return items.map((it) => {
    if (it.role === "own" || it.replyTo) return it;
    const textLower = `${it.title ?? ""} ${it.text ?? ""} ${it.url}`.toLowerCase();
    const direct = owns.find((o) => o.url && textLower.includes(o.url.toLowerCase()));
    if (direct) return { ...it, replyTo: direct.key };
    const itAt = it.at;
    if (itAt !== undefined) {
      const prior = [...owns].reverse().find((o) => o.at !== undefined && o.at <= itAt && itAt - o.at <= 30 * DAY);
      if (prior) return { ...it, replyTo: prior.key };
    }
    return { ...it, replyTo: owns.at(-1)?.key ?? "" };
  });
}
