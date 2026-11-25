// Wall-clock date helpers, platform labels, channel metadata, and provider
// configuration catalog for `@pol-market/echo`'s interface plugin.

import type { EchoChannelId, EchoProviderId } from "@pol/contract/svc/echo";
import { fmt } from "@pol/ui/helpers";
import type { EchoEvent } from "../../model.ts";

const HOUR = 3_600_000;

export interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
}

const zones = new Map<string, Intl.DateTimeFormat>();
const zoned = (tz: string | undefined): Intl.DateTimeFormat => {
  const key = tz ?? "";
  let f = zones.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    zones.set(key, f);
  }
  return f;
};

export function wall(ts: number, tz: string | undefined): Wall {
  const p = Object.fromEntries(
    zoned(tz)
      .formatToParts(ts)
      .map((x) => [x.type, x.value]),
  );
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute) };
}

export const mdLabel = (w: Wall): string => fmt.dateTime(Date.UTC(w.y, w.mo - 1, w.d), { month: "short", day: "numeric", timeZone: "UTC" });

export const ymdLabel = (ts: number, tz?: string): string => {
  const w = wall(ts, tz);
  return `${w.y}-${String(w.mo).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
};

export const endOf = (e: EchoEvent): number => e.end ?? e.start + 3 * HOUR;
export const over = (e: EchoEvent, now = Date.now()): boolean => now > endOf(e);

export const hueOf = (e: EchoEvent): number => {
  let h = 2166136261;
  for (let i = 0; i < e.id.length; i++) {
    h ^= e.id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % 360;
};

export function dayOf(at: number, e: EchoEvent): number {
  const a = wall(at, e.tz);
  const b = wall(e.start, e.tz);
  return Math.round((Date.UTC(a.y, a.mo - 1, a.d) - Date.UTC(b.y, b.mo - 1, b.d)) / 86_400_000);
}

export function defaultTermsOf(event: EchoEvent, allEvents: readonly EchoEvent[]): string[] {
  const t = event.title.trim();
  if (!t) return [];
  const others = allEvents.filter((x) => x.id !== event.id).map((x) => x.title);
  const parts = t
    .split(/[：:｜|—–-]/)
    .map((x) => x.trim())
    .filter((x) => [...x].length >= 3 && x !== t);
  return [...new Set([t, ...parts.filter((x) => !others.some((o) => o.includes(x)))])].slice(0, 6);
}

export const PLATFORM_NAMES: Readonly<Record<string, string>> = {
  bsky: "Bluesky",
  hn: "Hacker News",
  github: "GitHub",
  mastodon: "Mastodon",
  reddit: "Reddit",
  farcaster: "Farcaster",
  x: "X / Twitter",
  youtube: "YouTube",
  xhs: "小红书",
  wx: "微信公众号",
  weibo: "微博",
  bili: "哔哩哔哩",
  douyin: "抖音",
  zhihu: "知乎",
  sogou: "搜狗微信/知乎",
  bocha: "博查网页",
  brave: "Brave 网页",
  tavily: "Tavily 网页",
  exa: "Exa 网页",
  ins: "Instagram",
  web: "网页文章",
};

export const METRIC_NAMES: Readonly<Record<string, string>> = {
  like: "赞",
  repost: "转",
  reply: "评",
  quote: "引",
  save: "藏",
  coin: "币",
  danmaku: "弹幕",
  star: "星",
  fork: "派生",
};

export interface ProviderMeta {
  readonly id: EchoProviderId;
  readonly label: string;
  readonly covers: string;
  readonly envHint: string;
}

export const PROVIDER_CATALOG: readonly ProviderMeta[] = [
  { id: "twitterapi", label: "TwitterAPI.io", covers: "X 高级时间窗检索与推文快照（首选）", envHint: "TWITTERAPI_KEY" },
  { id: "socialdata", label: "SocialData.tools", covers: "X 检索与推文互动备用源", envHint: "SOCIALDATA_API_KEY" },
  { id: "neynar", label: "Neynar", covers: "Farcaster 频道与动态检索", envHint: "NEYNAR_API_KEY" },
  { id: "youtube", label: "YouTube Data API v3", covers: "YouTube 视频检索与播放互动", envHint: "YOUTUBE_API_KEY" },
  { id: "github", label: "GitHub Token", covers: "提高 GitHub 仓库与讨论检索配额", envHint: "GITHUB_TOKEN" },
  { id: "justoneapi", label: "JustOneAPI", covers: "小红书 / 公众号 / 微博 / B站 / 抖音 / 知乎", envHint: "JUSTONEAPI_KEY" },
  { id: "tikhub", label: "TikHub", covers: "中文社媒与 X 多平台备用聚合", envHint: "TIKHUB_API_KEY" },
  { id: "zhipu", label: "智谱开放平台", covers: "搜狗微信与知乎时间窗检索（search_pro_sogou）", envHint: "ZHIPU_API_KEY" },
  { id: "bocha", label: "博查 Bocha", covers: "中文博客、播客与网页精确时间窗搜索", envHint: "BOCHA_API_KEY" },
  { id: "brave", label: "Brave Search", covers: "国际独立博客与新闻时间窗搜索", envHint: "BRAVE_API_KEY" },
  { id: "tavily", label: "Tavily", covers: "国际网页全文片段时间窗搜索", envHint: "TAVILY_API_KEY" },
  { id: "exa", label: "Exa", covers: "长文、技术博客与 Substack 语义搜索", envHint: "EXA_API_KEY" },
  { id: "ai", label: "AI 核验钥匙", covers: "待定候选批量原文引证核验（可复用城邦 AI 钥匙）", envHint: "DEEPSEEK_API_KEY" },
];

export const CHANNEL_GROUP_LABELS: Readonly<Record<"open" | "global" | "cn" | "web", string>> = {
  open: "开放免钥渠道",
  global: "国际与 Web3 渠道",
  cn: "中文社媒渠道",
  web: "时间窗网页搜索",
};

export const ALL_CHANNEL_IDS: readonly EchoChannelId[] = [
  "bsky",
  "hn",
  "github",
  "mastodon",
  "reddit",
  "farcaster",
  "x",
  "youtube",
  "xhs",
  "wx",
  "weibo",
  "bili",
  "douyin",
  "zhihu",
  "sogou",
  "bocha",
  "brave",
  "tavily",
  "exa",
];
