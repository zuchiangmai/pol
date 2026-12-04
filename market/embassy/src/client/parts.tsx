import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import {
  type ClipboardEvent,
  createElement,
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EmbassyCity, EmbassyMotion, LogEntry, SocialPlatform } from "../model.ts";
import type { Names, T } from "./face.ts";
import type { Resident } from "./lib/people.ts";

function Contents({ children }: { readonly children: ReactNode }): ReactNode {
  return <span style={{ display: "contents" }}>{children}</span>;
}

const PATHS = {
  today: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
    </>
  ),
  gate: (
    <>
      <path d="M5 21V8a7 7 0 0 1 14 0v13" />
      <path d="M3 21h18M9 21v-6a3 3 0 0 1 6 0v6" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" />
      <circle cx="17" cy="9" r="2.5" />
      <path d="M16 14.2c2.4.2 4 1.8 4.5 4.8" />
    </>
  ),
  log: (
    <>
      <path d="M7 4h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7" />
      <path d="M7 4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2" />
      <path d="M9 9h7M9 13h7M9 17h4" />
    </>
  ),
  badge: (
    <>
      <rect x="5" y="4" width="14" height="17" rx="2.5" />
      <path d="M9.5 4V2.8h5V4" />
      <circle cx="12" cy="11" r="2.6" />
      <path d="M8.3 17.5c.7-1.7 2.1-2.6 3.7-2.6s3 .9 3.7 2.6" />
    </>
  ),
  flag: (
    <>
      <path d="M5 21V4" />
      <path d="M5 4h11l-2 4 2 4H5" />
    </>
  ),
  motion: (
    <>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M14 3v5h5M9 13h7M9 17h5" />
    </>
  ),
  charter: (
    <>
      <rect x="6" y="2.5" width="12" height="19" rx="2" />
      <path d="M9 7h6M9 11h6M9 15h4" />
    </>
  ),
  down: (
    <>
      <path d="m6 9 6 6 6-6" />
    </>
  ),
  right: (
    <>
      <path d="m9 6 6 6-6 6" />
    </>
  ),
  arrow: (
    <>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.2-4.2" />
    </>
  ),
  scan: (
    <>
      <path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14M5 12h14" />
    </>
  ),
  check: (
    <>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </>
  ),
  x: (
    <>
      <path d="M6 6l12 12M18 6 6 18" />
    </>
  ),
  seal: (
    <>
      <path d="M12 3 4.5 6v5.5c0 4.4 3.1 8 7.5 9.5 4.4-1.5 7.5-5.1 7.5-9.5V6L12 3Z" />
      <path d="m8.8 12 2.3 2.3 4.3-4.6" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3 4.5 6v5.5c0 4.4 3.1 8 7.5 9.5 4.4-1.5 7.5-5.1 7.5-9.5V6L12 3Z" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </>
  ),
  visa: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <circle cx="12" cy="10" r="3" />
      <path d="M8 17h8" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.5 2.4 3.6 5.2 3.6 8.5s-1.1 6.1-3.6 8.5c-2.5-2.4-3.6-5.2-3.6-8.5s1.1-6.1 3.6-8.5Z" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="m11 12 8-8M16 7l2 2M14 9l2 2" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
    </>
  ),
  app: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="4" />
      <path d="M9 12h6" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h8M16 17h4" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="14" cy="17" r="2" />
    </>
  ),
} satisfies Readonly<Record<string, ReactElement>>;

export type IconName = keyof typeof PATHS;

export function Ico({ name, size = 20 }: { readonly name: IconName; readonly size?: number }): ReactNode {
  return (
    <Contents>
      <svg
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        style={{ flex: "none" }}
      >
        {PATHS[name]}
      </svg>
    </Contents>
  );
}

/** A person's sigil. */
export const Face = ({ id, size = 32 }: { readonly id: string; readonly size?: number }): ReactNode => (
  <Contents>
    <Sigil value={id} size={size} />
  </Contents>
);

const LOGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
export function CityMark({ c, size = 36 }: { readonly c: Pick<EmbassyCity, "id" | "logo">; readonly size?: number }): ReactNode {
  return (
    <Contents>
      {LOGO.test(c.logo) ? (
        <img className="sigil logo" src={c.logo} width={size} height={size} alt="" draggable={false} />
      ) : (
        <Sigil value={c.id} size={size} />
      )}
    </Contents>
  );
}

