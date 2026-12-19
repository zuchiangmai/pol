import { createHash } from "node:crypto";
import {
  type CohortExpr,
  type Item,
  isCreditUrl,
  type Material,
  type PostNoteRecord,
  ref,
  type SitePage,
  shortCodeOfId,
  type Take,
} from "@pol/app-kit";
import type { EchoStoredDraft, EchoStoredMention, EchoStoredSnap } from "./store.ts";

type EchoStance = "support" | "extend" | "critique" | "question";
type EchoSentiment = "positive" | "neutral" | "negative";
type EchoVerdict = "y" | "n" | "u";
type EchoMentionRole = "own" | "org" | "person";
type EchoAccountMode = "auto" | "link_only";
type EchoIdentityTrust = "self" | "steward" | "observed";
type EchoAccountSourceKind = "post" | "feed" | "public";
export type EchoPeriodKey = "30d" | "90d" | "all";
export type EchoViewerRole = "visitor" | "resident" | "host" | "coordinator";

interface EchoSnapPoint {
  readonly at: number;
  readonly eng: number;
  readonly views?: number;
  readonly viewAt?: number | null;
}

export interface EchoSentimentSummary {
  readonly positive: number;
  readonly neutral: number;
  readonly negative: number;
  readonly total: number;
  readonly positivePct: number;
  readonly neutralPct: number;
  readonly negativePct: number;
}

interface EchoLiveViewpoint {
  readonly id: string;
  readonly slot: 0 | 1 | 2 | 3;
  readonly title: string;
  readonly thesis: string;
  readonly sentiment: EchoSentiment;
  readonly count: number;
  readonly authors: number;
  readonly sharePct: number;
  readonly quote: string;
  readonly quoteAuthor: string;
  readonly platforms: readonly string[];
}

interface EchoLiveSummary {
  readonly totalPosts: number;
  readonly totalAuthors: number;
  readonly sentiment: EchoSentimentSummary;
  readonly consensus: string | null;
  readonly viewpoints: readonly EchoLiveViewpoint[];
  readonly emergingCount: number;
  readonly emergingSample: string | null;
  readonly skippedCount?: number;
  readonly lowSample?: boolean;
}

export interface EchoProcessStep {
  readonly id: string;
  readonly date: string;
  readonly title: string;
  readonly desc?: string;
}

export interface EchoViewpoint {
  readonly id: string;
  readonly stance: EchoStance;
  readonly title: string;
  readonly desc?: string;
}

export interface EchoCreatorHandle {
  readonly pf: string;
  readonly handle: string;
  readonly acct?: string;
  readonly id?: string;
  readonly url?: string;
  readonly mode?: EchoAccountMode;
  readonly trust?: EchoIdentityTrust;
  readonly sourceKind?: EchoAccountSourceKind;
}

interface EchoPlatformStat {
  readonly pf: string;
  readonly count: number;
  readonly eng: number;
  readonly views: number;
  readonly viewsFloor: boolean;
}

interface EchoCreatorWorkView {
  readonly key: string;
  readonly pf: string;
  readonly at?: number;
  readonly title: string;
  readonly url: string;
  readonly ownEng: number;
  readonly ownViews?: number;
  readonly deltaEng?: number;
  readonly snapCount?: number;
  readonly snaps?: readonly EchoSnapPoint[];
  readonly baselineMultiple?: number | null;
  readonly replyCount: number;
  readonly replyEng: number;
  readonly sentiment?: EchoSentimentSummary;
  readonly liveSummary?: EchoLiveSummary;
}

interface EchoCreatorDailyBin {
  readonly date: string;
  readonly ownCount: number;
  readonly ownTitle?: string;
  readonly externalCount: number;
  readonly externalEng: number;
}

export interface EchoEvent {
  readonly id: string;
  readonly polis: string;
  readonly host: string;
  readonly hosts: readonly string[];
  readonly selfHosted: boolean;
  readonly title: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string | undefined;
  readonly place: string;
  readonly about: string;
  readonly scope: "" | "link";
  readonly cover: string;
  readonly state: "" | "live" | "ended" | "cancelled";
  readonly started: boolean;
  readonly speakers: readonly string[];
}

interface EchoTurnout {
  readonly all: number;
  readonly came: number;
  readonly walk: number;
  readonly scan: number;
  readonly manual: number;
  readonly registered: number;
  readonly rate: number | null;
  readonly absent: number;
  readonly regBins: readonly { readonly day: number; readonly added: number; readonly total: number }[];
}

interface EchoCityRipples {
  readonly total: number;
  readonly retained: boolean;
  readonly live: {
    readonly questions: number;
    readonly leans: number;
    readonly topQuestion: { readonly text: string; readonly leans: number; readonly by: string; readonly at: number } | null;
  };
  readonly tape: {
    readonly takes: number;
    readonly minutes: number;
    readonly transcribed: number;
    readonly translated: number;
  };
  readonly archive: {
    readonly materials: number;
    readonly notes: number;
    readonly links: number;
    readonly files: number;
    readonly comments: number;
    readonly connects: number;
  };
  readonly garden: {
    readonly essays: readonly {
      readonly ref: string;
      readonly by: string;
      readonly handle?: string;
      readonly slug: string;
      readonly title: string;
      readonly at: number;
    }[];
  };
  readonly post: {
    readonly notes: readonly {
      readonly ref: string;
      readonly by: string;
      readonly text: string;
      readonly at: number;
      readonly receiptsCount: number;
    }[];
  };
}

export interface EchoSeed {
  readonly cat: string;
  readonly tags: readonly string[];
  readonly exclude?: readonly string[];
  readonly accounts: readonly string[];
  readonly links: readonly string[];
  readonly queries: readonly string[];
  readonly sources: readonly string[];
  readonly steps?: readonly EchoProcessStep[];
  readonly viewpoints?: readonly EchoViewpoint[];
}

export interface EchoMentionView {
  readonly post?: { readonly ref: string; readonly credited?: boolean };
  readonly key: string;
  readonly url: string;
  readonly pf: string;
  readonly at?: number;
  readonly inferredAt?: boolean;
  readonly day: number | null;
  readonly author: string;
  readonly coauthor?: string;
  readonly role: EchoMentionRole;
  readonly title: string;
  readonly quote: string;
  readonly via: "hand" | "search" | "post" | "backlink";
  readonly q?: string;
  readonly by: string;
  readonly ai?: EchoVerdict;
  readonly human?: EchoVerdict;
  readonly verdict: EchoVerdict;
  readonly stance?: EchoStance;
  readonly sentiment?: EchoSentiment;
  readonly step?: string;
  readonly topic?: string;
  readonly replyTo?: string;
  readonly n: readonly (readonly [string, number])[];
  readonly eng: number;
  readonly eng7d: number;
  readonly deltaEng: number;
  readonly views?: number;
  readonly floor: boolean;
  readonly gone: boolean;
  readonly precision: "exact" | "floor" | "revisit";
  readonly firstSnapAt?: number;
  readonly lastSnapAt?: number;
  readonly snapCount: number;
  readonly snaps?: readonly EchoSnapPoint[];
  readonly archived: boolean;
}

interface EchoTimelineBin {
  readonly day: number;
  readonly incomplete: boolean;
  readonly ownCount: number;
  readonly orgCount: number;
  readonly personCount: number;
  readonly cityCount: number;
  readonly total: number;
  readonly eng: number;
}

interface EchoSpike {
  readonly day: number;
  readonly count: number;
  readonly label: string;
  readonly mentionKey?: string;
}

interface EchoIntervalStat {
  readonly q25: number;
  readonly median: number;
  readonly q75: number;
}

interface EchoCategoryBand {
  readonly label: string;
  readonly peersCount: number;
  readonly ready: boolean;
  readonly came?: EchoIntervalStat;
  readonly city?: EchoIntervalStat;
  readonly mentions7d?: EchoIntervalStat;
}

interface EchoOutwardSummary {
  readonly mentions: number;
  readonly authors: number;
  readonly ownMentions: number;
  readonly orgMentions: number;
  readonly platforms: readonly string[];
  readonly eng: number;
  readonly views: number;
  readonly viewsFloor: boolean;
  readonly unsure: number;
  readonly mentions7d: number;
  readonly authors7d: number;
  readonly eng7d: number;
  readonly peakDay: number | null;
  readonly spark7d: readonly number[];
}

export interface EchoEventReport {
  readonly event: EchoEvent;
  readonly canManage: boolean;
  readonly seed: EchoSeed;
  readonly turnout: EchoTurnout;
  readonly city: EchoCityRipples;
  readonly steps?: readonly EchoProcessStep[];
  readonly viewpoints?: readonly EchoViewpoint[];
  readonly platformStats?: readonly EchoPlatformStat[];
  readonly mentions: readonly EchoMentionView[];
  readonly confirmed: readonly EchoMentionView[];
  readonly pending: readonly EchoMentionView[];
  readonly excluded?: readonly EchoMentionView[];
  readonly excludedCount: number;
  readonly outward: EchoOutwardSummary;
  readonly timeline: readonly EchoTimelineBin[];
  readonly before7Count: number;
  readonly after30Count: number;
  readonly spikes: readonly EchoSpike[];
  readonly band: EchoCategoryBand;
  readonly headline: string;
  readonly note: string;
  readonly ageDays: number;
  readonly sentiment?: EchoSentimentSummary;
  readonly liveSummary?: EchoLiveSummary;
}

export interface EchoEventWatchView {
  readonly kind: "event";
  readonly id: string;
  readonly polis: string;
  readonly title: string;
  readonly about: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string | undefined;
  readonly place: string;
  readonly speakers: readonly string[];
  readonly cat: string;
  readonly eventRef?: string;
  readonly canManage: boolean;
  readonly canAddLink: boolean;
  readonly terms: readonly string[];
  readonly exclude: readonly string[];
  readonly accounts: readonly string[];
  readonly links: readonly string[];
  readonly queries: readonly string[];
  readonly sources: readonly string[];
  readonly steps: readonly EchoProcessStep[];
  readonly viewpoints: readonly EchoViewpoint[];
  readonly platformStats: readonly EchoPlatformStat[];
  readonly mentions: readonly EchoMentionView[];
  readonly confirmed: readonly EchoMentionView[];
  readonly pending: readonly EchoMentionView[];
  readonly excluded: readonly EchoMentionView[];
  readonly excludedCount: number;
  readonly outward: EchoOutwardSummary;
  readonly timeline: readonly EchoTimelineBin[];
  readonly spikes: readonly EchoSpike[];
  readonly turnout?: EchoTurnout;
  readonly city?: EchoCityRipples;
  readonly band?: EchoCategoryBand;
  readonly headline: string;
  readonly note: string;
  readonly ageDays: number;
  readonly sentiment?: EchoSentimentSummary;
  readonly liveSummary?: EchoLiveSummary;
}

export interface EchoCreatorWatchView {
  readonly kind: "creator";
  readonly id: string;
  readonly polis: string;
  readonly ownerDid?: string;
  readonly title: string;
  readonly about: string;
  readonly roleLabel: string;
  readonly handles: readonly EchoCreatorHandle[];
  readonly domains: readonly string[];
  readonly stewards?: readonly string[];
  readonly stewardRoles?: readonly string[];
  readonly stewardCohort?: CohortExpr;
  readonly canManage: boolean;
  readonly canEditProfile?: boolean;
  readonly canAddLink: boolean;
  readonly terms: readonly string[];
  readonly exclude: readonly string[];
  readonly queries: readonly string[];
  readonly sources: readonly string[];
  readonly ownPosts: readonly EchoMentionView[];
  readonly externalPosts: readonly EchoMentionView[];
  readonly ownCount: number;
  readonly externalCount: number;
  readonly ampRatio: number | null;
  readonly works: readonly EchoCreatorWorkView[];
  readonly dailyDual: readonly EchoCreatorDailyBin[];
  readonly platformStats: readonly EchoPlatformStat[];
  readonly mentions: readonly EchoMentionView[];
  readonly confirmed: readonly EchoMentionView[];
  readonly pending: readonly EchoMentionView[];
  readonly excluded: readonly EchoMentionView[];
  readonly excludedCount: number;
  readonly outward: EchoOutwardSummary;
  readonly note: string;
  readonly sentiment?: EchoSentimentSummary;
  readonly liveSummary?: EchoLiveSummary;
  readonly entityKey?: string;
  readonly entitySince?: number;
  readonly entityAccounts?: readonly { readonly platform: string; readonly account: string }[];
}

export type EchoWatchView = EchoEventWatchView | EchoCreatorWatchView;

export const UNLINKED_ACCOUNT_TARGET = "__accounts__";

export interface EchoAccountSummary {
  readonly key: string;
  readonly pf: string;
  readonly handle: string;
  readonly url?: string;
  readonly ownerTitle: string;
  readonly watchId?: string;
  readonly entityIds?: readonly string[];
  readonly entityTitles?: readonly string[];
  readonly oauthId?: string;
  readonly removable?: boolean;
  readonly profileKind?: "org";
  readonly sourceKind?: EchoAccountSourceKind;
  readonly postCount: number;
  readonly views?: number;
  readonly viewsFloor: boolean;
  readonly saves?: number;
  readonly likes?: number;
  readonly platformReplies?: number;
  readonly eng: number;
  readonly topMetrics: readonly (readonly [string, number])[];
  readonly replyCount: number;
  readonly latestAt?: number;
  readonly baselineMultiple: number | null;
  readonly sentiment: EchoSentimentSummary;
}

