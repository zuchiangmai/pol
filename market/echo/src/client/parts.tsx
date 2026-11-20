// The small parts 回声's page and its block share: the names of wedges,
// platforms, rings and who said it; a day's name; a theatre's mark; a tag; the
// small theatre drawn on the wall, among peers and on an event's page; the
// city's mark. Each is given `t` and what it draws, nothing else.

import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import type { ReactNode } from "react";
import type { EchoHeard, EchoTheatre } from "../model.ts";
import type { T } from "./face.ts";
import { dayOf } from "./lib/ev.ts";
import { type Geo, geometry } from "./lib/theatre.ts";

/** The wedges' and the platforms' names. */
export const wedgeNames = (t: T): Readonly<Record<string, string>> => ({
  city: t("城内"),
  posts: t("短帖", { $ctx: "剧场的一格：微博、X、Bluesky、Facebook 这类短帖" }),
  notes: t("图文", { $ctx: "剧场的一格：小红书、Instagram 这类图文笔记" }),
  video: t("视频"),
  talk: t("文章与论坛", { $ctx: "剧场的一格：公众号、知乎、Reddit、Hacker News 这类文章和论坛" }),
  web: t("网页"),
  out: t("网上"),
});
export const platformNames = (t: T): Readonly<Record<string, string>> => ({
  city: t("城内"),
  xhs: t("小红书"),
  weibo: t("微博"),
  wx: t("公众号"),
  web: t("网页"),
  bili: t("哔哩哔哩"),
  zhihu: t("知乎"),
  douyin: t("抖音"),
  toutiao: t("头条"),
  kuaishou: t("快手"),
  x: "X",
  news: t("新闻"),
  bocha: t("网页 · 博查"),
  cfweb: t("网页 · Cloudflare"),
  youtube: "YouTube",
  tiktok: "TikTok",
  instagram: "Instagram",
  facebook: "Facebook",
  reddit: "Reddit",
  hn: "Hacker News",
  bsky: "Bluesky",
  masto: "Mastodon",
});
export const rowNames = (t: T): readonly string[] => [t("活动前"), t("当天"), t("1–3 天"), t("4–7 天"), t("之后")];
export const whoNames = (t: T): Readonly<Record<string, string>> => ({
  city: t("城内"),
  own: t("主办发布"),
  person: t("个人"),
  org: t("媒体与机构"),
  unsure: t("待确认"),
});

/** A day's name, counted from the event's start day. */
export const dayName = (t: T, d: number | null): string =>
  d === null ? "" : d === 0 ? t("当天") : d > 0 ? t("第 {n} 天", { n: d }) : t("前 {n} 天", { n: -d });

export const pct = (v: number): string => fmt.number(v, { style: "percent", maximumFractionDigits: 0 });

/** Which day of the event it is now; from day 30 the count is final. */
export const ageOf = (m: EchoTheatre): number => dayOf(Date.now(), m.e);

/** An event's mark on the wall and in the table, and its tone. */
export const markOf = (t: T, m: EchoTheatre): readonly [string, string] =>
  !m.heard
    ? [t("未统计"), ""]
    : m.sum.unsure
      ? [t("待确认 {n}", { n: m.sum.unsure }), "warn"]
      : ageOf(m) >= 30
        ? [t("已定稿"), "done"]
        : [dayName(t, ageOf(m)), "ok"];

/** Kinds of numbers V0.2's server kept as one line in Chinese (「转 3 · 评 5」), by their old word. */
const OLD_METRIC: Readonly<Record<string, string>> = {
  转: "repost",
  评: "comment",
  评论: "comment",
  赞: "like",
  收藏: "save",
  播放: "play",
  赞同: "upvote",
  阅读: "read",
  看: "view",
}; // l10n-ignore

/** A post's numbers as one line in the person's words (转发 3 · 评论 5 · 点赞 20). */
export function metricsOf(t: T, p: EchoHeard): string {
  const say: Readonly<Record<string, (n: number) => string>> = {
    repost: (n) => t("转发 {n, number}", { n }),
    comment: (n) => t("评论 {n, number}", { n }),
    like: (n) => t("点赞 {n, number}", { n }),
    save: (n) => t("收藏 {n, number}", { n }),
    play: (n) => t("播放 {n, number}", { n }),
    upvote: (n) => t("赞同 {n, number}", { n }),
    read: (n) => t("阅读 {n, number}", { n }),
    view: (n) => t("浏览 {n, number}", { n }),
  };
  const pairs: (readonly [string, number])[] = Array.isArray(p.n)
    ? [...p.n]
    : String(p.m || "")
        .split("·")
        .flatMap((s) => {
          const x = /^(\S+) (\d+)$/.exec(s.trim());
          return x ? [[OLD_METRIC[x[1] ?? ""] ?? "", Number(x[2])] as const] : [];
        });
  return pairs
    .filter(([k]) => say[k])
    .map(([k, n]) => say[k]?.(n) ?? "")
    .join(" · ");
}

export function Tag({ tone = "", children }: { readonly tone?: string; readonly children: ReactNode }): ReactNode {
  return <span className={`ec-tag ${tone}`}>{children}</span>;
}

const px = (v: number): string => `${v.toFixed(1)}px`;

/** A small theatre: rings, the first row, the dots; no words, nothing to press. */
export function Theatre({ m, g, label = "" }: { readonly m: EchoTheatre; readonly g: Geo; readonly label?: string }): ReactNode {
  const geo = geometry(m.pts, m.seats, g, { unheard: !m.heard });
  return (
    <span className="ec-th" role="img" aria-label={label || undefined} style={{ width: `${g.w}px`, height: `${g.h}px` }}>
      <span className="ec-rings" style={{ height: `${g.cy}px` }}>
        {geo.rows.map((r, i) => (
          <i
            key={r}
            className={`ec-ring${i === geo.pending ? " pending" : ""}`}
            style={{ left: px(g.cx - r), top: px(g.cy - r), width: `${2 * r}px`, height: `${2 * r}px` }}
          />
        ))}
      </span>
      <i className="ec-base" style={{ top: `${g.cy}px` }} />
      {geo.seats.map((s) => (
        <i
          key={`${s.x},${s.y}`}
          className={`ec-seat${s.on ? " on" : ""}`}
          style={{ left: px(s.x - g.seatD / 2), top: px(s.y - g.seatD / 2), width: `${g.seatD}px`, height: `${g.seatD}px` }}
        />
      ))}
      {geo.dots.map((d) => (
        <i
          key={d.p.id}
          className={`ec-dot ${d.p.who}`}
          style={{ left: px(d.x - d.d / 2), top: px(d.y - d.d / 2), width: `${d.d}px`, height: `${d.d}px` }}
        />
      ))}
    </span>
  );
}

/** A small theatre on the wall or among peers, wrapped as V0.2 drew it. */
export const Mini = ({ m, g, label }: { readonly m: EchoTheatre; readonly g: Geo; readonly label: string }): ReactNode => (
  <span style={{ display: "contents" }}>
    <Theatre m={m} g={g} label={label} />
  </span>
);

/** The city's mark: its sigil (pol's cities carry no logo). */
export const CityMark = ({ id, size }: { readonly id: string; readonly size: number }): ReactNode => (
  <span style={{ display: "contents" }}>
    <Sigil value={id} size={size} />
  </span>
);