export function Head({
  title,
  sub,
  serif,
  children,
}: {
  readonly title: ReactNode;
  readonly sub?: ReactNode;
  readonly serif?: boolean;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <header className="em-head">
      <h2 className={serif ? "em-serif" : undefined}>{title}</h2>
      {sub ? <span className="em-sub">{sub}</span> : null}
      <span className="grow" />
      {children}
    </header>
  );
}

export function Card({
  title,
  right,
  children,
  className = "",
}: {
  readonly title?: ReactNode;
  readonly right?: ReactNode;
  readonly children?: ReactNode;
  readonly className?: string;
}): ReactNode {
  return (
    <section className={`em-card ${className}`}>
      {title ? (
        <h3>
          {title}
          <span className="grow" />
          {right}
        </h3>
      ) : null}
      {children}
    </section>
  );
}

export const ScanButton = ({ t, onClick }: { readonly t: T; readonly onClick: () => void }): ReactNode => (
  <button type="button" className="em-b ghost" onClick={onClick}>
    <Ico name="scan" size={18} />
    <span className="em-hide">{t("扫描申请码")}</span>
  </button>
);
export const InviteButton = ({ t, onClick }: { readonly t: T; readonly onClick: () => void }): ReactNode => (
  <button type="button" className="em-b primary" onClick={onClick}>
    <Ico name="plus" size={18} />
    {t("邀请")}
  </button>
);

export const toReview = (t: T): string => t("待审核", { $ctx: "Join application: waiting for coordinator review" });

export const when = (at: number | undefined): string => (at ? fmt.date(at) : "");
/** The start of a DID, in fours: what a person's account reads as. */
export const acct = (id: string): string => id.slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ");
const DAYMS = 864e5;
export const daysSince = (at: number, now = Date.now()): number => Math.max(0, Math.floor((now - at) / DAYMS));
export const sinceText = (t: T, at: number, now = Date.now()): string => {
  const n = daysSince(at, now);
  return n ? t("{n} 天", { n }) : t("今天");
};
export const daysLeft = (until: number, now = Date.now()): number => Math.max(1, Math.ceil((until - now) / DAYMS));

export function viaLine(t: T, names: Names, p: Pick<Resident, "via">): string {
  if (p.via.kind === "found") return "";
  if (p.via.kind === "link") return t("经 {who} 的邀请链接", { who: names.of(p.via.by) });
  return t("{who} 准入", { who: names.of(p.via.by) });
}
export const roles = (t: T, p: Pick<Resident, "role" | "curator" | "inviter">): string[] => [
  ...(p.role === "coord" ? [t("协调者")] : []),
  ...(p.curator ? [t("策展人")] : []),
  ...(p.inviter ? [t("邀请人")] : []),
];
export const RoleTags = ({ t, p }: { readonly t: T; readonly p: Resident }): ReactNode => (
  <>
    {roles(t, p).map((r) => (
      <i key={r} className="em-tag on">
        {r}
      </i>
    ))}
  </>
);
export const viaTag = (t: T, k: string): string =>
  k === "link"
    ? t("链接", { $ctx: "How a resident joined: through an invitation link" })
    : t("申请", { $ctx: "How a resident joined: admitted after applying" });

export const motionTitle = (t: T, names: Names, m: Pick<EmbassyMotion, "who" | "on">): string =>
  m.on
    ? t("任命 {who} 为协调者", { who: names.of(m.who) })
    : t("{who} 卸任协调者", { who: names.of(m.who), $ctx: "Motion title: have this coordinator step down" });