export interface EchoContentItem {
  readonly key: string;
  readonly watchId: string;
  readonly entityIds?: readonly string[];
  readonly ownerTitle: string;
  readonly accountKey?: string;
  readonly pf: string;
  readonly account: string;
  readonly originalAuthor?: string;
  readonly title: string;
  readonly url: string;
  readonly at?: number;
  readonly inferredAt?: boolean;
  readonly topicKey: string;
  readonly topicLabel: string;
  readonly views?: number;
  readonly viewsFloor: boolean;
  readonly saves?: number;
  readonly likes?: number;
  readonly platformReplies?: number;
  readonly eng: number;
  readonly deltaEng: number;
  readonly snapCount: number;
  readonly snaps: readonly EchoSnapPoint[];
  readonly baselineMultiple: number | null;
  readonly replyCount: number;
  readonly replyEng: number;
  readonly replyAuthors: number;
  readonly skippedCount?: number;
  readonly lowSample?: boolean;
  readonly focusLabel?: string;
  readonly sentiment: EchoSentimentSummary;
  readonly liveSummary: EchoLiveSummary;
  readonly replies: readonly EchoMentionView[];
}

export interface EchoTopicSummary {
  readonly key: string;
  readonly title: string;
  readonly ownPostCount: number;
  readonly externalCount: number;
  readonly views: number;
  readonly eng: number;
  readonly baselineMultiple: number | null;
  readonly sentiment: EchoSentimentSummary;
  readonly liveSummary: EchoLiveSummary;
  readonly contentKeys: readonly string[];
  readonly mentions: readonly EchoMentionView[];
}

export interface EchoPeriodSummary {
  readonly key: EchoPeriodKey;
  readonly eventsCount: number;
  readonly selfHostedCount: number;
  readonly selfHostedRate: number | null;
  readonly totalRegistered: number;
  readonly totalCame: number;
  readonly retainedCount: number;
  readonly retainedRate: number | null;
  readonly externalMentions: number;
  readonly externalAuthors: number;
  readonly pendingTotal: number;
}

export interface JudgeItem {
  readonly by: string;
  readonly key: string;
  readonly at: number;
  readonly body: {
    readonly v: EchoVerdict;
    readonly role?: EchoMentionRole;
    readonly stance?: EchoStance;
    readonly step?: string;
    readonly topic?: string;
    readonly replyTo?: string;
  };
}

interface PostReceiptItem {
  readonly post?: EchoMentionView["post"];
  readonly by: string;
  readonly at: number;
  readonly text: string;
  readonly platform: string;
  readonly url: string;
  readonly handle?: string;
}

const DAY = 86_400_000;

const PUBLIC_PLATFORM_HOSTS: ReadonlySet<string> = new Set([
  "x.com",
  "twitter.com",
  "mobile.twitter.com",
  "fxtwitter.com",
  "vxtwitter.com",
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
  "m.bilibili.com",
  "space.bilibili.com",
  "b23.tv",
  "douyin.com",
  "v.douyin.com",
  "zhihu.com",
  "zhuanlan.zhihu.com",
  "weibo.com",
  "m.weibo.cn",
  "youtube.com",
  "m.youtube.com",
  "youtu.be",
  "reddit.com",
  "old.reddit.com",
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

const AUTO_FEED_PLATFORMS: ReadonlySet<string> = new Set([
  "x",
  "ins",
  "wx",
  "github",
  "bsky",
  "mastodon",
  "hn",
  "reddit",
  "farcaster",
  "youtube",
]);

export function normalizePlatformId(raw: string): string {
  const k = raw.trim().toLowerCase();
  if (k === "twitter" || k === "x-article") return "x";
  if (k === "wechat" || k === "weixin") return "wx";
  if (k === "instagram") return "ins";
  if (k === "bluesky") return "bsky";
  if (k === "substack-note") return "substack";
  if (k === "bilibili") return "bili";
  if (k === "xiaohongshu") return "xhs";
  if (k === "website") return "web";
  return k || "web";
}

export function isPublicPlatformHost(hostRaw: string): boolean {
  const host = hostRaw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");
  if (!host) return false;
  if (PUBLIC_PLATFORM_HOSTS.has(host)) return true;
  for (const known of PUBLIC_PLATFORM_HOSTS) {
    if (host.endsWith(`.${known}`) && known !== "substack.com" && known !== "bsky.social") return true;
  }
  return false;
}

export function isPlatformQuery(term: string): boolean {
  const domain = term
    .trim()
    .replace(/^web:/i, "")
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  return !domain.includes("/") && isPublicPlatformHost(domain);
}

export function identityKeyOf(pfRaw: string, handleRaw: string): string {
  const pf = normalizePlatformId(pfRaw);
  const h = handleRaw.trim().replace(/^@+/, "").toLowerCase();
  return `${pf}:${h}`;
}

function toAcctUri(pfRaw: string, handleRaw: string): string {
  const pf = normalizePlatformId(pfRaw);
  const lower = handleRaw.trim().replace(/^@+/, "").toLowerCase();
  if (!lower) return `acct:unknown@${pf}.invalid`;
  if (lower.startsWith("acct:")) return lower;
  if (pf === "mastodon") return lower.includes("@") ? `acct:${lower}` : `acct:${lower}@mastodon.social`;
  if (pf === "bsky") return lower.includes("@") ? `acct:${lower}` : `acct:${lower}@bsky.social`;
  if (pf === "x") return `acct:${lower}@x.com`;
  if (pf === "github") return `acct:${lower}@github.com`;
  if (pf === "ins") return `acct:${lower}@instagram.com`;
  if (pf === "wx") return `acct:${lower}@mp.weixin.qq.com`;
  if (pf === "xhs") return `acct:${lower}@xiaohongshu.com`;
  if (pf === "bili") return `acct:${lower}@bilibili.com`;
  if (pf === "douyin") return `acct:${lower}@douyin.com`;
  if (pf === "zhihu") return `acct:${lower}@zhihu.com`;
  if (pf === "weibo") return `acct:${lower}@weibo.com`;
  if (pf === "youtube") return `acct:${lower}@youtube.com`;
  if (pf === "farcaster") return `acct:${lower}@farcaster.xyz`;
  if (pf === "reddit") return `acct:${lower}@reddit.com`;
  if (pf === "hn") return `acct:${lower}@news.ycombinator.com`;
  if (pf === "telegram") return `acct:${lower}@t.me`;
  if (pf === "xyz") return `acct:${lower}@xiaoyuzhoufm.com`;
  if (pf === "substack") return lower.endsWith(".substack.com") ? `acct:newsletter@${lower}` : `acct:${lower}@substack.com`;
  if (pf === "web" || pf === "rss") {
    const dom = lower.replace(/^https?:\/\//, "").split("/")[0] ?? lower;
    return `acct:site@${dom}`;
  }
  return lower.includes("@") ? `acct:${lower}` : `acct:${lower}@${pf}`;
}

function canonicalAccountUrl(pfRaw: string, handleRaw: string, fallbackUrl?: string): string | undefined {
  const pf = normalizePlatformId(pfRaw);
  const h = handleRaw.trim().replace(/^@+/, "");
  if (!h) return fallbackUrl;
  if (pf === "x") return `https://x.com/${h}`;
  if (pf === "github") return `https://github.com/${h}`;
  if (pf === "ins") return `https://www.instagram.com/${h}`;
  if (pf === "bsky") return `https://bsky.app/profile/${h}`;
  if (pf === "mastodon") {
    const parts = h.split("@");
    if (parts.length === 2 && parts[0] && parts[1]) return `https://${parts[1].toLowerCase()}/@${parts[0]}`;
    return fallbackUrl ?? `https://mastodon.social/@${h}`;
  }
  if (pf === "xhs") return /^[0-9a-f]{16,32}$/i.test(h) ? `https://www.xiaohongshu.com/user/profile/${h.toLowerCase()}` : fallbackUrl;
  if (pf === "bili") return /^\d+$/.test(h) ? `https://space.bilibili.com/${h}` : fallbackUrl;
  if (pf === "zhihu") return `https://www.zhihu.com/people/${h}`;
  if (pf === "youtube") return h.startsWith("UC") ? `https://www.youtube.com/channel/${h}` : `https://www.youtube.com/@${h}`;
  if (pf === "farcaster") return `https://warpcast.com/${h}`;
  if (pf === "telegram") return `https://t.me/${h}`;
  if (pf === "substack") return h.endsWith(".substack.com") ? `https://${h.toLowerCase()}` : `https://${h.toLowerCase()}.substack.com`;
  if (pf === "web") return fallbackUrl ?? `https://${h.replace(/^https?:\/\//, "")}`;
  return fallbackUrl;
}

const IG_RESERVED = new Set([
  "p",
  "reel",
  "reels",
  "tv",
  "stories",
  "explore",
  "accounts",
  "direct",
  "about",
  "developer",
  "legal",
  "share",
]);

function recoverLegacyWebUrl(rawUrl: string): { readonly pf: string; readonly handle: string; readonly url: string } | undefined {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const segs = u.pathname.split("/").filter(Boolean);
    if (host === "instagram.com" && segs.length === 1) {
      const h = segs[0]?.trim() ?? "";
      if (h && !IG_RESERVED.has(h.toLowerCase()) && /^(?!.*\.\.)[a-zA-Z0-9._]{1,30}$/.test(h) && !h.startsWith(".") && !h.endsWith(".")) {
        return { pf: "ins", handle: h, url: `https://www.instagram.com/${h}` };
      }
    }
    if ((host === "x.com" || host === "twitter.com") && segs.length === 1) {
      const h = segs[0]?.replace(/^@+/, "").trim() ?? "";
      if (h && !["home", "explore", "search", "i", "intent"].includes(h.toLowerCase())) {
        return { pf: "x", handle: h, url: `https://x.com/${h}` };
      }
    }
  } catch {}
  return undefined;
}

export function normalizeStoredHandle(raw: EchoCreatorHandle): EchoCreatorHandle {
  let pf = normalizePlatformId(raw.pf);
  let handle = raw.handle.trim().replace(/^@+/, "");
  let rawUrl = raw.url;
  if (pf === "web" && rawUrl) {
    const recovered = recoverLegacyWebUrl(rawUrl);
    if (recovered) {
      pf = recovered.pf;
      handle = recovered.handle;
      rawUrl = recovered.url;
    }
  }
  const url = canonicalAccountUrl(pf, handle, rawUrl);
  return {
    pf,
    handle,
    acct: raw.acct?.trim() && pf === normalizePlatformId(raw.pf) ? raw.acct.trim() : toAcctUri(pf, handle),
    ...(raw.id ? { id: raw.id } : {}),
    ...(url ? { url } : {}),
    mode: pf === "ins" ? "auto" : (raw.mode ?? (AUTO_FEED_PLATFORMS.has(pf) ? "auto" : "link_only")),
    ...(raw.trust ? { trust: raw.trust } : {}),
    ...(raw.sourceKind ? { sourceKind: raw.sourceKind } : {}),
  };
}

const TRACKING = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "spm",
  "spm_id_from",
  "from_spmid",
  "vd_source",
  "xhsshare",
  "xsec_token",
  "xsec_source",
  "app_platform",
  "app_version",
  "share_from_user_hidden",
  "s",
  "t",
  "fbclid",
  "gclid",
  "igsh",
  "igshid",
  "ref",
  "ref_src",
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

function sha256Hex20(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 20);
}

export function parseUrlLocally(rawUrl: string): { readonly key: string; readonly url: string; readonly pf: string } | undefined {
  const trimmed = rawUrl.trim();
  const extracted = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : (/https?:\/\/\S+/i.exec(trimmed)?.[0]?.replace(/[，。！？；：）”’】》>,.!?;:)\]]+$/u, "") ?? "");
  if (!extracted) return undefined;
  let u: URL;
  try {
    u = new URL(extracted);
  } catch {
    return undefined;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) {
    if (TRACKING.has(k.toLowerCase()) || k.toLowerCase().startsWith("utm_")) u.searchParams.delete(k);
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "") || "/";

  if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com" || host === "fxtwitter.com" || host === "vxtwitter.com") {
    const m = /^\/([^/]+)\/status(?:es)?\/(\d{8,25})/.exec(path);
    if (m?.[2]) return { key: `x:${m[2]}`, url: `https://x.com/${m[1] === "i" ? "i/web" : m[1]}/status/${m[2]}`, pf: "x" };
    return { key: `x:${sha256Hex20(u.href)}`, url: u.href, pf: "x" };
  }
  if (host === "instagram.com" || host === "m.instagram.com") {
    const m = /^\/(?:[a-z0-9._]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,32})/i.exec(path);
    if (m?.[1] && m[2]) {
      const kind = m[1].toLowerCase() === "reels" ? "reel" : m[1].toLowerCase();
      return { key: `ins:${m[2]}`, url: `https://www.instagram.com/${kind}/${m[2]}/`, pf: "ins" };
    }
    return { key: `ins:${sha256Hex20(u.href)}`, url: u.href, pf: "ins" };
  }
  if (host === "bsky.app") {
    const m = /^\/profile\/([^/]+)\/post\/([A-Za-z0-9]+)/.exec(path);
    if (m?.[1] && m[2]) return { key: `bsky:${m[1]}_${m[2]}`, url: u.href, pf: "bsky" };
    return { key: `bsky:${sha256Hex20(u.href)}`, url: u.href, pf: "bsky" };
  }
  if (host === "warpcast.com" || host === "farcaster.xyz") {
    const m = /^\/([^/]+)\/(0x[0-9a-fA-F]{6,64})/.exec(path);
    if (m?.[2]) return { key: `farcaster:${m[2].toLowerCase()}`, url: u.href, pf: "farcaster" };
    return { key: `farcaster:${sha256Hex20(u.href)}`, url: u.href, pf: "farcaster" };
  }
  if (host === "mp.weixin.qq.com" || host === "weixin.qq.com") {
    const short = /^\/s\/([A-Za-z0-9_-]{8,64})$/.exec(path);
    if (short?.[1]) return { key: `wx:${short[1]}`, url: `https://mp.weixin.qq.com/s/${short[1]}`, pf: "wx" };
    const biz = u.searchParams.get("__biz");
    const mid = u.searchParams.get("mid");
    const idx = u.searchParams.get("idx");
    const sn = u.searchParams.get("sn");
    if (biz && mid && idx) {
      const clean = `https://mp.weixin.qq.com/s?__biz=${encodeURIComponent(biz)}&mid=${encodeURIComponent(mid)}&idx=${encodeURIComponent(idx)}${sn ? `&sn=${encodeURIComponent(sn)}` : ""}`;
      return { key: `wx:${sha256Hex20(`${biz}:${mid}:${idx}`)}`, url: clean, pf: "wx" };
    }
    return { key: `wx:${sha256Hex20(u.href)}`, url: u.href, pf: "wx" };
  }
  if (host === "xiaohongshu.com" || host === "xhslink.com") {
    const m = /\/(?:explore|discovery\/item)\/([0-9a-fA-F]{16,32})/.exec(path);
    if (m?.[1]) return { key: `xhs:${m[1].toLowerCase()}`, url: u.href, pf: "xhs" };
    return { key: `xhs:${sha256Hex20(u.href)}`, url: u.href, pf: "xhs" };
  }
  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be") {
    const id =
      host === "youtu.be"
        ? path.slice(1).split("/")[0]
        : (u.searchParams.get("v") ?? /^\/(?:shorts|live)\/([A-Za-z0-9_-]{6,20})/.exec(path)?.[1]);
    if (id) return { key: `youtube:${id}`, url: `https://www.youtube.com/watch?v=${id}`, pf: "youtube" };
    return { key: `youtube:${sha256Hex20(u.href)}`, url: u.href, pf: "youtube" };
  }
  if (host === "github.com") {
    const m = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(issues|pull|discussions)\/(\d+))?/.exec(path);
    if (m?.[1] && m[2]) {
      const slug = m[3] && m[4] ? `${m[1]}_${m[2]}_${m[4]}` : `${m[1]}_${m[2]}`;
      return { key: `github:${slug.slice(0, 80)}`, url: u.href, pf: "github" };
    }
    return { key: `github:${sha256Hex20(u.href)}`, url: u.href, pf: "github" };
  }
  if (host === "news.ycombinator.com") {
    const id = u.searchParams.get("id");
    if (id && /^\d+$/.test(id)) return { key: `hn:${id}`, url: `https://news.ycombinator.com/item?id=${id}`, pf: "hn" };
    return { key: `hn:${sha256Hex20(u.href)}`, url: u.href, pf: "hn" };
  }
  if (host === "reddit.com" || host === "old.reddit.com") {
    const m = /\/comments\/([a-z0-9]{4,12})/i.exec(path);
    if (m?.[1]) return { key: `reddit:${m[1].toLowerCase()}`, url: u.href, pf: "reddit" };
    return { key: `reddit:${sha256Hex20(u.href)}`, url: u.href, pf: "reddit" };
  }
  if (host.endsWith(".substack.com") || host === "substack.com") {
    return { key: `substack:${sha256Hex20(u.href)}`, url: u.href, pf: "substack" };
  }
  return { key: `web:${sha256Hex20(u.href)}`, url: u.href, pf: "web" };
}

