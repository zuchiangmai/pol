import type { EchoChannelId, EchoProviderId } from "@pol/contract/svc/echo";
import { domain } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { headlinePartsOf } from "../../metrics.ts";
import type { EchoCityRipples, EchoEvent, EchoOutwardSummary, EchoTurnout } from "../../model.ts";

const tEcho = domain("echo");
type EchoSay = (key: string, params?: Record<string, unknown>) => string;

interface Wall {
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

export const hueOf = (e: EchoEvent): number => {
  let h = 2166136261;
  for (let i = 0; i < e.id.length; i++) {
    h ^= e.id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % 360;
};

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

const PLATFORM_NAMES: Readonly<Record<string, string>> = {
  bsky: "Bluesky",
  hn: "Hacker News",
  github: "GitHub",
  mastodon: "Mastodon",
  reddit: "Reddit",
  farcaster: "Farcaster",
  x: "X / Twitter",
  youtube: "YouTube",
  xhs: "Xiaohongshu",
  wx: "WeChat Official Accounts",
  weibo: "Weibo",
  bili: "Bilibili",
  douyin: "Douyin",
  zhihu: "Zhihu",
  xyz: "Xiaoyuzhou",
  substack: "Substack",
  sogou: "Sogou WeChat / Zhihu",
  bocha: "Bocha Web",
  brave: "Brave Web",
  tavily: "Tavily Web",
  exa: "Exa Web",
  ins: "Instagram",
  web: "Web Article",
};

const METRIC_NAMES: Readonly<Record<string, string>> = {
  like: "Likes",
  repost: "Reposts",
  reply: "Replies",
  quote: "Quotes",
  save: "Bookmarks",
  coin: "Coins",
  danmaku: "Danmaku",
  star: "Stars",
  fork: "Forks",
};

interface ProviderMeta {
  readonly id: EchoProviderId;
  readonly label: string;
  readonly covers: string;
  readonly envHint: string;
}

export const PROVIDER_CATALOG: readonly ProviderMeta[] = [
  { id: "twitterapi", label: "TwitterAPI.io", covers: "X search by date range and post snapshots (preferred)", envHint: "TWITTERAPI_KEY" },
  { id: "socialdata", label: "SocialData.tools", covers: "Backup source for X search and engagement", envHint: "SOCIALDATA_API_KEY" },
  { id: "neynar", label: "Neynar", covers: "Farcaster channel and cast search", envHint: "NEYNAR_API_KEY" },
  { id: "youtube", label: "YouTube Data API v3", covers: "YouTube video search and view counts", envHint: "YOUTUBE_API_KEY" },
  { id: "github", label: "GitHub Token", covers: "Higher limits for GitHub repo and discussion search", envHint: "GITHUB_TOKEN" },
  { id: "justoneapi", label: "JustOneAPI", covers: "Xiaohongshu, WeChat, Weibo, Bilibili, Douyin and Zhihu", envHint: "JUSTONEAPI_KEY" },
  { id: "tikhub", label: "TikHub", covers: "Backup for Chinese social media and X across platforms", envHint: "TIKHUB_API_KEY" },
  {
    id: "zhipu",
    label: "Zhipu Open Platform",
    covers: "Sogou search of WeChat and Zhihu by date range (search_pro_sogou)",
    envHint: "ZHIPU_API_KEY",
  },
  { id: "bocha", label: "Bocha", covers: "Search Chinese blogs, podcasts and web by exact date range", envHint: "BOCHA_API_KEY" },
  { id: "brave", label: "Brave Search", covers: "Search international independent blogs and news by date range", envHint: "BRAVE_API_KEY" },
  { id: "tavily", label: "Tavily", covers: "Search international web text by date range", envHint: "TAVILY_API_KEY" },
  { id: "exa", label: "Exa", covers: "Search long-form posts, tech blogs and Substack by meaning", envHint: "EXA_API_KEY" },
  {
    id: "ai",
    label: "AI Verification Key",
    covers: "Check quotes in uncertain items against the source (can use this city’s AI key)",
    envHint: "DEEPSEEK_API_KEY",
  },
];

export const CHANNEL_GROUP_LABELS: Readonly<Record<"open" | "global" | "cn" | "web", string>> = {
  open: "Free channels, no key",
  global: "International and Web3 channels",
  cn: "Chinese social media channels",
  web: "Web search by date range",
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

/** Localized display label for an Echo social or search platform id. */
export function platformName(pf: string, t: EchoSay = tEcho): string {
  const raw = PLATFORM_NAMES[pf];
  return raw ? t(raw) : pf;
}

/** Localized display label for an Echo engagement metric key. */
export function metricName(key: string, t: EchoSay = tEcho): string {
  const raw = METRIC_NAMES[key];
  return raw ? t(raw) : key;
}

/** Localized watch card subtitle for object-layer summary patterns. */
export function watchSubLabel(sub: string, t: EchoSay = tEcho): string {
  if (sub === "事件追踪") return t("Event Watch");
  if (sub === "本城活动") return t("City Event");
  const m = /^(\d+) 原发 · (\d+) 回声$/.exec(sub);
  if (m) return t("{own} original · {ext} echoes", { own: Number(m[1]), ext: Number(m[2]) });
  return sub;
}

/** Localized watch report headline for object-layer summary patterns. */
export function watchHeadlineLabel(headline: string, t: EchoSay = tEcho): string {
  if (headline === "已建立事件追踪单，可在下方单子内直接贴入链接或发起多渠道扫描。") {
    return t("Event watch created. Paste links below or run a multi-channel scan.");
  }
  const m = /^已收录 (\d+) 篇帖子，覆盖 (\d+) 个平台、(\d+) 派不同观点。$/.exec(headline);
  if (m) {
    return t(
      "Collected {posts, plural, one {# post} other {# posts}} across {platforms, plural, one {# platform} other {# platforms}} and {views, plural, one {# viewpoint} other {# viewpoints}}.",
      {
        posts: Number(m[1]),
        platforms: Number(m[2]),
        views: Number(m[3]),
      },
    );
  }
  return headline;
}

/** Localized factual one-sentence headline for a city event Echo report. */
export function eventHeadlineText(
  started: boolean,
  turnout: EchoTurnout,
  city: EchoCityRipples,
  outward: EchoOutwardSummary,
  t: EchoSay = tEcho,
): string {
  const p = headlinePartsOf(started, turnout, city, outward);
  if (!p.started) {
    return p.mentions > 0
      ? t("Event has not started yet: {registered} registered, {mentions} early mentions.", {
          registered: p.registered,
          mentions: p.mentions,
        })
      : t("Event has not started yet: {registered} registered.", { registered: p.registered });
  }

  const turnoutText =
    p.came > 0
      ? p.ratePct !== null
        ? t("{came} checked in ({rate}% check-in rate)", { came: p.came, rate: p.ratePct })
        : t("{came} checked in", { came: p.came })
      : p.registered > 0
        ? t("{registered} registered", { registered: p.registered })
        : t("No check-ins yet");

  const cityBits: string[] = [];
  if (p.liveQuestions > 0) cityBits.push(t("{n} live questions", { n: p.liveQuestions }));
  if (p.tapeTakes > 0) cityBits.push(t("{n} recordings", { n: p.tapeTakes }));
  if (p.archiveMaterials > 0) cityBits.push(t("{n} archive items", { n: p.archiveMaterials }));
  if (p.gardenEssays > 0) cityBits.push(t("{n} Garden essays", { n: p.gardenEssays }));
  const cityText = cityBits.length > 0 ? t("In-city artifacts: {items}", { items: cityBits.join(t(", ")) }) : t("No in-city artifacts yet");

  const outwardText =
    p.mentions > 0
      ? p.peakDay !== null
        ? t("{mentions} external mentions from {authors} authors (peaked on day +{peak})", {
            mentions: p.mentions,
            authors: p.authors,
            peak: p.peakDay,
          })
        : t("{mentions} external mentions from {authors} authors", { mentions: p.mentions, authors: p.authors })
      : p.ownMentions > 0
        ? t("{n} official posts", { n: p.ownMentions })
        : t("Add external links anytime");

  return t("{turnout}; {city}; {outward}.", {
    turnout: turnoutText,
    city: cityText,
    outward: outwardText,
  });
}

/** Localized creator role label when falling back to the default role. */
export function creatorRoleText(roleLabel: string, t: EchoSay = tEcho): string {
  return roleLabel === "创作者" ? t("Creator") : roleLabel;
}

const SPIKE_LABELS: ReadonlySet<string> = new Set(["现场录音", "档案收录", "档案文件", "档案讨论", "花园长文", "发布台分发"]);

/** Localized timeline spike driver label when falling back to a default city ripple kind. */
export function spikeLabelText(label: string, t: EchoSay = tEcho): string {
  return SPIKE_LABELS.has(label) ? t(label) : label;
}

/** Localized process step date badge when falling back to the generic stage label. */
export function stepDateText(date: string, t: EchoSay = tEcho): string {
  return date === "阶段" ? t("Stage") : date;
}

/** Localized process step title for deterministic fallback nodes. */
export function stepTitleText(title: string, t: EchoSay = tEcho): string {
  const m = /^(\d{2}\.\d{2}) 讨论节点$/.exec(title);
  return m ? t("{date} Discussion", { date: m[1] }) : title;
}

/** Localized process step description for deterministic fallback counts. */
export function stepDescText(desc: string, t: EchoSay = tEcho): string {
  const m1 = /^(\d{2}\.\d{2}) 共收录 (\d+) 篇讨论$/.exec(desc);
  if (m1)
    return t("{n, plural, one {# mention} other {# mentions}} collected on {date}", {
      $ctx: "step summary, total",
      date: m1[1],
      n: Number(m1[2]),
    });
  const m2 = /^(\d{2}\.\d{2}) 收录 (\d+) 篇讨论$/.exec(desc);
  if (m2) return t("{n, plural, one {# mention} other {# mentions}} collected on {date}", { date: m2[1], n: Number(m2[2]) });
  return desc;
}

const DEFAULT_VIEWPOINT_STRINGS: ReadonlySet<string> = new Set([
  "现场共鸣与正向支持",
  "现场共鸣与支持观点",
  "跨圈层延伸与深度阐释",
  "延伸阐释与跨圈层复盘",
  "不同立场质疑与批评",
  "具体细节求证与实操追问",
  "认同核心议题与现场表达，分享一手体悟与收获。",
  "结合其他案例或自身经历做进一步拆解与长文复盘。",
  "结合其他社区实践或长文播客做进一步拆解。",
  "提出反面追问、边界反思或对现实落差的批评。",
  "围绕具体做法、材料经验或后续落地提出问题。",
  "围绕具体做法、材料经验或后续协作机制提出追问。",
]);

/** Localized viewpoint title or description when matching deterministic stance defaults. */
export function viewpointText(text: string, t: EchoSay = tEcho): string {
  return DEFAULT_VIEWPOINT_STRINGS.has(text) ? t(text) : text;
}