export function logText(t: T, names: Names, e: LogEntry): string {
  const who = names.of(e.who ?? "");
  switch (e.type) {
    case "polis/edit": {
      const name = e.fields?.includes("name");
      const about = e.fields?.includes("about");
      return name && !about ? t("修改城的名称") : about && !name ? t("修改城的简介") : t("修改城的名称和简介");
    }
    case "polis/logo":
      return e.on ? t("更换城的标志") : t("移除城的标志");
    case "polis/open":
      return e.open ? t("公开本城") : t("取消公开本城");
    case "polis/keys": {
      const what =
        {
          deepseek: "DeepSeek",
          soniox: "Soniox",
          openrouter: "OpenRouter",
          openai: "OpenAI",
          anthropic: "Anthropic",
          gemini: "Google Gemini",
          groq: "Groq",
          zhipu: "智谱 BigModel",
          elevenlabs: "ElevenLabs",
          brave: "Brave Search",
          tavily: "Tavily",
          exa: "Exa",
          bocha: "博查 Bocha",
          twitterapi: "TwitterAPI.io",
          socialdata: "SocialData",
          justoneapi: "JustOneAPI",
          tikhub: "TikHub",
          youtube: "YouTube Data",
          github: "GitHub Token",
          neynar: "Farcaster (Neynar)",
          x: "X",
          ins: "Instagram",
          fb: "Facebook",
          farcaster: "Farcaster",
        }[e.what ?? ""] ||
        (e.what ?? "");
      return e.on === false
        ? t("{what} 改用主机的密钥", {
            what,
            $ctx: "City log: the coordinator cleared the city's own key and now uses the one the host operator configured",
          })
        : t("更换 {what} 密钥", { what });
    }
    case "polis/invite":
      return t("创建邀请链接");
    case "polis/revoke":
      return t("撤回邀请链接");
    case "polis/admit":
      return e.via === "link" ? t("经邀请链接入城") : t("准入 {who}", { who });
    case "polis/join":
      return t("申请入城");
    case "pol/admit":
      return e.on
        ? t("改为申请后直接入城", {
            $ctx: "City log: the coordinator changed the join method to applying, where applicants become residents immediately",
          })
        : t("改为逐个审核入城申请", { $ctx: "City log: a coordinator switched joining to case-by-case review by coordinators" });
    case "polis/leave":
      return t("离开本城");
    case "polis/delist":
      if (!e.name) return e.on ? t("在本城下架一个应用") : t("在本城恢复上架一个应用");
      return e.on ? t("在本城下架「{name}」", { name: e.name }) : t("在本城恢复上架「{name}」", { name: e.name });
    case "polis/default":
      if (!e.name) return e.on ? t("将一个应用设为本城的默认安装") : t("取消一个应用的默认安装");
      return e.on ? t("将「{name}」设为本城的默认安装", { name: e.name }) : t("取消「{name}」的默认安装", { name: e.name });
    case "polis/coord":
      return e.approve
        ? e.on
          ? t("同意任命 {who} 为协调者", { who })
          : t("同意 {who} 卸任", { who, $ctx: "City log: the signer agreed that this coordinator step down" })
        : e.pending
          ? e.on
            ? t("提议任命 {who} 为协调者", { who })
            : t("提议 {who} 卸任", { who, $ctx: "City log: the signer proposed that this coordinator step down, still awaiting votes" })
          : e.on
            ? t("任命 {who} 为协调者", { who })
            : e.who === e.by
              ? t("卸任协调者", { $ctx: "City log: the signer stepped down as coordinator themselves (name shown first)" })
              : t("提议 {who} 卸任 · 已生效", {
                  who,
                  $ctx: "City log: the signer proposed that this coordinator step down, enough votes, now stepped down",
                });
    case "polis/curator":
      return e.on
        ? t("任命 {who} 为策展人", { who })
        : t("让 {who} 卸任策展人", { who, $ctx: "City log: the signing coordinator removed this person as curator" });
    case "polis/inviter":
      return e.on
        ? t("任命 {who} 为邀请人", { who })
        : t("让 {who} 卸任邀请人", { who, $ctx: "City log: the signing coordinator removed this person as inviter" });
    case "polis/review":
      return e.on ? t("通过「{title}」", { title: e.title || t("未命名") }) : t("驳回「{title}」", { title: e.title || t("未命名") });
    default:
      return e.type;
  }
}
export const KINDS = (t: T): readonly (readonly [string, string])[] => [
  ["", t("全部")],
  ["gate", t("入城", { $ctx: "City log category: applications and admission" })],
  ["invite", t("邀请")],
  ["coord", t("协调者")],
  ["events", t("活动", { $ctx: "City log category: curators, and approving or returning events" })],
  ["look", t("外观")],
  ["apps", t("应用", { $ctx: "City log category: this city's default installs and removals" })],
  ["server", t("服务与密钥", { $ctx: "Embassy section: AI, transcription services and their keys on this city's host" })],
];