const CHECKIN_NOISE_RE =
  /^(?:已收藏(?:慢慢看)?|先马(?:后看)?|马住|码住|打卡|插眼|蹲(?:一个)?|转发(?:存着|备用)?|收藏了?|mark|saved?|following|first|沙发|前排)$/i;
const NEGATIVE_RE =
  /质疑|批评|反对|偏难|门槛高|太高|卡住|锁死|失望|不足|缺陷|不(?:好用|推荐|喜欢|支持|满意|认同|值得|认可|实用)|担忧|争议|\b(?:critique|skeptical|difficult|hard to|confusing|fails|broken|too high|barriers?|flaws?|complaints?|terrible|awful|disappointing|thanks for nothing)\b/i;
const NEGATED_PRAISE_RE =
  /\b(?:not|never|don['’]t|doesn['’]t|didn['’]t) (?:(?:a|an|the|very|that|really|so) ){0,2}(?:good|great|best|helpful|useful|recommend(?:ed)?|appreciate|like|love|support|clear|excellent)\b/i;
const POSITIVE_RE =
  /赞赏|认可|肯定|支持|清晰|少见|推荐|收获|惊艳|扎实|实用|喜欢|好文|启发|共鸣|值得|顺畅|感谢|\b(?:great|excellent|clear|helpful|impressive|loved?|solid|insightful|best|valuable|appreciate|useful|good)\b/i;
const THANKS_RE =
  /\b(?:thanks|thank you)\s+(?:to\s+)?(?:(?:our\s+host\s+)?@(\w+)(?=,?\s+for\b)|our\s+host\s+@(\w+)|for\s+(?:hosting|helping|sharing|organizing|supporting)\b)/i;
const NEUTRAL_RE =
  /如何|怎么|请问|是否|建议|探讨|延伸|对比|询问|好奇|清单|如果|若把|how to|question|curious|suggest|explore|compare|extend|what if/i;

export const EMPTY_SENTIMENT: EchoSentimentSummary = {
  positive: 0,
  neutral: 0,
  negative: 0,
  total: 0,
  positivePct: 0,
  neutralPct: 0,
  negativePct: 0,
};

const EMPTY_LIVE_SUMMARY: EchoLiveSummary = {
  totalPosts: 0,
  totalAuthors: 0,
  sentiment: EMPTY_SENTIMENT,
  consensus: null,
  viewpoints: [],
  emergingCount: 0,
  emergingSample: null,
  skippedCount: 0,
  lowSample: true,
};

function isCheckinNoise(text: string, stance?: EchoStance): boolean {
  if (stance) return false;
  const plain = text.replace(/https?:\/\/\S+/gi, " ");
  const words = plain.replace(/@[\w.-]+/g, " ");
  const stripped = words.replace(/[\p{P}\p{S}\s]+/gu, "");
  if (stripped.length === 0) return true;
  if (
    (plain.match(/@[\w.-]+/g)?.length ?? 0) >= 3 &&
    /^\w{1,16}$/.test(stripped) &&
    (words.match(/\w+/g)?.length ?? 0) <= 1 &&
    !POSITIVE_RE.test(words) &&
    !NEGATIVE_RE.test(words) &&
    !THANKS_RE.test(plain)
  )
    return true;
  return CHECKIN_NOISE_RE.test(stripped);
}

function inferSentiment(text: string, stance?: EchoStance, accounts?: ReadonlySet<string>): EchoSentiment {
  if (stance === "critique") return "negative";
  const plain = text.replace(/https?:\/\/\S+/gi, " ");
  const clean = plain
    .replace(/@[\w.-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (NEGATIVE_RE.test(clean) || NEGATED_PRAISE_RE.test(clean)) return "negative";
  if (/\b(?:no thanks|thanks in advance|thanks\s*,?\s*(?:but|anyway))\b/i.test(clean)) return "neutral";
  const thanks = THANKS_RE.exec(plain);
  const recipient = (thanks?.[1] ?? thanks?.[2])?.toLowerCase();
  if (thanks && (!recipient || !accounts?.size || accounts.has(recipient))) return "positive";
  if (stance === "support") return "positive";
  if (stance === "question" || NEUTRAL_RE.test(clean)) return "neutral";
  const venueMention = accounts?.size && Array.from(plain.matchAll(/\bat\s+@(\w+)/gi)).some((m) => accounts.has(m[1]?.toLowerCase() ?? ""));
  const evaluation = venueMention
    ? clean.replace(
        /\b(?:great|excellent|good|impressive|best|valuable|insightful)\s+(?:event|meetup|talk|session|workshop|conference|presentation|panel|warm[ -]?up|concert|hackathon)s?\b/gi,
        " ",
      )
    : clean;
  return POSITIVE_RE.test(evaluation) ? "positive" : "neutral";
}

function sentimentOfMention(m: Pick<EchoMentionView, "title" | "quote" | "stance" | "sentiment">): EchoSentiment {
  return m.sentiment ?? inferSentiment(`${m.title} ${m.quote}`, m.stance);
}

export function sentimentSummaryOf(
  items: readonly Pick<EchoMentionView, "title" | "quote" | "stance" | "sentiment">[],
): EchoSentimentSummary {
  if (items.length === 0) return EMPTY_SENTIMENT;
  let positive = 0;
  let neutral = 0;
  let negative = 0;
  for (const it of items) {
    const s = sentimentOfMention(it);
    if (s === "positive") positive += 1;
    else if (s === "negative") negative += 1;
    else neutral += 1;
  }
  const total = positive + neutral + negative;
  if (total === 0) return EMPTY_SENTIMENT;
  const positivePct = Math.round((positive / total) * 100);
  const negativePct = Math.round((negative / total) * 100);
  const neutralPct = Math.max(0, 100 - positivePct - negativePct);
  return { positive, neutral, negative, total, positivePct, neutralPct, negativePct };
}

function authorKeyOf(m: Pick<EchoMentionView, "pf" | "author" | "key">): string {
  const clean = m.author.trim().toLowerCase().replace(/^@/, "");
  return `${m.pf}:${clean || m.key}`;
}

function slotForSentiment(sentiment: EchoSentiment, usedSlots: Set<0 | 1 | 2 | 3>): 0 | 1 | 2 | 3 {
  const preferred: readonly (0 | 1 | 2 | 3)[] =
    sentiment === "positive" ? [3, 2, 0, 1] : sentiment === "negative" ? [1, 2, 0, 3] : [0, 2, 3, 1];
  for (const s of preferred) {
    if (!usedSlots.has(s)) {
      usedSlots.add(s);
      return s;
    }
  }
  return preferred[0] ?? 0;
}

function cleanSnippet(text: string, maxLen: number): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

const DEFAULT_CLUSTER_COPY: Readonly<Record<EchoSentiment, { readonly title: string; readonly thesis: string }>> = {
  positive: { title: "Positive endorsement", thesis: "Readers highlight concrete takeaways and endorse the core direction." },
  neutral: { title: "Follow-up & extensions", thesis: "Readers ask practical questions or connect the topic with adjacent ideas." },
  negative: { title: "Critiques & friction points", thesis: "Readers point out adoption barriers, trade-offs, or areas to simplify." },
};

function sentimentRank(s: EchoSentiment): number {
  return s === "negative" ? 3 : s === "positive" ? 2 : 1;
}

function deduplicateVoices(items: readonly EchoMentionView[]): {
  readonly voices: readonly EchoMentionView[];
  readonly skippedCount: number;
} {
  let skippedCount = 0;
  const byAuthor = new Map<string, EchoMentionView>();
  for (const m of items) {
    if (isCheckinNoise(`${m.title} ${m.quote}`, m.via === "search" && !m.human ? undefined : m.stance)) {
      skippedCount += 1;
      continue;
    }
    const ak = authorKeyOf(m);
    const prev = byAuthor.get(ak);
    if (!prev) {
      byAuthor.set(ak, m);
      continue;
    }
    const curRank = sentimentRank(sentimentOfMention(m));
    const prevRank = sentimentRank(sentimentOfMention(prev));
    if (curRank > prevRank || (curRank === prevRank && m.eng > prev.eng)) {
      byAuthor.set(ak, m);
    }
  }
  return { voices: [...byAuthor.values()], skippedCount };
}

export function liveSummaryOf(mentions: readonly EchoMentionView[], explicitViewpoints?: readonly EchoViewpoint[]): EchoLiveSummary {
  const basePool = mentions.filter((m) => m.role !== "own");
  if (basePool.length === 0) return EMPTY_LIVE_SUMMARY;
  const { voices: effective, skippedCount } = deduplicateVoices(basePool);
  if (effective.length === 0) return { ...EMPTY_LIVE_SUMMARY, skippedCount };
  const sentiment = sentimentSummaryOf(effective);
  const totalAuthors = effective.length;
  const lowSample = totalAuthors < 4;
  const minAuthorsToCluster = effective.length >= 4 && totalAuthors >= 3 ? 2 : 1;

  interface RawCluster {
    readonly id: string;
    readonly title: string;
    readonly thesis: string;
    readonly sentiment: EchoSentiment;
    readonly items: EchoMentionView[];
  }
  const rawClusters: RawCluster[] = [];
  const emergingItems: EchoMentionView[] = [];

  if (explicitViewpoints && explicitViewpoints.length > 0) {
    const byVp = new Map<string, EchoMentionView[]>();
    for (const vp of explicitViewpoints) byVp.set(vp.id, []);
    const fallbackByStance = new Map<EchoStance, string>();
    for (const vp of explicitViewpoints) {
      if (!fallbackByStance.has(vp.stance)) fallbackByStance.set(vp.stance, vp.id);
    }
    for (const m of effective) {
      const targetVp =
        m.topic && byVp.has(m.topic) ? m.topic : m.stance && fallbackByStance.has(m.stance) ? fallbackByStance.get(m.stance) : undefined;
      if (targetVp) byVp.get(targetVp)?.push(m);
      else emergingItems.push(m);
    }
    for (const vp of explicitViewpoints) {
      const group = byVp.get(vp.id) ?? [];
      if (group.length === 0) continue;
      const authorsCount = new Set(group.map(authorKeyOf)).size;
      if (authorsCount < minAuthorsToCluster && rawClusters.length >= 1) {
        emergingItems.push(...group);
        continue;
      }
      const groupSent = inferSentiment(`${vp.title} ${vp.desc ?? ""}`, vp.stance);
      rawClusters.push({
        id: vp.id,
        title: cleanSnippet(vp.title, 44),
        thesis: cleanSnippet(vp.desc || DEFAULT_CLUSTER_COPY[groupSent].thesis, 110),
        sentiment: groupSent,
        items: group,
      });
    }
  }

  if (rawClusters.length === 0) {
    const buckets: Record<EchoSentiment, EchoMentionView[]> = { positive: [], neutral: [], negative: [] };
    for (const m of effective) buckets[sentimentOfMention(m)].push(m);
    for (const key of ["positive", "neutral", "negative"] as const) {
      const group = buckets[key];
      if (group.length === 0) continue;
      const authorsCount = new Set(group.map(authorKeyOf)).size;
      if (authorsCount < minAuthorsToCluster && rawClusters.length >= 1) {
        emergingItems.push(...group);
        continue;
      }
      const lead = [...group].sort((a, b) => b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0))[0];
      const def = DEFAULT_CLUSTER_COPY[key];
      rawClusters.push({
        id: `live-${key}`,
        title: cleanSnippet(lead?.title || lead?.quote || def.title, 44) || def.title,
        thesis: def.thesis,
        sentiment: key,
        items: group,
      });
    }
  }

  if (rawClusters.length === 0 && emergingItems.length > 0) {
    const lead = emergingItems[0];
    const leadSent = lead ? sentimentOfMention(lead) : "positive";
    rawClusters.push({
      id: "live-main",
      title: cleanSnippet(lead?.title || lead?.quote || DEFAULT_CLUSTER_COPY[leadSent].title, 44),
      thesis: DEFAULT_CLUSTER_COPY[leadSent].thesis,
      sentiment: leadSent,
      items: [...emergingItems],
    });
    emergingItems.length = 0;
  }

  rawClusters.sort((a, b) => b.items.length - a.items.length);
  const usedSlots = new Set<0 | 1 | 2 | 3>();
  const viewpoints: EchoLiveViewpoint[] = rawClusters.slice(0, 4).map((cl) => {
    const top = [...cl.items].sort((a, b) => b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0))[0];
    const authors = new Set(cl.items.map(authorKeyOf)).size;
    const platforms = [...new Set(cl.items.map((x) => x.pf))].slice(0, 3);
    return {
      id: cl.id,
      slot: slotForSentiment(cl.sentiment, usedSlots),
      title: cl.title,
      thesis: cl.thesis,
      sentiment: cl.sentiment,
      count: cl.items.length,
      authors,
      sharePct: Math.round((cl.items.length / effective.length) * 100),
      quote: cleanSnippet(top?.quote || top?.title || "", 140),
      quoteAuthor: top?.author ? `@${top.author.replace(/^@/, "")}` : (top?.pf ?? ""),
      platforms,
    };
  });

  for (const extra of rawClusters.slice(4)) emergingItems.push(...extra.items);

  let consensus: string | null = null;
  if (viewpoints.length >= 2) {
    const posVp = viewpoints.find((v) => v.sentiment === "positive") ?? viewpoints[0];
    const otherVp = viewpoints.find((v) => v.id !== posVp?.id);
    if (posVp && otherVp) consensus = `${posVp.title} (${posVp.sharePct}%) · ${otherVp.title} (${otherVp.sharePct}%)`;
  } else if (viewpoints.length === 1 && (viewpoints[0]?.authors ?? 0) >= 2) {
    const only = viewpoints[0];
    if (only) consensus = only.quote || only.title;
  }

  const emergingLead = [...emergingItems].sort((a, b) => b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0))[0];
  return {
    totalPosts: effective.length,
    totalAuthors,
    sentiment,
    consensus,
    viewpoints,
    emergingCount: emergingItems.length,
    emergingSample: emergingLead ? cleanSnippet(emergingLead.quote || emergingLead.title, 100) : null,
    skippedCount,
    lowSample,
  };
}

export function dayOf(at: number, start: number, zone: number): number {
  const shift = zone * 60_000;
  return Math.floor((at + shift) / DAY) - Math.floor((start + shift) / DAY);
}

export function turnoutOf(
  start: number,
  joins: readonly { readonly by: string; readonly at: number }[],
  seen: readonly { readonly who: string; readonly how?: "scan" | "manual" | undefined }[],
  zone: number,
): EchoTurnout {
  const preJoins = joins.filter((j) => j.at <= start);
  const firstJoinAt = new Map<string, number>();
  for (const j of preJoins) {
    const prev = firstJoinAt.get(j.by);
    if (prev === undefined || j.at < prev) firstJoinAt.set(j.by, j.at);
  }
  const registered = new Set(firstJoinAt.keys());
  const came = new Set(seen.map((x) => x.who));
  const scan = new Set(seen.filter((x) => x.how === "scan").map((x) => x.who)).size;
  const people = new Set([...registered, ...came]);
  const walk = [...came].filter((who) => !registered.has(who)).length;
  const all = people.size;
  const addedByDay = new Map<number, number>();
  for (const ts of firstJoinAt.values()) {
    const d = Math.max(-14, Math.min(0, dayOf(ts, start, zone)));
    addedByDay.set(d, (addedByDay.get(d) ?? 0) + 1);
  }
  const regBins: { day: number; added: number; total: number }[] = [];
  let running = 0;
  for (let d = -14; d <= 0; d++) {
    const added = addedByDay.get(d) ?? 0;
    running += added;
    regBins.push({ day: d, added, total: running });
  }
  return {
    all,
    came: came.size,
    walk,
    scan,
    manual: came.size - scan,
    registered: registered.size,
    rate: registered.size > 0 ? (came.size - walk) / registered.size : null,
    absent: all - came.size,
    regBins,
  };
}

function mentionsEventInText(text: string, eventId: string): boolean {
  if (!text) return false;
  if (text.includes(`/events/${eventId}`) || text.includes(`/events/${encodeURIComponent(eventId)}`)) return true;
  const tilde = eventId.indexOf("~");
  const shortKey = tilde >= 0 ? eventId.slice(tilde + 1) : "";
  if (shortKey.length >= 6 && text.includes(`/events/`) && text.includes(shortKey)) return true;
  const code = shortCodeOfId(eventId);
  return code.length >= 6 && text.includes(`/events/`) && text.toLowerCase().includes(code);
}

export function postNoteText(
  body: PostNoteRecord | { readonly text?: string | undefined; readonly segments?: readonly string[] | undefined },
): string {
  return body.text || ("segments" in body && Array.isArray(body.segments) ? body.segments.join("\n\n") : "");
}

export function cityRipplesOf(
  event: EchoEvent,
  ctx: {
    readonly residents: ReadonlySet<string>;
    readonly moderators: ReadonlySet<string>;
    readonly gardenHandleByDid: ReadonlyMap<string, string>;
    readonly liveSays: readonly Item<{ readonly event: string; readonly text: string }>[];
    readonly liveLeans: readonly Item<object>[];
    readonly liveHides: readonly Item<object>[];
    readonly takes: readonly Take[];
    readonly archiveNotes: readonly { readonly ref: string; readonly kind: Material["kind"]; readonly url?: string; readonly at: number }[];
    readonly archiveFiles: readonly { readonly ref: string; readonly at: number }[];
    readonly archiveExtras?: readonly { readonly ref: string; readonly at: number }[];
    readonly arcComments: readonly Item<{ readonly item: string; readonly text: string }>[];
    readonly arcConnects: readonly Item<{ readonly chan: string; readonly to: string; readonly off?: boolean }>[];
    readonly sitePages: readonly Item<SitePage>[];
    readonly postNotes: readonly Item<{
      readonly text?: string | undefined;
      readonly segments?: readonly string[] | undefined;
      readonly event?: string | undefined;
      readonly receipts?: readonly { readonly platform: string; readonly url: string; readonly handle?: string | undefined }[] | undefined;
    }>[];
  },
): {
  readonly ripples: EchoCityRipples;
  readonly timestamps: readonly { readonly at: number; readonly label: string }[];
  readonly archivedUrls: ReadonlySet<string>;
  readonly postReceipts: readonly PostReceiptItem[];
} {
  const timestamps: { at: number; label: string }[] = [];
  const hiddenSays = new Set(ctx.liveHides.filter((h) => ctx.moderators.has(h.by)).map((h) => h.key));
  const leanCount = new Map<string, number>();
  for (const lean of ctx.liveLeans) leanCount.set(lean.key, (leanCount.get(lean.key) ?? 0) + 1);
  const visibleSays = ctx.liveSays.filter((s) => s.body.event === event.id && ctx.residents.has(s.by) && !hiddenSays.has(ref(s.by, s.key)));
  let totalLeans = 0;
  let topQuestion: { text: string; leans: number; by: string; at: number } | null = null;
  for (const say of visibleSays) {
    const l = leanCount.get(ref(say.by, say.key)) ?? 0;
    totalLeans += l;
    timestamps.push({ at: say.at, label: say.body.text.slice(0, 32) });
    if (!topQuestion || l > topQuestion.leans || (l === topQuestion.leans && say.at < topQuestion.at)) {
      topQuestion = { text: say.body.text, leans: l, by: say.by, at: say.at };
    }
  }

  const eventTakes = ctx.takes.filter((t) => t.body.event === event.id && ctx.residents.has(t.by));
  let totalDurMs = 0;
  let transcribed = 0;
  let translated = 0;
  for (const t of eventTakes) {
    for (const part of t.body.parts ?? []) totalDurMs += part.dur;
    if (t.body.text !== undefined) transcribed += 1;
    if ((t.body.translations?.length ?? 0) > 0 || t.body.tr) translated += 1;
    timestamps.push({ at: t.at, label: t.body.title || "现场录音" });
  }

  const materialRefs = new Set<string>();
  const archivedUrls = new Set<string>();
  let notesCount = 0;
  let linksCount = 0;
  for (const m of ctx.archiveNotes) {
    materialRefs.add(m.ref);
    if (m.kind === "audio") continue;
    if (m.kind !== "link") notesCount += 1;
    else {
      linksCount += 1;
      if (m.url) {
        const parsed = parseUrlLocally(m.url);
        archivedUrls.add(parsed ? parsed.url : m.url.trim());
      }
    }
    timestamps.push({ at: m.at, label: "档案收录" });
  }
  for (const ex of ctx.archiveExtras ?? []) {
    materialRefs.add(ex.ref);
    notesCount += 1;
    timestamps.push({ at: ex.at, label: "档案收录" });
  }
  for (const f of ctx.archiveFiles) {
    materialRefs.add(f.ref);
    timestamps.push({ at: f.at, label: "档案文件" });
  }
  const activeConnects = ctx.arcConnects.filter((c) => c.body.off !== true);
  for (const c of activeConnects) {
    if (c.body.chan === event.id) materialRefs.add(c.body.to);
  }
  const connectsCount = activeConnects.filter((c) => c.body.chan === event.id || materialRefs.has(c.body.to)).length;
  const eventComments = ctx.arcComments.filter((c) => materialRefs.has(c.body.item));
  for (const c of eventComments) timestamps.push({ at: c.at, label: "档案讨论" });

  const essays: { ref: string; by: string; handle?: string; slug: string; title: string; at: number }[] = [];
  for (const p of ctx.sitePages) {
    if (!ctx.residents.has(p.by)) continue;
    if (!mentionsEventInText(p.body.text, event.id)) continue;
    const handle = ctx.gardenHandleByDid.get(p.by);
    essays.push({
      ref: ref(p.by, p.key),
      by: p.by,
      ...(handle ? { handle } : {}),
      slug: p.key,
      title: p.body.title,
      at: p.at,
    });
    timestamps.push({ at: p.at, label: p.body.title || "花园长文" });
  }

  const notes: { ref: string; by: string; text: string; at: number; receiptsCount: number }[] = [];
  const postReceipts: PostReceiptItem[] = [];
  for (const n of ctx.postNotes) {
    const text = postNoteText(n.body);
    const matched = n.body.event === event.id || (!n.body.event && mentionsEventInText(text, event.id));
    if (!matched) continue;
    const recs = (n.body.receipts ?? []).filter((r) => isCreditUrl(r.url));
    notes.push({ ref: ref(n.by, n.key), by: n.by, text: text.slice(0, 140), at: n.at, receiptsCount: recs.length });
    timestamps.push({ at: n.at, label: "发布台分发" });
    for (const r of recs) {
      if (r.url) {
        postReceipts.push({
          by: n.by,
          at: n.at,
          text: text.slice(0, 180),
          ...("segments" in n.body ? { post: { ref: ref(n.by, n.key) } } : {}),
          platform: r.platform,
          url: r.url,
          ...(r.handle ? { handle: r.handle } : {}),
        });
      }
    }
  }

  const materialsCount = notesCount + linksCount + ctx.archiveFiles.length;
  const total = visibleSays.length + eventTakes.length + materialsCount + eventComments.length + essays.length + notes.length;
  const retained = eventTakes.length > 0 || materialsCount > 0 || essays.length > 0;
  return {
    ripples: {
      total,
      retained,
      live: { questions: visibleSays.length, leans: totalLeans, topQuestion },
      tape: { takes: eventTakes.length, minutes: Math.max(0, Math.round(totalDurMs / 60_000)), transcribed, translated },
      archive: {
        materials: materialsCount,
        notes: notesCount,
        links: linksCount,
        files: ctx.archiveFiles.length,
        comments: eventComments.length,
        connects: connectsCount,
      },
      garden: { essays },
      post: { notes },
    },
    timestamps,
    archivedUrls,
    postReceipts,
  };
}

function sumPairs(pairs: readonly (readonly [string, number])[] | undefined): number {
  if (!pairs) return 0;
  let sum = 0;
  for (const [, v] of pairs) sum += v;
  return sum;
}

function retainMetrics(prev: EchoStoredSnap | undefined, observation: EchoStoredSnap): EchoStoredSnap {
  if (!prev) return observation;
  const missingViews = prev.views !== undefined && observation.views === undefined;
  return {
    ...observation,
    ...(missingViews ? { views: prev.views } : {}),
    ...(missingViews && prev.floor ? { floor: true } : {}),
    ...(prev.n ? { n: [...new Map([...prev.n, ...(observation.n ?? [])])].slice(-8) } : {}),
  };
}

function snapAtWindow(snaps: readonly EchoStoredSnap[], cutoffMs: number): EchoStoredSnap | undefined {
  if (snaps.length === 0) return undefined;
  let chosen: EchoStoredSnap | undefined;
  for (const s of snaps) {
    if (s.at <= cutoffMs) chosen = s;
  }
  return chosen ?? snaps[0];
}

function urlMatchesOwnDomain(url: string, domains: readonly string[]): boolean {
  if (domains.length === 0) return false;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return false;
  }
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

function inferLocalStance(text: string): EchoStance {
  const lower = text.toLowerCase();
  if (/质疑|批评|反对|悬浮|泡沫|焦虑|担忧|收紧|退回|争议|bubble|critique|skeptic|panic|problem/.test(lower)) return "critique";
  if (/如何|怎么|追问|请问|是否|实测|清单|求证|question|how to|curious/.test(lower)) return "question";
  if (/延伸|反思|对比|精读|播客|拆解|视角|reflect|compare|essay/.test(lower)) return "extend";
  return inferSentiment(text) === "positive" ? "support" : "extend";
}

function sentimentForStance(stance: EchoStance): EchoSentiment {
  return stance === "support" ? "positive" : stance === "critique" ? "negative" : "neutral";
}

function wechatArticleAliases(mentions: readonly EchoStoredMention[], trusted: (by: string) => boolean) {
  const articles = new Map<string, Set<string>>();
  for (const m of mentions) {
    if (m.pf !== "wx" || !m.key.startsWith("wx:") || m.kind === "reply" || m.kind === "repost" || m.replyTo || !trusted(m.by)) continue;
    const parsed = parseUrlLocally(m.url);
    if (parsed?.pf !== "wx") continue;
    const keys = articles.get(parsed.key) ?? new Set<string>();
    keys.add(m.key);
    articles.set(parsed.key, keys);
  }
  const aliases = new Map<string, string>();
  for (const [canonical, keys] of articles) {
    const stored = keys.has(canonical) ? canonical : [...keys].sort()[0];
    if (!stored) continue;
    aliases.set(canonical, stored);
    for (const key of keys) aliases.set(key, stored);
  }
  return aliases;
}

export function foldMentionsForTarget(ctx: {
  readonly cityDid: string;
  readonly targetId: string;
  readonly targetAliases?: readonly string[];
  readonly start: number | null;
  readonly zone: number;
  readonly ownAccounts: readonly string[];
  readonly creatorAccounts?: readonly { readonly pf: string; readonly handle: string }[];
  readonly ownDomains?: readonly string[];
  readonly hostDids?: readonly string[];
  readonly managers: ReadonlySet<string>;
  readonly mentions: readonly EchoStoredMention[];
  readonly judges: readonly JudgeItem[];
  readonly archivedUrls: ReadonlySet<string>;
  readonly postReceipts?: readonly PostReceiptItem[];
}): EchoMentionView[] {
  const { targetId, start, zone, managers, cityDid } = ctx;
  const targetSet = new Set([targetId, ...(ctx.targetAliases ?? [])]);
  const names = ctx.creatorAccounts?.map((h) => h.handle) ?? ctx.ownAccounts;
  const ownAccounts = new Set(names.map((a) => a.trim().toLowerCase().replace(/^@/, "")).filter(Boolean));
  const creatorKeys = ctx.creatorAccounts && new Set(ctx.creatorAccounts.map((h) => identityKeyOf(h.pf, h.handle)));
  const matchesAccount = (pf: string, author: string) =>
    creatorKeys ? creatorKeys.has(identityKeyOf(pf, author)) : ownAccounts.has(author.trim().toLowerCase().replace(/^@/, ""));
  const ownDomains = ctx.ownDomains ?? [];
  const hostSet = new Set(ctx.hostDids ?? []);

  const matchesStoredAccount = (m: EchoStoredMention): boolean => {
    if (!creatorKeys || creatorKeys.size === 0) return false;
    if (m.author && creatorKeys.has(identityKeyOf(m.pf, m.author))) return true;
    if (m.pf !== "ins") {
      const urlHandle = inferHandleFromUrl(m.url);
      if (urlHandle && urlHandle.toLowerCase() !== "i" && creatorKeys.has(identityKeyOf(m.pf, urlHandle))) return true;
    }
    return false;
  };
  const directMentions = ctx.mentions.filter(
    (m) => targetSet.has(m.target) || Boolean(m.targets?.some((t) => targetSet.has(t))) || matchesStoredAccount(m),
  );
  const directKeys = new Set(directMentions.map((m) => m.key));
  const mentions =
    creatorKeys && creatorKeys.size > 0
      ? ctx.mentions.filter(
          (m) =>
            targetSet.has(m.target) ||
            Boolean(m.targets?.some((t) => targetSet.has(t))) ||
            matchesStoredAccount(m) ||
            (m.replyTo !== undefined && directKeys.has(m.replyTo)),
        )
      : directMentions;
  const trusted = (by: string) => by === cityDid || managers.has(by);
  const aliases = wechatArticleAliases(mentions, trusted);
  const storedKey = (key: string) => aliases.get(key) ?? key;

  const prefixes = [...targetSet].map((id) => `${id}~`);
  const judgeByKey = new Map<string, JudgeItem>();
  for (const j of [...ctx.judges].sort((a, b) => a.at - b.at)) {
    if (!managers.has(j.by)) continue;
    const hitPrefix = prefixes.find((p) => j.key.startsWith(p));
    if (!hitPrefix) continue;
    judgeByKey.set(storedKey(j.key.slice(hitPrefix.length)), j);
  }

  const grouped = new Map<string, EchoStoredMention[]>();
  for (const m of mentions) {
    if (m.kind === "repost") continue;
    if (m.pf === "x" && m.via === "search" && !m.kind && !judgeByKey.has(m.key) && /^\s*RT\s+@[a-z0-9_]+:/i.test(m.quote || m.title || ""))
      continue;
    const key = trusted(m.by) ? storedKey(m.key) : m.key;
    const list = grouped.get(key) ?? [];
    list.push(m);
    grouped.set(key, list);
  }

  const synthesized = new Map<string, { by: string; at: number; url: string; pf: string; author: string; quote: string }>();
  const linked = new Map<string, NonNullable<EchoMentionView["post"]>>();
  for (const r of ctx.postReceipts ?? []) {
    const parsed = parseUrlLocally(r.url);
    if (!parsed) continue;
    const key = storedKey(parsed.key);
    if (r.post && (!linked.has(key) || r.post.credited)) linked.set(key, r.post);
    if (grouped.has(key) || synthesized.has(key)) continue;
    synthesized.set(key, {
      by: r.by,
      at: r.at,
      url: parsed.url,
      pf: parsed.pf === "web" ? r.platform : parsed.pf,
      author: r.handle ?? "",
      quote: r.text,
    });
  }

  const out: EchoMentionView[] = [];
  const cutoff7d = start !== null ? start + 7 * DAY : Number.POSITIVE_INFINITY;

  for (const [key, records] of grouped) {
    const tier = (item: EchoStoredMention): number =>
      item.by === cityDid ? 3 : managers.has(item.by) ? (item.via === "search" ? 2 : 4) : 1;
    const ordered = [...records].sort((a, b) => tier(a) - tier(b) || a.updatedAt - b.updatedAt);
    const primary = ordered.at(-1) as EchoStoredMention;
    const earliest = [...records].sort((a, b) => a.updatedAt - b.updatedAt)[0] as EchoStoredMention;

    const allSnaps: EchoStoredSnap[] = [];
    for (const r of records) {
      for (const sn of r.snaps ?? []) allSnaps.push(sn);
    }
    allSnaps.sort((a, b) => a.at - b.at);
    const dedupSnaps: (EchoStoredSnap & { readonly viewAt?: number })[] = [];
    for (const observation of allSnaps) {
      const prev = dedupSnaps.at(-1);
      const retained = retainMetrics(prev, observation);
      const sn = prev?.views !== undefined && observation.views === undefined ? { ...retained, viewAt: prev.viewAt ?? prev.at } : retained;
      if (prev && Math.abs(sn.at - prev.at) < 60_000) dedupSnaps[dedupSnaps.length - 1] = sn;
      else dedupSnaps.push(sn);
    }

    const latestSnap = dedupSnaps.at(-1);
    const firstSnap = dedupSnaps[0];
    const snap7d = snapAtWindow(dedupSnaps, cutoff7d);

    const judge = judgeByKey.get(key);
    const signedByManager = primary.by !== cityDid && managers.has(primary.by);
    const signedByCity = records.some((r) => r.by === cityDid);

    let verdict: EchoVerdict;
    if (judge) {
      verdict = judge.body.v;
    } else if (signedByManager || primary.via === "post" || primary.via === "hand") {
      verdict = "y";
    } else if (signedByCity) {
      verdict = creatorKeys && primary.via === "search" && primary.q && isPlatformQuery(primary.q) ? "n" : (primary.ai ?? "u");
    } else {
      verdict = primary.ai ?? "u";
    }

    const parsedCanonical = parseUrlLocally(primary.url);
    const canonicalUrl = parsedCanonical ? parsedCanonical.url : primary.url.trim();

    const instagram = primary.pf === "ins";
    const cityPost = instagram ? records.find((r) => r.by === cityDid) : undefined;
    const candidate = (cityPost?.author || primary.author || "").trim();
    const authorClean = instagram && candidate === "Instagram" && !matchesAccount("ins", candidate) ? "" : candidate;
    const isBound = matchesAccount(primary.pf, authorClean);
    const inferredRole: EchoMentionRole =
      primary.role ??
      (isBound || urlMatchesOwnDomain(canonicalUrl, ownDomains) || records.some((r) => hostSet.has(r.by) && r.via === "post")
        ? "own"
        : "person");

    const coauthor =
      !isBound && cityPost?.role === "own" && cityPost.via === "search" && cityPost.q?.startsWith("ins:@")
        ? cityPost.q
            .slice(5)
            .split(",@")
            .find((name) => /^[A-Za-z0-9._]{1,30}$/.test(name) && matchesAccount("ins", name))
        : undefined;
    const wrongOwner =
      !coauthor && creatorKeys?.size && (instagram || primary.pf === "x") && inferredRole === "own" && authorClean && !isBound;
    const role: EchoMentionRole = judge?.body.role ?? (wrongOwner ? "person" : inferredRole);

    const pubAt = instagram ? (cityPost?.at ?? primary.at) : (primary.at ?? firstSnap?.at ?? earliest.updatedAt);
    const day = pubAt !== undefined && start !== null ? dayOf(pubAt, start, zone) : null;

    const pairs = latestSnap?.n ?? [];
    const eng = sumPairs(pairs);
    const firstEng = sumPairs(firstSnap?.n);
    const eng7d = start !== null ? (day !== null && day <= 7 ? sumPairs(snap7d?.n) : 0) : eng;
    const floor = latestSnap?.floor === true;
    const gone = latestSnap?.gone === true;
    const precision: "exact" | "floor" | "revisit" = floor ? "floor" : dedupSnaps.length >= 2 ? "revisit" : "exact";

    const stance = judge?.body.stance ?? primary.stance;
    const step = judge?.body.step ?? primary.step;
    const topic = judge?.body.topic ?? primary.topic;
    const autoX = primary.pf === "x" && primary.via === "search";
    const replyTo = judge?.body.replyTo ?? (autoX && primary.kind !== "reply" ? undefined : primary.replyTo);
    const cleanTitle = (primary.title ?? "").trim();
    const cleanQuote = (primary.quote ?? "").trim();
    const manual = judge?.body.stance ?? (primary.via === "hand" ? primary.stance : undefined);
    const sentiment = manual
      ? sentimentForStance(manual)
      : inferSentiment(`${cleanTitle} ${cleanQuote}`, autoX && stance === "support" ? undefined : stance, ownAccounts);
    const snapPoints: EchoSnapPoint[] = dedupSnaps.map((sn) => ({
      at: sn.at,
      eng: sumPairs(sn.n),
      ...(sn.views !== undefined ? { views: sn.views } : {}),
      ...(sn.viewAt !== undefined ? { viewAt: sn.viewAt } : {}),
    }));

    const post = linked.get(key);
    out.push({
      key,
      url: canonicalUrl,
      pf: primary.pf,
      ...(pubAt !== undefined ? { at: pubAt } : {}),
      ...(!instagram && primary.at === undefined ? { inferredAt: true } : {}),
      day,
      author: authorClean,
      ...(coauthor ? { coauthor } : {}),
      role,
      title: cleanTitle,
      quote: cleanQuote,
      via: primary.via,
      ...(post ? { post } : {}),
      ...(primary.q ? { q: primary.q } : {}),
      by: earliest.by,
      ...(primary.ai ? { ai: primary.ai } : {}),
      ...(judge ? { human: judge.body.v } : {}),
      verdict,
      ...(stance ? { stance } : {}),
      sentiment,
      ...(step ? { step } : {}),
      ...(topic ? { topic } : {}),
      ...(replyTo ? { replyTo: storedKey(replyTo) } : {}),
      n: pairs,
      eng,
      eng7d,
      deltaEng: dedupSnaps.length >= 2 ? eng - firstEng : 0,
      ...(latestSnap?.views !== undefined ? { views: latestSnap.views } : {}),
      floor,
      gone,
      precision,
      ...(firstSnap ? { firstSnapAt: firstSnap.at } : {}),
      ...(latestSnap ? { lastSnapAt: latestSnap.at } : {}),
      snapCount: dedupSnaps.length,
      snaps: snapPoints,
      archived: ctx.archivedUrls.has(canonicalUrl),
    });
  }

  for (const [key, syn] of synthesized) {
    const judge = judgeByKey.get(key);
    const verdict: EchoVerdict = judge ? judge.body.v : "y";
    const isOwn = hostSet.has(syn.by) || matchesAccount(syn.pf, syn.author);
    const role: EchoMentionRole = judge?.body.role ?? (isOwn ? "own" : "person");
    const day = start !== null ? dayOf(syn.at, start, zone) : null;
    const synStance = judge?.body.stance;
    const post = linked.get(key);
    out.push({
      key,
      url: syn.url,
      pf: syn.pf,
      at: syn.at,
      day,
      author: syn.author,
      role,
      title: "",
      quote: syn.quote,
      via: "post",
      ...(post ? { post } : {}),
      by: syn.by,
      ...(judge ? { human: judge.body.v } : {}),
      verdict,
      ...(synStance ? { stance: synStance } : {}),
      sentiment: synStance ? sentimentForStance(synStance) : inferSentiment(syn.quote),
      ...(judge?.body.step ? { step: judge.body.step } : {}),
      ...(judge?.body.topic ? { topic: judge.body.topic } : {}),
      ...(judge?.body.replyTo ? { replyTo: storedKey(judge.body.replyTo) } : {}),
      n: [],
      eng: 0,
      eng7d: 0,
      deltaEng: 0,
      floor: false,
      gone: false,
      precision: "exact",
      snapCount: 0,
      snaps: [],
      archived: ctx.archivedUrls.has(syn.url),
    });
  }

  return out.sort((a, b) => b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0));
}