/** Display titles of the five social platforms supported by city social publishing. */
export const SOCIAL_NAMES: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

/** Ordered list of social platforms shown in Embassy's account binding selector. */
export const SOCIAL_ORDER: readonly SocialPlatform[] = ["x", "ins", "fb", "bsky", "farcaster"];

/** The city's keyed services, by key kind: the provider's name, and what the key does for the city. */
export const KEYS = (t: T): Readonly<Record<string, readonly [string, string]>> => ({
  deepseek: [
    "DeepSeek",
    t("观点归纳、机翻补全、回声的判定", {
      $ctx: "City key: what the DeepSeek key does for this city (posters, minutes; Echo judging whether a post is about this event)",
    }),
  ],
  soniox: ["Soniox", t("转写", { $ctx: "City key: what the Soniox key does for this city, turning speech into text while recording" })],
  openrouter: [
    "OpenRouter",
    t("纪念章绘制、回声的网页搜索", {
      $ctx: "City key: what the OpenRouter key does for this city, drawing event badges; Echo uses it to search the web",
    }),
  ],
});
/**
 * The social platforms whose application credentials the city keeps (zumind 0179), by platform: the platform's name,
 * what the credentials do for the city, and each credential's name (svc-social `keys`) with how the platform's
 * console calls it. Bluesky needs none.
 */
export const APP_KEYS = (t: T): Readonly<Record<string, readonly [string, string, readonly (readonly [string, string])[]]>> => ({
  x: [
    "X",
    t("居民绑定 X 账号、发帖与排期", { $ctx: "City key: what the X developer app's Client ID and Client Secret do for this city" }),
    [
      ["clientId", "Client ID"],
      ["clientSecret", "Client Secret"],
    ],
  ],
  ins: [
    "Instagram",
    t("居民绑定 Instagram 账号、发布图文", { $ctx: "City key: what the Instagram app's ID and secret do for this city" }),
    [
      [
        "configId",
        t("统一登录配置编号 (Config ID)", {
          $ctx: "Instagram Unified Login configuration ID (Config ID), generated in the Meta developer console",
        }),
      ],
      ["appId", t("应用编号（留空复用 Facebook）", { $ctx: "Instagram App ID; if left empty, the Facebook App ID is reused" })],
      ["appSecret", t("应用密钥（留空复用 Facebook）", { $ctx: "Instagram App Secret; if left empty, the Facebook App Secret is reused" })],
    ],
  ],
  fb: [
    "Facebook",
    t("居民绑定 Facebook 公共主页、发布图文", { $ctx: "City key: what the Facebook app's ID and secret do for this city" }),
    [
      ["appId", t("应用编号", { $ctx: "Instagram App ID, found in the Meta developer console" })],
      ["appSecret", t("应用密钥", { $ctx: "Instagram App Secret, found in the Meta developer console" })],
    ],
  ],
  farcaster: [
    "Farcaster",
    t("居民绑定 Farcaster 账号、发帖", { $ctx: "City key: what the Neynar API key does for this city" }),
    [["apiKey", t("{name} 密钥", { name: "Neynar API" })]],
  ],
});
/**
 * The services a city's host may run (embassy.ts CITY_SERVICES, and the social row): each row's id, its name, what it
 * does for the city, and what stops when a coordinator turns it off (zumind 0182), said before they do.
 */
export const CITY_SVC = (t: T): readonly (readonly [string, string, string, string])[] => [
  [
    "ai",
    "AI",
    t("观点归纳、机翻补全、回声的判定", {
      $ctx: "City key: what the DeepSeek key does for this city (posters, minutes; Echo judging whether a post is about this event)",
    }),
    t("观点归纳、机翻补全和回声的判定将停止", { $ctx: "Notice before turning off the AI service: which features stop working" }),
  ],
  [
    "stt",
    t("语音转写"),
    t("转写", { $ctx: "City key: what the Soniox key does for this city, turning speech into text while recording" }),
    t("录音将不再转写为文字", { $ctx: "Notice before turning off the speech transcription service" }),
  ],
  [
    "zutalk",
    t("ZuTalk 实时字幕与额度"),
    t("签发实时字幕流密钥，执行社区转写、翻译与标题提炼"),
    t("居民在 ZuTalk 中将无法使用本城实时字幕与翻译额度"),
  ],
  [
    "art",
    t("纪念章绘制"),
    t("纪念章绘制、回声的网页搜索", {
      $ctx: "City key: what the OpenRouter key does for this city, drawing event badges; Echo uses it to search the web",
    }),
    t("活动将无法绘制纪念章，回声将不再搜索网页", { $ctx: "Notice before turning off the badge drawing service" }),
  ],
  ["echo", t("回声多渠道检索"), t("跨公开社区、搜索引擎与社交平台检索活动提及"), t("回声将无法发起城外多渠道检索与链接快照抓取")],
  [
    "link",
    t("链接预览"),
    t("读取外部网页标题、摘要和题图"),
    t("外部链接将不再显示标题、摘要和题图", { $ctx: "Notice before turning off the link preview service" }),
  ],
  [
    "shot",
    t("网页截图"),
    t("为个人网站和链接生成预览截图"),
    t("个人网站和链接将不再生成预览截图", { $ctx: "Notice before turning off the web screenshot service" }),
  ],
  [
    "geo",
    t("地点提示"),
    t("搜索活动地点与坐标"),
    t("填写活动地点时将不再提示地点与坐标", { $ctx: "Notice before turning off the place suggestion service" }),
  ],
  [
    "sola",
    "Social Layer",
    t("从 Social Layer 同步活动"),
    t("将不再从 Social Layer 同步活动", { $ctx: "Notice before turning off the Social Layer service" }),
  ],
  [
    "social",
    t("社交发布", { $ctx: "Host service name: residents post from this city to X, Instagram, Bluesky and Farcaster" }),
    t("居民绑定 X、Instagram、Bluesky、Farcaster 账号，发帖与排期", { $ctx: 'What the host service "Social posting" does for this city' }),
    t("居民将无法发帖或排期，已排期的帖子到时不会发出", {
      $ctx: "Notice before turning off social posting: scheduled posts that fall due while off are not sent and are marked failed when it is turned on again",
    }),
  ],
  ["live", t("现场匿名通行"), t("盲签签发本场活动通行证并匿名代转现场观点"), t("现场互动将无法签发匿名通行证")],
];
export const keyMark = (t: T, state: string): string =>
  ({
    ok: t("可用", { $ctx: "API key status: checked and working" }),
    low: t("余额较低", { $ctx: "API key status: working, but the account balance is below the alert threshold" }),
    empty: t("余额已用完", { $ctx: "API key status: account balance is used up, calls will be rejected" }),
    invalid: t("密钥无效", { $ctx: "API key status: key is wrong or has been revoked" }),
    unreachable: t("检测失败", { $ctx: "API key status: this time the provider could not be reached to check" }),
    unknown: t("未检测", { $ctx: "API key status: not checked yet" }),
  })[state] ?? "";
export function keyLine(t: T, city: string, kind: string, state: string): string {
  const name = ({ deepseek: "DeepSeek", soniox: "Soniox", openrouter: "OpenRouter" } as Readonly<Record<string, string>>)[kind] ?? kind;
  if (state === "empty")
    return t("{city}：{name} 余额已用完", {
      city,
      name,
      $note:
        "city is the city's name; name is the provider (DeepSeek, OpenRouter, …). Found before starting that this key's balance has run out, so nothing starts",
    });
  if (state === "invalid")
    return t("{city}：{name} API 密钥无效", { city, name, $note: "as above: the key is wrong or has been revoked, so nothing starts" });
  return "";
}

type Saved = Promise<boolean | string | undefined>;

const blank = (n: HTMLElement): boolean => /^\n*$/.test(n.textContent ?? "");