export function timelineAndSpikes(
  start: number,
  ageDays: number,
  zone: number,
  confirmed: readonly EchoMentionView[],
  cityTimestamps: readonly { readonly at: number; readonly label: string }[],
) {
  const bins = new Map<
    number,
    { own: number; org: number; person: number; city: number; eng: number; bestLabel: string; bestScore: number; bestKey?: string }
  >();
  for (let d = -7; d <= 30; d++) {
    bins.set(d, { own: 0, org: 0, person: 0, city: 0, eng: 0, bestLabel: "", bestScore: -1 });
  }
  let before7Count = 0;
  let after30Count = 0;
  for (const m of confirmed) {
    if (m.day === null) continue;
    if (m.day < -7) {
      before7Count += 1;
      continue;
    }
    if (m.day > 30) {
      after30Count += 1;
      continue;
    }
    const b = bins.get(m.day);
    if (!b) continue;
    if (m.role === "own") b.own += 1;
    else if (m.role === "org") b.org += 1;
    else b.person += 1;
    b.eng += m.eng;
    const score = m.eng + (m.role === "org" ? 50 : m.role === "person" ? 20 : 5);
    if (score > b.bestScore) {
      b.bestScore = score;
      b.bestLabel = m.author || m.title || m.pf;
      b.bestKey = m.key;
    }
  }
  for (const ct of cityTimestamps) {
    const d = dayOf(ct.at, start, zone);
    if (d < -7) {
      before7Count += 1;
      continue;
    }
    if (d > 30) {
      after30Count += 1;
      continue;
    }
    const b = bins.get(d);
    if (!b) continue;
    b.city += 1;
    if (10 > b.bestScore) {
      b.bestScore = 10;
      b.bestLabel = ct.label;
    }
  }
  const timeline: EchoTimelineBin[] = [];
  const spikeCandidates: (EchoSpike & { nonOwn: number; score: number })[] = [];
  for (let d = -7; d <= 30; d++) {
    const b = bins.get(d);
    if (!b) continue;
    const total = b.own + b.org + b.person + b.city;
    const nonOwn = b.org + b.person + b.city;
    timeline.push({
      day: d,
      incomplete: d >= ageDays,
      ownCount: b.own,
      orgCount: b.org,
      personCount: b.person,
      cityCount: b.city,
      total,
      eng: b.eng,
    });
    if (total > 0 && b.bestLabel) {
      spikeCandidates.push({
        day: d,
        count: total,
        nonOwn,
        score: b.bestScore,
        label: b.bestLabel.slice(0, 28),
        ...(b.bestKey ? { mentionKey: b.bestKey } : {}),
      });
    }
  }
  const pool = spikeCandidates.some((s) => s.nonOwn > 0) ? spikeCandidates.filter((s) => s.nonOwn > 0) : spikeCandidates;
  const spikes: EchoSpike[] = pool
    .sort((a, b) => b.nonOwn - a.nonOwn || b.count - a.count || b.score - a.score || Math.abs(a.day) - Math.abs(b.day))
    .slice(0, 3)
    .sort((a, b) => a.day - b.day)
    .map(({ day, count, label, mentionKey }) => ({ day, count, label, ...(mentionKey ? { mentionKey } : {}) }));
  return { timeline, before7Count, after30Count, spikes };
}