/**
 * A field edited in place (V0.2's Editable): a pause in typing, Enter (one line) or leaving it saves; what came back
 * shows for a moment. The text is set from `value` when it changes elsewhere and the field is not being typed in.
 * While it holds no text it says what goes there (`ph`, drawn by embassy.css from data-ph under data-empty).
 */
export function Editable({
  as: Tag = "span",
  value,
  onSave,
  ph = "",
  max = 0,
  multi = false,
  className,
  t,
}: {
  readonly as?: "span" | "p" | "h2";
  readonly value: string;
  readonly onSave: (v: string) => Saved;
  readonly ph?: string;
  readonly max?: number;
  readonly multi?: boolean;
  readonly className?: string;
  readonly t: T;
}): ReactNode {
  const ref = useRef<HTMLElement | null>(null);
  const m = useRef({
    saved: value,
    saving: false,
    again: false,
    timer: 0 as ReturnType<typeof setTimeout> | 0,
    flag: 0 as ReturnType<typeof setTimeout> | 0,
  });
  const save = useRef(onSave);
  save.current = onSave;
  const [empty, setEmpty] = useState(value === "");
  useLayoutEffect(() => {
    const n = ref.current;
    if (!n) return;
    n.textContent = m.current.saved;
    n.contentEditable = "plaintext-only";
    if (!n.isContentEditable) n.contentEditable = "true";
    n.spellcheck = false;
  }, []);
  useLayoutEffect(() => {
    const n = ref.current;
    if (n && document.activeElement !== n && m.current.saved !== value) {
      n.textContent = value;
      m.current.saved = value;
      setEmpty(value === "");
    }
  }, [value]);
  const text = (): string => (ref.current?.textContent ?? "").replace(/\u00a0/g, " ").trim();
  const flag = (said: string, bad: boolean): void => {
    const n = ref.current;
    if (!n) return;
    n.dataset.flag = said;
    n.classList.toggle("bad", bad);
    clearTimeout(m.current.flag);
    m.current.flag = setTimeout(() => {
      delete n.dataset.flag;
    }, 1400);
  };
  const commit = async (): Promise<void> => {
    clearTimeout(m.current.timer);
    const n = ref.current;
    if (!n?.isConnected) return;
    if (m.current.saving) {
      m.current.again = true;
      return;
    }
    const v = text();
    if (!v) {
      n.textContent = "";
      setEmpty(true);
    }
    if (v === m.current.saved) return;
    m.current.saving = true;
    let r: boolean | string | undefined;
    try {
      r = await save.current(v);
    } catch (e) {
      r = e instanceof Error ? e.message : false;
    } finally {
      m.current.saving = false;
    }
    const ok = r !== false && typeof r !== "string";
    if (ok) m.current.saved = v;
    flag(ok ? t("已保存") : typeof r === "string" ? r : t("保存失败"), !ok);
    if (m.current.again) {
      m.current.again = false;
      if (n.isConnected && text() !== v) void commit();
    }
  };
  const onInput = (e: FormEvent<HTMLElement>): void => {
    const n = e.currentTarget;
    if (max && (n.textContent ?? "").length > max) {
      n.textContent = (n.textContent ?? "").slice(0, max);
      const sel = getSelection();
      sel?.selectAllChildren(n);
      sel?.collapseToEnd();
    }
    setEmpty(blank(n));
    clearTimeout(m.current.timer);
    m.current.timer = setTimeout(() => void commit(), 700);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key === "Enter" && !multi) {
      e.preventDefault();
      e.currentTarget.blur();
    }
    e.stopPropagation();
  };
  const onPaste = (e: ClipboardEvent<HTMLElement>): void => {
    e.preventDefault();
    const got = e.clipboardData.getData("text/plain") || "";
    document.execCommand("insertText", false, multi ? got : got.replace(/\s*\n\s*/g, " "));
  };
  const onBlur = (_e: FocusEvent<HTMLElement>): void => void commit();
  const attrs = {
    className,
    "data-edit": "v",
    "data-ph": ph,
    ...(max ? { "data-max": max } : {}),
    ...(multi ? { "data-multi": "" } : {}),
    ...(empty ? { "data-empty": "" } : {}),
  };
  return createElement(Tag, { ref, ...attrs, onInput, onKeyDown, onPaste, onBlur });
}