export function outwardSummaryOf(mentions: readonly EchoMentionView[]): EchoOutwardSummary {
  const confirmed = mentions.filter((m) => m.verdict === "y");
  const external = confirmed.filter((m) => m.role !== "own");
  const ownMentions = confirmed.filter((m) => m.role === "own").length;
  const orgMentions = external.filter((m) => m.role === "org").length;
  const unsure = mentions.filter((m) => m.verdict === "u").length;
  const authorKeys = new Set(external.map((m) => `${m.pf}:${(m.author || m.key).toLowerCase()}`));
  const platforms = [...new Set(confirmed.map((m) => m.pf))];
  const eng = external.reduce((s, m) => s + m.eng, 0);
  const views = external.reduce((s, m) => s + (m.views ?? 0), 0);
  const viewsFloor = external.some((m) => m.floor && (m.views ?? 0) > 0);
  const ext7d = external.filter((m) => m.day !== null && m.day <= 7);
  const authors7d = new Set(ext7d.map((m) => `${m.pf}:${(m.author || m.key).toLowerCase()}`)).size;
  const eng7d = ext7d.reduce((s, m) => s + m.eng7d, 0);
  const byDay = new Map<number, number>();
  for (const m of external) {
    if (m.day !== null && m.day >= 0) byDay.set(m.day, (byDay.get(m.day) ?? 0) + 1);
  }
  const peak = [...byDay.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  const spark7d: number[] = [];
  for (let d = 0; d <= 7; d++) spark7d.push(confirmed.filter((m) => m.day === d).length);
  return {
    mentions: external.length,
    authors: authorKeys.size,
    ownMentions,
    orgMentions,
    platforms,
    eng,
    views,
    viewsFloor,
    unsure,
    mentions7d: ext7d.length,
    authors7d,
    eng7d,
    peakDay: peak ? peak[0] : null,
    spark7d,
  };
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return Math.round(a + (b - a) * (pos - lo));
}

function statOf(values: readonly number[]): EchoIntervalStat {
  const sorted = [...values].sort((a, b) => a - b);
  return { q25: quantile(sorted, 0.25), median: quantile(sorted, 0.5), q75: quantile(sorted, 0.75) };
}

export function categoryBandOf(
  target: { readonly id: string; readonly cat: string },
  matureReports: readonly {
    readonly id: string;
    readonly cat: string;
    readonly came: number;
    readonly cityTotal: number;
    readonly mentions7d: number;
  }[],
): EchoCategoryBand {
  const sameCat = target.cat ? matureReports.filter((r) => r.cat === target.cat) : [];
  const pool = sameCat.length >= 3 ? sameCat : matureReports;
  const label = sameCat.length >= 3 ? target.cat : "";
  if (pool.length < 3) return { label, peersCount: pool.length, ready: false };
  return {
    label,
    peersCount: pool.length,
    ready: true,
    came: statOf(pool.map((p) => p.came)),
    city: statOf(pool.map((p) => p.cityTotal)),
    mentions7d: statOf(pool.map((p) => p.mentions7d)),
  };
}

export function headlineOf(started: boolean, turnout: EchoTurnout, city: EchoCityRipples, outward: EchoOutwardSummary): string {
  const ratePct = turnout.rate !== null ? Math.round(turnout.rate * 100) : null;
  if (!started) {
    return `活动尚未开始：当前已报名 ${turnout.registered} 人${outward.mentions > 0 ? `，已有 ${outward.mentions} 条预热提及` : ""}。`;
  }
  const parts: string[] = [];
  if (turnout.came > 0) parts.push(`到场 ${turnout.came} 人${ratePct !== null ? `（签到率 ${ratePct}%）` : ""}`);
  else if (turnout.registered > 0) parts.push(`报名 ${turnout.registered} 人`);
  else parts.push("暂无签到记录");

  const cityBits: string[] = [];
  if (city.live.questions > 0) cityBits.push(`${city.live.questions} 条现场提问`);
  if (city.tape.takes > 0) cityBits.push(`${city.tape.takes} 段录音`);
  if (city.archive.materials > 0) cityBits.push(`${city.archive.materials} 件档案`);
  if (city.garden.essays.length > 0) cityBits.push(`${city.garden.essays.length} 篇花园长文`);
  parts.push(cityBits.length > 0 ? `城内留下 ${cityBits.join("、")}` : "城内暂无沉淀素材");

  if (outward.mentions > 0) {
    parts.push(
      `城外确认 ${outward.mentions} 条独立提及、${outward.authors} 位作者${outward.peakDay !== null ? `（峰值在第 +${outward.peakDay} 天）` : ""}`,
    );
  } else if (outward.ownMentions > 0) {
    parts.push(`官方发出 ${outward.ownMentions} 条动态`);
  } else {
    parts.push("可随时补充城外相关链接");
  }
  return `${parts.join("；")}。`;
}

export function periodSummaryOf(key: EchoPeriodKey, now: number, reports: readonly EchoEventReport[]): EchoPeriodSummary {
  const windowMs = key === "30d" ? 30 * DAY : key === "90d" ? 90 * DAY : Number.POSITIVE_INFINITY;
  const scoped = reports.filter((r) => r.event.started && (windowMs === Number.POSITIVE_INFINITY || r.event.start >= now - windowMs));
  const eventsCount = scoped.length;
  const selfHostedCount = scoped.filter((r) => r.event.selfHosted).length;
  const totalRegistered = scoped.reduce((s, r) => s + r.turnout.registered, 0);
  const totalCame = scoped.reduce((s, r) => s + r.turnout.came, 0);
  const retainedCount = scoped.filter((r) => r.city.retained).length;
  const externalMentions = scoped.reduce((s, r) => s + r.outward.mentions, 0);
  const pendingTotal = scoped.reduce((s, r) => s + r.outward.unsure, 0);
  const uniqueAuthors = new Set<string>();
  for (const r of scoped) {
    for (const m of r.confirmed) {
      if (m.role !== "own") uniqueAuthors.add(`${m.pf}:${(m.author || m.key).toLowerCase()}`);
    }
  }
  return {
    key,
    eventsCount,
    selfHostedCount,
    selfHostedRate: eventsCount > 0 ? selfHostedCount / eventsCount : null,
    totalRegistered,
    totalCame,
    retainedCount,
    retainedRate: eventsCount > 0 ? retainedCount / eventsCount : null,
    externalMentions,
    externalAuthors: uniqueAuthors.size,
    pendingTotal,
  };
}

function mdLabelWithZone(ms: number, zone: number): string {
  const d = new Date(ms + zone * 60_000);
  return `${String(d.getUTCMonth() + 1).padStart(2, "0")}.${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function platformStatsOf(confirmed: readonly EchoMentionView[], externalOnly: boolean): readonly EchoPlatformStat[] {
  const map = new Map<string, { pf: string; count: number; eng: number; views: number; viewsFloor: boolean }>();
  for (const m of confirmed) {
    if (externalOnly && m.role === "own") continue;
    const cur = map.get(m.pf) ?? { pf: m.pf, count: 0, eng: 0, views: 0, viewsFloor: false };
    cur.count += 1;
    cur.eng += m.eng;
    cur.views += m.views ?? 0;
    if (m.floor && (m.views ?? 0) > 0) cur.viewsFloor = true;
    map.set(m.pf, cur);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || b.eng - a.eng);
}

const STANCE_DEFAULTS: Readonly<Record<EchoStance, { readonly title: string; readonly desc: string }>> = {
  support: { title: "现场共鸣与支持观点", desc: "认同核心议题与现场表达，分享一手体悟与收获。" },
  extend: { title: "延伸阐释与跨圈层复盘", desc: "结合其他社区实践或长文播客做进一步拆解。" },
  critique: { title: "不同立场质疑与批评", desc: "提出反面追问、边界反思或对现实落差的批评。" },
  question: { title: "具体细节求证与实操追问", desc: "围绕具体做法、材料经验或后续协作机制提出追问。" },
};

export function resolveEventStructure(
  confirmed: readonly EchoMentionView[],
  explicitSteps: readonly EchoProcessStep[] | undefined,
  explicitViewpoints: readonly EchoViewpoint[] | undefined,
  draft: EchoStoredDraft | undefined,
  start: number,
  zone: number,
) {
  const steps: EchoProcessStep[] = [...(explicitSteps && explicitSteps.length > 0 ? explicitSteps : (draft?.steps ?? []))];
  if (steps.length === 0 && confirmed.length > 0) {
    const byDate = new Map<string, EchoMentionView[]>();
    for (const m of [...confirmed].sort((a, b) => (a.at ?? start) - (b.at ?? start))) {
      const d = mdLabelWithZone(m.at ?? start, zone);
      const list = byDate.get(d) ?? [];
      list.push(m);
      byDate.set(d, list);
    }
    let idx = 1;
    for (const [date, group] of [...byDate.entries()].slice(0, 8)) {
      const lead = group[0];
      steps.push({
        id: `s${idx}`,
        date,
        title: (lead?.title || lead?.quote || `${date} 讨论节点`).slice(0, 48),
        desc: `${date} 收录 ${group.length} 篇讨论`,
      });
      idx += 1;
    }
  }
  const viewpoints: EchoViewpoint[] = [
    ...(explicitViewpoints && explicitViewpoints.length > 0 ? explicitViewpoints : (draft?.viewpoints ?? [])),
  ];
  if (viewpoints.length === 0 && confirmed.length > 0) {
    const byStance = new Map<EchoStance, EchoMentionView[]>();
    for (const m of confirmed) {
      const st = m.stance ?? inferLocalStance(`${m.title} ${m.quote}`);
      const list = byStance.get(st) ?? [];
      list.push(m);
      byStance.set(st, list);
    }
    let idx = 1;
    for (const st of ["support", "extend", "critique", "question"] as const) {
      const group = byStance.get(st);
      if (!group || group.length === 0) continue;
      const meta = STANCE_DEFAULTS[st];
      viewpoints.push({
        id: `vp${idx}`,
        stance: st,
        title: (group[0]?.title || group[0]?.quote || meta.title).slice(0, 64),
        desc: meta.desc,
      });
      idx += 1;
    }
  }
  const stepIds = new Set(steps.map((s) => s.id));
  const stepByDate = new Map(steps.map((s) => [s.date, s.id]));
  const vpIds = new Set(viewpoints.map((v) => v.id));
  const vpByStance = new Map(viewpoints.map((v) => [v.stance, v.id]));
  const normalizedConfirmed = confirmed.map((m) => {
    const stance = m.stance ?? inferLocalStance(`${m.title} ${m.quote}`);
    const dateStr = mdLabelWithZone(m.at ?? start, zone);
    const step = m.step && stepIds.has(m.step) ? m.step : (stepByDate.get(dateStr) ?? steps[0]?.id);
    const topic = m.topic && vpIds.has(m.topic) ? m.topic : (vpByStance.get(stance) ?? viewpoints[0]?.id);
    return { ...m, stance, ...(step ? { step } : {}), ...(topic ? { topic } : {}) };
  });
  return { steps, viewpoints, confirmed: normalizedConfirmed };
}

export function creatorWorksAndDualOf(confirmed: readonly EchoMentionView[], zone: number) {
  const normalized = confirmed.map((m) => (m.post?.credited && m.role !== "own" ? { ...m, role: "own" as const } : m));
  const isWork = (m: EchoMentionView) => m.role === "own" && m.post?.credited !== false;
  const owns = normalized.filter(isWork).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const ownByKey = new Map(owns.map((o) => [o.key, o]));
  for (const article of owns) {
    if (article.pf !== "wx") continue;
    const parsed = parseUrlLocally(article.url);
    if (parsed?.pf === "wx") ownByKey.set(parsed.key, article);
  }
  const resolved = normalized.map<EchoMentionView>((m) => {
    if (m.role === "own") return m;
    const parent = m.replyTo ? ownByKey.get(m.replyTo) : undefined;
    if (parent && (m.human || m.via === "hand")) return m;
    const precedes = (post: EchoMentionView) => post.at === undefined || m.at === undefined || post.at <= m.at;
    if (parent && precedes(parent) && (m.pf === parent.pf || (m.pf !== "x" && parent.pf !== "x"))) return m;
    for (const [url] of `${m.title} ${m.quote}`.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
      const cited = parseUrlLocally(url);
      const post = cited && ownByKey.get(cited.key);
      if (post && precedes(post)) return { ...m, replyTo: post.key };
    }
    if (!m.replyTo) return m;
    const { replyTo: _unsupported, ...rest } = m;
    return rest;
  });

  const externalPosts = resolved.filter((m) => m.role !== "own");
  const sortedScores = owns.map((o) => o.eng + Math.round((o.views ?? 0) * 0.02)).sort((a, b) => a - b);
  const midIdx = Math.floor(sortedScores.length / 2);
  const medianOwnScore =
    sortedScores.length === 0
      ? 0
      : sortedScores.length % 2 === 1
        ? (sortedScores[midIdx] ?? 0)
        : ((sortedScores[midIdx - 1] ?? 0) + (sortedScores[midIdx] ?? 0)) / 2;

  const works: EchoCreatorWorkView[] = owns.map((o) => {
    const replies = externalPosts.filter((e) => e.replyTo === o.key);
    const score = o.eng + Math.round((o.views ?? 0) * 0.02);
    const baselineMultiple = owns.length >= 2 && medianOwnScore > 0 && score > 0 ? Math.round((score / medianOwnScore) * 10) / 10 : null;
    return {
      key: o.key,
      pf: o.pf,
      ...(o.at !== undefined ? { at: o.at } : {}),
      title: o.title || o.quote || o.url,
      url: o.url,
      ownEng: o.eng,
      ...(o.views !== undefined ? { ownViews: o.views } : {}),
      deltaEng: o.deltaEng,
      snapCount: o.snapCount,
      ...(o.snaps ? { snaps: o.snaps } : {}),
      baselineMultiple,
      replyCount: replies.length,
      replyEng: replies.reduce((s, r) => s + r.eng, 0),
      sentiment: sentimentSummaryOf(replies),
      liveSummary: liveSummaryOf(replies),
    };
  });

  const byDate = new Map<string, { date: string; ownCount: number; ownTitle?: string; externalCount: number; externalEng: number }>();
  for (const m of [...resolved].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
    if (m.at === undefined || (m.role === "own" && !isWork(m))) continue;
    const d = mdLabelWithZone(m.at, zone);
    const cur = byDate.get(d) ?? { date: d, ownCount: 0, externalCount: 0, externalEng: 0 };
    if (m.role === "own") {
      cur.ownCount += 1;
      if (!cur.ownTitle) cur.ownTitle = (m.title || m.quote).slice(0, 32);
    } else {
      cur.externalCount += 1;
      cur.externalEng += m.eng;
    }
    byDate.set(d, cur);
  }
  const dailyDual = [...byDate.values()].slice(-14);
  const spark = dailyDual.length >= 2 ? dailyDual.slice(-8).map((b) => b.externalCount + b.ownCount) : [externalPosts.length];
  return { confirmed: resolved, ownPosts: owns, externalPosts, works, dailyDual, spark };
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function roundMultiple(value: number, baseline: number): number | null {
  if (baseline <= 0 || value <= 0) return null;
  return Math.round((value / baseline) * 10) / 10;
}

function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@/, "").toLowerCase();
}

function inferHandleFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const segs = u.pathname.split("/").filter(Boolean);
    if ((host === "x.com" || host === "twitter.com") && segs[0] && segs[1] === "status") return segs[0];
    if (host === "bsky.app" && segs[0] === "profile" && segs[1]) return segs[1];
    if (host === "github.com" && segs[0]) return segs[0];
    if (segs[0]?.startsWith("@") && segs[0].length > 1) return segs[0].slice(1);
  } catch {}
  return "";
}

function tagsIn(text: string): string[] {
  return [...text.matchAll(/(?:^|\s)#([\p{L}\p{N}_]{2,48})(?![\p{L}\p{N}_])/gu)].flatMap((m) => m[1] ?? []);
}

function recurringTags(posts: readonly EchoMentionView[]): Map<string, string> {
  const once = new Set<string>();
  const repeated = new Map<string, string>();
  for (const post of posts) {
    const tags = tagsIn(`${post.title} ${post.quote}`);
    for (const tag of tags) {
      const key = tag.toLowerCase();
      if (tag.length >= 4 && once.has(key)) repeated.set(key, tag);
    }
    for (const tag of tags) once.add(tag.toLowerCase());
  }
  return repeated;
}

function topicKeyAndLabelOf(
  post: EchoMentionView,
  tags: ReadonlyMap<string, string>,
  watchCat: string,
  watchTerms: readonly string[],
  selfNames: ReadonlySet<string>,
) {
  const hay = `${post.title} ${post.quote}`.toLowerCase();
  for (const term of watchTerms) {
    const clean = term.trim();
    const low = clean.toLowerCase();
    if (clean.length >= 2 && !selfNames.has(low) && hay.includes(low)) return { key: `topic:${low}`, label: clean };
  }
  if (watchCat.trim() && !selfNames.has(watchCat.trim().toLowerCase())) {
    const c = watchCat.trim();
    return { key: `topic:${c.toLowerCase()}`, label: c };
  }
  for (const tag of tagsIn(`${post.title} ${post.quote}`)) {
    if (!selfNames.has(tag.toLowerCase())) return { key: `topic:${tag.toLowerCase()}`, label: tag };
  }
  for (const token of hay.replace(/https?:\/\/\S+|@[\w.-]+/gi, " ").split(/[^\p{L}\p{N}_]+/u)) {
    const tag = tags.get(token);
    if (tag && !selfNames.has(token)) return { key: `topic:${token}`, label: tag };
  }
  const rawHeading = (post.title || post.quote).split(/[：:|｜—–\-.\n]/)[0]?.trim() ?? "";
  const heading = rawHeading && !selfNames.has(rawHeading.toLowerCase()) ? rawHeading : post.pf.toUpperCase();
  const label = cleanSnippet(heading, 28);
  return { key: `topic:${label.toLowerCase()}`, label };
}

function reportedCounts(metrics: ReadonlyMap<string, number>) {
  const saves = metrics.get("save");
  const likes = metrics.get("like");
  const platformReplies = metrics.get("reply");
  return {
    ...(saves !== undefined ? { saves } : {}),
    ...(likes !== undefined ? { likes } : {}),
    ...(platformReplies !== undefined ? { platformReplies } : {}),
  };
}

function sourceKindOf(pf: string, hasPostSource: boolean): EchoAccountSourceKind {
  if (hasPostSource) return "post";
  if (pf === "substack" || pf === "web" || pf === "xyz") return "feed";
  return "public";
}

export function deriveEchoFollowup(
  watchReports: ReadonlyMap<string, EchoWatchView>,
  eventReports: ReadonlyMap<string, EchoEventReport>,
  unassignedCityAccounts: readonly EchoCreatorHandle[] = [],
  unlinkedMentions: readonly EchoMentionView[] = [],
): {
  readonly accounts: readonly EchoAccountSummary[];
  readonly contents: readonly EchoContentItem[];
  readonly topics: readonly EchoTopicSummary[];
  readonly sentiment: EchoSentimentSummary;
} {
  interface AccountBucket {
    readonly key: string;
    readonly pf: string;
    readonly handle: string;
    url?: string;
    entityIds: string[];
    entityTitles: string[];
    oauthId?: string;
    hasPostSource: boolean;
    posts: EchoMentionView[];
    replies: EchoMentionView[];
  }
  const accountMap = new Map<string, AccountBucket>();
  const ensureAccount = (
    pf: string,
    handleRaw: string,
    ownerTitle: string,
    watchId?: string,
    url?: string,
    postSource = false,
    oauthId?: string,
  ): AccountBucket | undefined => {
    const cleanPf = normalizePlatformId(pf);
    const norm = normalizeHandle(handleRaw);
    if (!cleanPf || !norm) return undefined;
    const key = `${cleanPf}:${norm}`;
    let cur = accountMap.get(key);
    if (!cur) {
      cur = {
        key,
        pf: cleanPf,
        handle: handleRaw.trim().replace(/^@/, ""),
        ...(url ? { url } : {}),
        entityIds: watchId ? [watchId] : [],
        entityTitles: watchId && ownerTitle ? [ownerTitle] : [],
        ...(oauthId ? { oauthId } : {}),
        hasPostSource: postSource,
        posts: [],
        replies: [],
      };
      accountMap.set(key, cur);
    } else {
      if (!cur.url && url) cur.url = url;
      if (!cur.oauthId && oauthId) cur.oauthId = oauthId;
      if (postSource) cur.hasPostSource = true;
      if (watchId && !cur.entityIds.includes(watchId)) {
        cur.entityIds.push(watchId);
        if (ownerTitle && !cur.entityTitles.includes(ownerTitle)) cur.entityTitles.push(ownerTitle);
      }
    }
    return cur;
  };

  for (const w of watchReports.values()) {
    if (w.kind === "creator") {
      for (const h of w.handles) {
        ensureAccount(h.pf, h.handle, w.title, w.id, h.url, h.sourceKind === "post", h.sourceKind === "post" ? h.id : undefined);
      }
    } else {
      for (const acc of w.accounts) {
        ensureAccount("x", acc, w.title, w.id, undefined, false);
      }
    }
  }
  for (const loose of unassignedCityAccounts) {
    ensureAccount(
      loose.pf,
      loose.handle,
      "",
      undefined,
      loose.url,
      loose.sourceKind === "post",
      loose.sourceKind === "post" ? loose.id : undefined,
    );
  }

  interface RawContentEntry {
    readonly watchId: string;
    readonly entityIds: readonly string[];
    readonly ownerTitle: string;
    readonly accountHandle: string;
    readonly accountKey: string;
    readonly cat: string;
    readonly terms: readonly string[];
    readonly tags: ReadonlyMap<string, string>;
    readonly selfNames: ReadonlySet<string>;
    readonly explicitViewpoints: readonly EchoViewpoint[];
    readonly post: EchoMentionView;
    readonly replies: EchoMentionView[];
  }
  const seenContentUrls = new Set<string>();
  const rawContents: RawContentEntry[] = [];
  const allExternalMentions: EchoMentionView[] = [];
  const seenExternalUrls = new Set<string>();

  for (const w of watchReports.values()) {
    const ownPosts = w.confirmed.filter((m) => m.role === "own");
    const tags = recurringTags(ownPosts);
    const selfHandles = new Set<string>(
      w.kind === "creator"
        ? w.handles.map((h) => normalizeHandle(h.handle)).filter(Boolean)
        : w.accounts.map((a) => normalizeHandle(a)).filter(Boolean),
    );
    const bound = w.kind === "creator" ? w.handles : [];
    const selfNames = new Set<string>([w.title.trim().toLowerCase(), ...selfHandles]);
    const extPosts = w.confirmed.filter(
      (m) =>
        m.role !== "own" &&
        !(w.kind === "creator"
          ? bound.some((h) => identityKeyOf(h.pf, h.handle) === identityKeyOf(m.pf, m.author))
          : selfHandles.has(normalizeHandle(m.author))),
    );
    const cat = w.kind === "event" ? w.cat : "";
    const explicitVps = w.kind === "event" ? w.viewpoints : [];

    for (const ext of extPosts) {
      if (!seenExternalUrls.has(ext.url)) {
        seenExternalUrls.add(ext.url);
        allExternalMentions.push(ext);
      }
    }
    for (const own of ownPosts) {
      if (seenContentUrls.has(own.url)) continue;
      const urlHandle = own.pf === "ins" ? "" : inferHandleFromUrl(own.url);
      const authorHandle = (own.coauthor || own.author).trim().replace(/^@/, "");
      const matchedBound =
        w.kind === "creator"
          ? w.handles.find(
              (h) =>
                normalizePlatformId(h.pf) === normalizePlatformId(own.pf) &&
                (normalizeHandle(h.handle) === normalizeHandle(urlHandle ?? "") ||
                  normalizeHandle(h.handle) === normalizeHandle(authorHandle)),
            )?.handle
          : undefined;
      if (w.kind === "creator" && own.post?.credited && !matchedBound) continue;
      seenContentUrls.add(own.url);
      const samePlatform = bound.filter((h) => normalizePlatformId(h.pf) === normalizePlatformId(own.pf));
      const handleLabel =
        matchedBound ||
        (urlHandle && urlHandle.toLowerCase() !== "i" ? urlHandle : "") ||
        authorHandle ||
        (w.kind === "creator" ? (samePlatform.length === 1 ? (samePlatform[0]?.handle ?? "") : "") : w.title);
      const effectiveReplies = extPosts.filter(
        (e) => e.replyTo === own.key || (w.kind === "event" && Boolean(own.url && `${e.title} ${e.quote} ${e.url}`.includes(own.url))),
      );
      const bucket = ensureAccount(own.pf, handleLabel, w.title, w.id, undefined, own.via === "post");
      if (bucket) {
        if (own.via === "post") bucket.hasPostSource = true;
        bucket.posts.push(own);
        for (const r of effectiveReplies) bucket.replies.push(r);
      }
      const resolvedHandle = bucket?.handle ?? handleLabel.trim().replace(/^@/, "");
      const resolvedAccKey = bucket?.key ?? `${normalizePlatformId(own.pf)}:${normalizeHandle(resolvedHandle)}`;
      rawContents.push({
        watchId: bucket?.entityIds[0] ?? w.id,
        entityIds: bucket ? [...bucket.entityIds] : [w.id],
        ownerTitle: bucket?.entityTitles.length ? bucket.entityTitles.join(" · ") : w.title,
        accountHandle: resolvedHandle,
        accountKey: resolvedAccKey,
        cat,
        terms: w.terms,
        tags,
        selfNames,
        explicitViewpoints: explicitVps,
        post: own,
        replies: effectiveReplies,
      });
    }
  }

  if (unlinkedMentions.length > 0) {
    const confirmedUnlinked = unlinkedMentions.filter((m) => m.verdict === "y");
    const ownUnlinked = confirmedUnlinked.filter((m) => m.role === "own");
    const extUnlinked = confirmedUnlinked.filter((m) => m.role !== "own");
    const tags = recurringTags(ownUnlinked);
    for (const ext of extUnlinked) {
      if (!seenExternalUrls.has(ext.url)) {
        seenExternalUrls.add(ext.url);
        allExternalMentions.push(ext);
      }
    }
    for (const own of ownUnlinked) {
      if (seenContentUrls.has(own.url)) continue;
      const urlHandle = own.pf === "ins" ? "" : inferHandleFromUrl(own.url);
      const authorHandle = (own.coauthor || own.author).trim().replace(/^@/, "");
      const handleLabel = (urlHandle && urlHandle.toLowerCase() !== "i" ? urlHandle : "") || authorHandle;
      if (!handleLabel) continue;
      const key = `${normalizePlatformId(own.pf)}:${normalizeHandle(handleLabel)}`;
      const bucket = accountMap.get(key);
      if (!bucket) continue;
      seenContentUrls.add(own.url);
      const effectiveReplies = extUnlinked.filter((e) => e.replyTo === own.key);
      if (own.via === "post") bucket.hasPostSource = true;
      bucket.posts.push(own);
      for (const r of effectiveReplies) bucket.replies.push(r);
      rawContents.push({
        watchId: bucket.entityIds[0] ?? UNLINKED_ACCOUNT_TARGET,
        entityIds: [...bucket.entityIds],
        ownerTitle: bucket.entityTitles.join(" · "),
        accountHandle: bucket.handle,
        accountKey: bucket.key,
        cat: "",
        terms: [],
        tags,
        selfNames: new Set([normalizeHandle(bucket.handle)]),
        explicitViewpoints: [],
        post: own,
        replies: effectiveReplies,
      });
    }
  }

  for (const rep of eventReports.values()) {
    if (watchReports.has(rep.event.id)) continue;
    for (const ext of rep.confirmed.filter((m) => m.role !== "own")) {
      if (!seenExternalUrls.has(ext.url)) {
        seenExternalUrls.add(ext.url);
        allExternalMentions.push(ext);
      }
    }
  }

  const accountBaselineMap = new Map<string, number>();
  const accounts: EchoAccountSummary[] = [];
  for (const b of accountMap.values()) {
    const postScores = b.posts.map((p) => p.eng + Math.round((p.views ?? 0) * 0.02));
    const med = medianOf(postScores);
    accountBaselineMap.set(b.key, med);
    const metricTotals = new Map<string, number>();
    let views: number | undefined;
    let viewsFloor = false;
    let eng = 0;
    let latestAt: number | undefined;
    for (const p of b.posts) {
      if (p.views !== undefined) views = (views ?? 0) + p.views;
      if (p.floor && (p.views ?? 0) > 0) viewsFloor = true;
      eng += p.eng;
      if (p.at !== undefined && (latestAt === undefined || p.at > latestAt)) latestAt = p.at;
      for (const [mk, mv] of p.n) metricTotals.set(mk, (metricTotals.get(mk) ?? 0) + mv);
    }
    const topPostScore = postScores.length > 0 ? Math.max(...postScores) : 0;
    const baselineMultiple = b.posts.length >= 2 ? roundMultiple(topPostScore, med) : null;
    const dedupReplies = [...new Map(b.replies.map((r) => [r.key, r])).values()];
    const { voices: voicedAccountReplies } = deduplicateVoices(dedupReplies);
    const topMetrics = [...metricTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2);
    accounts.push({
      key: b.key,
      pf: b.pf,
      handle: b.handle,
      ...(b.url ? { url: b.url } : {}),
      ownerTitle: b.entityTitles.join(" · "),
      ...(b.entityIds[0] ? { watchId: b.entityIds[0] } : {}),
      entityIds: [...b.entityIds],
      entityTitles: [...b.entityTitles],
      ...(b.oauthId ? { oauthId: b.oauthId } : {}),
      removable: !b.hasPostSource,
      profileKind: "org",
      sourceKind: sourceKindOf(b.pf, b.hasPostSource),
      postCount: b.posts.length,
      ...(views !== undefined ? { views } : {}),
      viewsFloor,
      ...reportedCounts(metricTotals),
      eng,
      topMetrics,
      replyCount: voicedAccountReplies.length,
      ...(latestAt !== undefined ? { latestAt } : {}),
      baselineMultiple,
      sentiment: sentimentSummaryOf(voicedAccountReplies),
    });
  }
  accounts.sort((a, b) => b.eng - a.eng || (b.views ?? -1) - (a.views ?? -1) || b.postCount - a.postCount || a.key.localeCompare(b.key));

  const contents: EchoContentItem[] = rawContents.map((entry) => {
    const { post, replies, watchId, entityIds, ownerTitle, accountHandle, accountKey, cat, terms, selfNames, explicitViewpoints } = entry;
    const accMed = accountBaselineMap.get(accountKey) ?? 0;
    const score = post.eng + Math.round((post.views ?? 0) * 0.02);
    const baselineMultiple = roundMultiple(score, accMed);
    const { key: topicKey, label: topicLabel } = topicKeyAndLabelOf(post, entry.tags, cat, terms, selfNames);
    const snaps: readonly EchoSnapPoint[] =
      post.snaps && post.snaps.length > 0
        ? post.snaps
        : post.at !== undefined
          ? [{ at: post.at, eng: post.eng, ...(post.views !== undefined ? { views: post.views, viewAt: null } : {}) }]
          : [];
    const liveSummary = liveSummaryOf(replies, explicitViewpoints);
    const sentiment = liveSummary.sentiment;
    const topVp = liveSummary.viewpoints.find((v) => v.sentiment === "negative") ?? liveSummary.viewpoints[0];
    return {
      key: post.key,
      watchId,
      entityIds,
      ownerTitle,
      ...(accountHandle ? { accountKey } : {}),
      pf: post.pf,
      account: accountHandle,
      ...(post.coauthor ? { originalAuthor: post.author } : {}),
      title: post.title || post.quote || post.url,
      url: post.url,
      ...(post.at !== undefined ? { at: post.at } : {}),
      ...(post.inferredAt ? { inferredAt: true } : {}),
      topicKey,
      topicLabel,
      ...(post.views !== undefined ? { views: post.views } : {}),
      viewsFloor: post.floor,
      ...reportedCounts(new Map(post.n)),
      eng: post.eng,
      deltaEng: post.deltaEng,
      snapCount: Math.max(post.snapCount, snaps.length),
      snaps,
      baselineMultiple,
      replyCount: replies.length,
      replyEng: replies.reduce((s, r) => s + r.eng, 0),
      replyAuthors: liveSummary.totalAuthors,
      skippedCount: liveSummary.skippedCount ?? 0,
      lowSample: Boolean(liveSummary.lowSample),
      ...(topVp ? { focusLabel: topVp.title } : {}),
      sentiment,
      liveSummary,
      replies,
    };
  });
  contents.sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || b.eng - a.eng);

  interface TopicAcc {
    readonly key: string;
    label: string;
    contentKeys: string[];
    ownViews: number;
    ownEng: number;
    multiples: number[];
    mentionsMap: Map<string, EchoMentionView>;
    explicitViewpoints: EchoViewpoint[];
  }
  const topicMap = new Map<string, TopicAcc>();
  const ensureTopic = (key: string, label: string): TopicAcc => {
    let cur = topicMap.get(key);
    if (!cur) {
      cur = { key, label, contentKeys: [], ownViews: 0, ownEng: 0, multiples: [], mentionsMap: new Map(), explicitViewpoints: [] };
      topicMap.set(key, cur);
    }
    return cur;
  };
  for (const c of contents) {
    const t = ensureTopic(c.topicKey, c.topicLabel);
    t.contentKeys.push(c.key);
    t.ownViews += c.views ?? 0;
    t.ownEng += c.eng;
    if (c.baselineMultiple !== null) t.multiples.push(c.baselineMultiple);
    for (const r of c.replies) t.mentionsMap.set(r.key, r);
  }
  const attributed = new Set(contents.flatMap((c) => c.replies.map((r) => r.key)));
  for (const w of watchReports.values()) {
    const extOnly = w.confirmed.filter((m) => m.role !== "own" && !attributed.has(m.key));
    if (extOnly.length === 0) continue;
    const selfNameLower = w.title.trim().toLowerCase();
    const nonSelfTerm = w.terms.map((t) => t.trim()).find((t) => t.length >= 2 && t.toLowerCase() !== selfNameLower);
    const fallbackLabel = w.kind === "event" ? w.cat || nonSelfTerm || "Community Discussion" : "Community Discussion";
    const label = cleanSnippet(fallbackLabel, 28);
    const bucket = ensureTopic(w.kind === "creator" ? `topic:discussion:${w.id}` : `topic:${label.toLowerCase()}`, label);
    for (const m of extOnly) bucket.mentionsMap.set(m.key, m);
    if (w.kind === "event" && w.viewpoints.length > 0 && bucket.explicitViewpoints.length === 0) {
      bucket.explicitViewpoints.push(...w.viewpoints);
    }
  }
  const topics: EchoTopicSummary[] = [...topicMap.values()]
    .map((tp) => {
      const mentions = [...tp.mentionsMap.values()].sort((a, b) => b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0));
      const extEng = mentions.reduce((s, m) => s + m.eng, 0);
      const extViews = mentions.reduce((s, m) => s + (m.views ?? 0), 0);
      const avgMult =
        tp.multiples.length > 0 ? Math.round((tp.multiples.reduce((s, v) => s + v, 0) / tp.multiples.length) * 10) / 10 : null;
      return {
        key: tp.key,
        title: tp.label,
        ownPostCount: tp.contentKeys.length,
        externalCount: mentions.length,
        views: tp.ownViews + extViews,
        eng: tp.ownEng + extEng,
        baselineMultiple: avgMult,
        sentiment: sentimentSummaryOf(mentions),
        liveSummary: liveSummaryOf(mentions, tp.explicitViewpoints),
        contentKeys: tp.contentKeys,
        mentions,
      };
    })
    .sort((a, b) => b.externalCount + b.ownPostCount - (a.externalCount + a.ownPostCount) || b.eng - a.eng);

  const { voices: allExternalVoices } = deduplicateVoices(allExternalMentions);
  return { accounts, contents, topics, sentiment: sentimentSummaryOf(allExternalVoices) };
}

export function discoverUntrackedPostAccounts(
  receipts: readonly { readonly platform: string; readonly url: string; readonly handle?: string }[],
  trackedAccounts: readonly EchoAccountSummary[],
  unassignedCityAccounts: readonly EchoCreatorHandle[] = [],
): EchoCreatorHandle[] {
  const trackedKeys = new Set(trackedAccounts.map((a) => a.key));
  const seen = new Set<string>();
  const out: EchoCreatorHandle[] = [];
  for (const u of unassignedCityAccounts) {
    const key = identityKeyOf(u.pf, u.handle);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(u);
  }
  for (const r of receipts) {
    const pf = normalizePlatformId(r.platform);
    const handle = (r.handle?.trim().replace(/^@/, "") || inferHandleFromUrl(r.url)).trim();
    if (!pf || !handle) continue;
    const key = identityKeyOf(pf, handle);
    if (trackedKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ pf, handle, ...(r.url ? { url: r.url } : {}) });
  }
  return out;
}
